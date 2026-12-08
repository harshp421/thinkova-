import type { Db } from "mongodb";

export type RecordingEvent = {
  eventId: string; classId: string; kind: "recording.completed";
  mimeType: "video/webm" | "video/mp4"; sizeBytes: number; durationSeconds: number;
};
export type StoredRecording = RecordingEvent & {
  _id: string; actorUserId: string; createdAt: Date; reportedAt?: Date;
  nextAttemptAt?: Date; leaseId?: string; attempts?: number;
};

export async function enqueueRecording(db: Db, event: RecordingEvent, actorUserId: string) {
  const now = new Date();
  const saved = await db.collection<StoredRecording>("class_recording_events").findOneAndUpdate(
    { _id: event.eventId },
    { $setOnInsert: { ...event, actorUserId, createdAt: now, nextAttemptAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  if (!saved || saved.actorUserId !== actorUserId || saved.classId !== event.classId ||
      saved.sizeBytes !== event.sizeBytes || saved.durationSeconds !== event.durationSeconds ||
      saved.mimeType !== event.mimeType) return "conflict";
  return saved.reportedAt ? "reported" : "queued";
}
