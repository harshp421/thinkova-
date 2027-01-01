import type { Db, Document } from "mongodb";
import { activeSeat } from "./enrolment-access";

// Enrolments own occupancy. Re-scan even without a dirty flag so a crash between
// the commerce commit and the schools write cannot permanently lose an update.
export async function reconcileSeats(schools: Db, commerce: Db, batchId?: string) {
  const batches = schools.collection("batches");
  const result = { scanned: 0, repaired: 0, conflicts: 0 };
  const cursor = batches.find(batchId ? { id: batchId } : { id: { $type: "string", $ne: "" } },
    { projection: { id: 1, confirmedStudentsCount: 1 } }).sort({ _id: 1 }).batchSize(100);
  const page: Document[] = [];
  async function flush() {
    const counts = await commerce.collection("enrollments").aggregate<{ _id: string; seats: number }>([
      { $match: { cohortBatchId: { $in: page.map(b => b.id) },
        status: { $in: ["ENROLLED", "PENDING_PAYMENT"] }, ...activeSeat() } },
      { $group: { _id: "$cohortBatchId", seats: { $sum: 1 } } },
    ]).toArray();
    const occupied = new Map(counts.map(c => [c._id, c.seats]));
    const writes = page.flatMap(b => {
      const seats = occupied.get(b.id) ?? 0;
      if (seats === b.confirmedStudentsCount) return [];
      return [{ updateOne: {
        filter: { _id: b._id, id: b.id, confirmedStudentsCount: b.confirmedStudentsCount ?? null },
        update: { $set: { confirmedStudentsCount: seats } },
      } }];
    });
    if (writes.length) {
      const saved = await batches.bulkWrite(writes, { ordered: false });
      result.repaired += saved.modifiedCount;
      result.conflicts += writes.length - saved.matchedCount;
    }
    result.scanned += page.length;
    page.length = 0;
  }
  for await (const row of cursor) {
    page.push(row);
    if (page.length === 100) await flush();
  }
  if (page.length) await flush();
  return result;
}
