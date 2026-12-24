import type { Db, Document, Filter } from "mongodb";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";

export async function closeEndedClasses(db: Db, scope: Filter<Document> = {}, now = new Date()) {
  // A scheduled session that never opened can still be rescheduled.
  const result = await tutorDashboardDb(db).collection("class_sessions").updateMany({
    $and: [scope, { status: { $in: ["ONGOING", "LIVE"] }, endsAt: { $lte: now, $type: "date" }, managedGoogleMeet: { $ne: true } }],
  }, [{
    $set: {
      status: "COMPLETED",
      meetingUrl: "",
      completedAt: { $dateToString: { date: "$endsAt", timezone: "UTC" } },
      completionSource: "SCHEDULED_END",
      updatedAt: now,
      revision: { $add: [{ $ifNull: ["$revision", 0] }, 1] },
    },
  }]);
  return result.modifiedCount;
}
