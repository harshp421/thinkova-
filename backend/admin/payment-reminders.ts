import type { Db } from "mongodb";
import { DashboardError } from "./access";

export async function claimPaymentReminder(db: Db, parentId: string) {
  const locks = db.collection<{ _id: string; until: Date }>("payment_reminder_locks");
  const now = new Date();
  await locks.updateOne({ _id: parentId }, { $setOnInsert: { until: new Date(0) } }, { upsert: true });
  const claimed = await locks.updateOne(
    { _id: parentId, until: { $lte: now } },
    { $set: { until: new Date(+now + 48 * 3600000) } },
  );
  if (!claimed.modifiedCount)
    throw new DashboardError(409, "This parent has a payment reminder within the last 48 hours.");
}
