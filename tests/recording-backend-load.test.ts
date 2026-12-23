import { tutorDashboardDb } from "../backend/database/tutor-dashboard";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { dbRouter } from "../backend/database/router/db-router";
import { deliverRecordings } from "../backend/jobs/recording-delivery";
import { createSessionToken } from "../backend/lib/auth-session";
import { POST as capture } from "../backend/app/api/tutor/class-sessions/[classId]/capture/route";

// Both suites share the disposable server. Keep this worker's queue separate.
vi.mock("../backend/database/tutor-dashboard", () => ({
  tutorDashboardDb: (db: import("mongodb").Db) => db.client.db("thinkova_recording_load_dashboard"),
}));

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
if (uri && !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri)) {
  throw new Error("Use the disposable loopback MongoDB fixture.");
}

it.skipIf(!uri)("queues concurrent signed admin submissions and drains leased deliveries across workers", async () => {
  const driver = new MongoDatabaseDriver(uri!.replace("/thinkova_class_test?", "/thinkova_recording_load_test?"));
  const run = randomUUID();
  const context = { params: Promise.resolve({ classId: run }) };
  const account = { userId: run, fullName: "Fixture", username: run, role: "SUPER_ADMIN" as const, email: run + "@example.test" };
  const items = Array.from({ length: 120 }, () => ({
    eventId: randomUUID(), mimeType: "video/webm", sizeBytes: 12000, durationSeconds: 5,
  }));
  const seen = new Map<string, number>();
  let healthy = false;
  const receiver = createServer(async (req, res) => {
    if (req.method !== "POST" || req.headers["x-thinkova-recording-token"] !== "fixture-only") {
      res.writeHead(401).end(); return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const event = JSON.parse(Buffer.concat(chunks).toString());
    seen.set(event.eventId, (seen.get(event.eventId) ?? 0) + 1);
    const ack = { eventId: event.eventId, classId: event.classId, status: "ready_for_editing" };
    if (!healthy && event.eventId === items[0]!.eventId) ack.status = "rejected";
    if (!healthy && event.eventId === items[1]!.eventId) ack.eventId = "wrong-event";
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ack));
  });
  receiver.listen(0, "127.0.0.1");
  await once(receiver, "listening");
  try {
    const addr = receiver.address();
    if (!addr || typeof addr === "string") throw new Error("Expected loopback receiver");
    const url = new URL("http://127.0.0.1:" + addr.port);
    dbRouter.registerDriver("recording_load_test", driver);
    dbRouter.setDomainRoute("schools", "recording_load_test");
    dbRouter.setDomainRoute("commerce", "recording_load_test");
    await driver.withDatabase(async db => {
      const events = tutorDashboardDb(db).collection("class_recording_events");
      await events.createIndex({ nextAttemptAt: 1 }, { name: "recording_delivery_due", sparse: true });
      await db.collection("users").insertOne({ id: run, email: account.email, role: "SUPER_ADMIN" });
      await db.collection("tutors").insertOne({ id: run, userId: run, status: "ACTIVE" });
      await db.collection("batches").insertOne({ id: run, tutorId: run });
      await db.collection("courses").insertOne({ id: run, status: "ACTIVE" });
      await db.collection("batch_course_assignments").insertOne({ batchId: run, courseId: run, status: "ACTIVE" });
      await tutorDashboardDb(db).collection<{ _id: string } & Record<string, unknown>>("class_sessions")
        .insertOne({ _id: run, batchId: run, courseId: run, tutorId: run });
      const token = await createSessionToken(account);
      function submit(body: string) {
        return capture(new NextRequest("https://thinkova.test/api/tutor/class-sessions/" + run + "/capture", {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token }, body,
        }), context);
      }
      expect((await submit(JSON.stringify({ data: "x".repeat(20_000) }))).status).toBe(413);
      const submissions = items.flatMap(item => [item, item]);
      const times: number[] = [];
      const start = performance.now();
      for (let offset = 0; offset < submissions.length; offset += 12) {
        await Promise.all(submissions.slice(offset, offset + 12).map(async item => {
          const at = performance.now();
          const reply = await submit(JSON.stringify(item));
          expect(reply.status).toBe(200);
          expect((await reply.json()).automation).toBe("queued");
          times.push(performance.now() - at);
        }));
      }
      const intakeMs = performance.now() - start;
      expect(await events.countDocuments({ classId: run })).toBe(items.length);
      expect(seen.size).toBe(0);
      const drain = () => deliverRecordings(tutorDashboardDb(db), url, "fixture-only");
      // An expired lease models recovery from a worker disappearing mid-delivery.
      await events.updateOne({ eventId: items[2]!.eventId }, { $set: { leaseId: "expired", nextAttemptAt: new Date(0) } });
      for (let i = 0; i < 5; i++) await Promise.all([drain(), drain()]);
      expect(await events.countDocuments({ classId: run, reportedAt: { $type: "date" } })).toBe(118);
      expect([...seen.values()].every(n => n === 1)).toBe(true);
      healthy = true;
      await events.updateMany({ classId: run, reportedAt: { $exists: false } }, { $set: { nextAttemptAt: new Date(0) } });
      expect((await drain()).delivered).toBe(2);
      expect(await events.countDocuments({ classId: run, reportedAt: { $type: "date" } })).toBe(120);
      expect((await drain()).delivered).toBe(0);
      expect(seen.size).toBe(120);
      expect([...seen.values()].reduce((sum, n) => sum + n, 0)).toBe(122);
      times.sort((a, b) => a - b);
      console.info(JSON.stringify({ requests: times.length, concurrency: 12, uniqueEvents: seen.size,
        intakeMs: Math.round(intakeMs), p95Ms: Math.round(times[Math.ceil(times.length * .95) - 1]!),
        retriedAcknowledgments: 2 }));
    });
  } finally {
    receiver.closeAllConnections();
    await new Promise<void>(resolve => receiver.close(() => resolve()));
    await driver.disconnect();
  }
});
