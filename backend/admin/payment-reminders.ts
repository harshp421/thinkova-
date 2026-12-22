import type { Db } from "mongodb";
import { DashboardError } from "./access";

export async function claimPaymentReminder(db: Db, parentId: string, operationId?: string) {
  const locks = db.collection<{ _id: string; until: Date; operationId?: string }>("payment_reminder_locks");
  const now = new Date();
  if (operationId && await locks.findOne({ _id: parentId, operationId, until: { $gt: now } })) return;
  await locks.updateOne({ _id: parentId }, { $setOnInsert: { until: new Date(0) } }, { upsert: true });
  const claimed = await locks.updateOne(
    { _id: parentId, until: { $lte: now } },
    operationId ? { $set: { until: new Date(+now + 48 * 3600000), operationId } }
      : { $set: { until: new Date(+now + 48 * 3600000) }, $unset: { operationId: "" } },
  );
  if (!claimed.modifiedCount)
    throw new DashboardError(409, "This parent has a payment reminder within the last 48 hours.");
}
