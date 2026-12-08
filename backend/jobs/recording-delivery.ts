import { tutorDashboardDb } from "../database/tutor-dashboard";
import { randomUUID } from "node:crypto";
import type { Db } from "mongodb";
import type { JobDefinition } from "../cron/types";
import { dbRouter } from "../database/router/db-router";
import type { MongoDatabaseDriver } from "../database/drivers/mongo-driver";

import type { RecordingEvent, StoredRecording } from "../recordings/store";

async function postRecording(event: RecordingEvent, url: URL, token: string) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json", "X-ThinkOva-Recording-Token": token },
    body: JSON.stringify(event),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return false;
  }
  // A misconfigured webhook can return an HTML page or an arbitrarily large body.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) { await reader.cancel(); return false; }
    chunks.push(value);
  }
  const ack = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return ack?.status === "ready_for_editing" && ack.eventId === event.eventId && ack.classId === event.classId;
}

export async function deliverRecordings(db: Db, url: URL, token: string) {
  const events = db.collection<StoredRecording>("class_recording_events");
  const deadline = Date.now() + 12_000;
  let delivered = 0;
  let deferred = 0;
  async function work() {
    for (let i = 0; i < 25 && Date.now() < deadline; i++) {
      const leaseId = randomUUID();
      const row = await events.findOneAndUpdate(
        { nextAttemptAt: { $lte: new Date() }, reportedAt: { $exists: false } },
        { $set: { leaseId, nextAttemptAt: new Date(Date.now() + 60_000) }, $inc: { attempts: 1 } },
        { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
      );
      if (!row) return;
      const { eventId, classId, kind, mimeType, sizeBytes, durationSeconds } = row;
      let accepted = false;
      try {
        accepted = await postRecording({ eventId, classId, kind, mimeType, sizeBytes, durationSeconds }, url, token);
      } catch { /* The next scheduled run retries transport and malformed-response failures. */ }
      const owner = { _id: row._id, leaseId };
      if (accepted) {
        const result = await events.updateOne(owner, { $set: { reportedAt: new Date() }, $unset: { nextAttemptAt: "", leaseId: "" } });
        delivered += result.modifiedCount;
      } else {
        const delay = Math.min(86_400_000, 60_000 * 2 ** Math.min(11, (row.attempts ?? 1) - 1));
        const result = await events.updateOne(owner, { $set: { nextAttemptAt: new Date(Date.now() + delay) }, $unset: { leaseId: "" } });
        deferred += result.modifiedCount;
        return; // Avoid hammering an unavailable receiver in this run.
      }
    }
  }
  await Promise.all([work(), work()]);
  return { delivered, deferred };
}

export const recordingDeliveryJob: JobDefinition = {
  id: "job.recording_delivery", name: "Recording webhook delivery",
  description: "Deliver queued tutor recording metadata to n8n.",
  trigger: { type: "interval", intervalMs: 15 * 60_000 }, enabled: true, retryLimit: 0,
  handler: async () => {
    const target = process.env.RECORDING_AUTOMATION_WEBHOOK_URL;
    const token = process.env.RECORDING_AUTOMATION_WEBHOOK_TOKEN;
    if (!target || !token) return { recordsProcessed: 0, details: { configured: false } };
    const url = new URL(target);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("Recording webhook requires HTTPS.");
    const driver = dbRouter.getDriverForDomain("schools") as Partial<MongoDatabaseDriver>;
    if (driver.dialect !== "mongodb" || !driver.withDatabase) throw new Error("Recording queue requires MongoDB.");
    const result = await driver.withDatabase(db => deliverRecordings(tutorDashboardDb(db), url, token));
    return { recordsProcessed: result.delivered, details: result };
  },
};
