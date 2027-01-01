import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { dbRouter } from "@backend/database/client";
import { classReminderJob, classReminderRetryJob } from "@backend/jobs/class-reminder-job";
import { preAggregators } from "@backend/aggregators";
import type { ClassReminderRecord } from "@backend/aggregators/types";
import { defaultDispatcher } from "@backend/notifications/dispatcher";
import { openwaClient } from "@backend/notifications/openwa";
import { recordJobRun, readRunHistory } from "@backend/monitoring/job-history";
import { checkSharedRateLimit } from "@backend/lib/rate-limiter";
import { CronEngine } from "@backend/cron/engine";
import { MetricsCollector } from "@backend/monitoring/metrics";
import { directoryPage, invalidatePaymentPages } from "@backend/admin/payment-pages";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("isolates grouped reads, recovers interrupted reminders and fences payment refreshes", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Disposable local Mongo required");
  const name = "recovery_" + randomUUID().replaceAll("-", "");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", name));
  dbRouter.registerDriver(name, driver);
  dbRouter.setDomainRoute("commerce", name);
  try {
    await driver.withDatabase(async db => {
      await db.collection<{ _id: string; id?: string; n: number }>("users").insertMany([
        { _id: "a", n: 1 }, { _id: "c", id: "b", n: 2 }, { _id: "b", id: "b", n: 3 },
      ]);
      const lookup = (key: string) => driver.get<{ n: number }>("users", key);
      expect((await Promise.all(["a","b","c","a"].map(lookup))).map(row => row?.n)).toEqual([1,3,undefined,1]);
      await driver.transaction(async () => {
        await driver.upsert("users", { id: "d", n: 4 });
        expect((await lookup("d"))?.n).toBe(4);
      });
      await db.collection("enrollments").insertMany([{ studentId: "a" }, { studentId: "b" }, { studentId: "a" }]);
      const terms = await Promise.all(["a","b","c"].map(studentId =>
        driver.find<{ studentId: string }>("enrollments", { studentId })));
      expect(terms.map(list => list.map(row => row.studentId))).toEqual([["a","a"],["b"],[]]);

      await db.collection("students").insertOne({ id: "a" });
      const build = vi.fn(async () => {
        if (build.mock.calls.length === 1) await invalidatePaymentPages(db);
        return { linked: 0, rows: [], refunds: [], collected: build.mock.calls.length, refunded: 0,
          pending: 0, pendingLearners: 0, failed: 0, awaiting: 0 };
      });
      const page = await directoryPage(db, db, build, new URLSearchParams(), false, false, true);
      expect(page.collected).toBe(2);
      expect(build).toHaveBeenCalledTimes(2);

      for (let n = 0; n < 12; n++) await recordJobRun(db, {
        id: String(n), jobId: "fake", startedAt: new Date(n), error: "private", status: "FAILED",
      });
      const logs = (await readRunHistory(db, ["fake"])).get("fake")!;
      expect(logs).toHaveLength(10);
      expect(logs[0]?.id).toBe("11");
      expect(JSON.stringify(logs)).not.toContain("private");

      vi.stubEnv("CLASS_REMINDER_CONCURRENCY", "1");
      const controller = new AbortController();
      const records = ["a","b","c"].map(studentId => ({ studentId, sessionId: "class", parentPhone: "fixture",
        studentName: "Test", classTime: "10 AM", classDate: "Today", className: "Test" } as ClassReminderRecord));
      vi.spyOn(openwaClient, "isConfigured").mockReturnValue(true);
      const provider = vi.spyOn(defaultDispatcher, "sendWhatsApp").mockImplementation(async () => {
        controller.abort();
        return { status: "SENT", metadata: { deliveredLive: true } } as never;
      });
      const context = { jobId: classReminderJob.id, scheduledTime: new Date(), runId: "local", attempt: 1 };
      await expect(classReminderJob.handler(records, { ...context, signal: controller.signal })).rejects.toThrow();
      const ledger = db.collection("class_reminder_deliveries");
      expect(await ledger.countDocuments({ status: "QUEUED" })).toBe(2);
      await ledger.updateMany({ status: "QUEUED" }, { $set: { retryAt: new Date() } });
      vi.spyOn(preAggregators, "classReminders").mockResolvedValue({ data: records.slice(0,2), count: 2 });
      const due = await classReminderRetryJob.preAggregator!();
      expect(due.data.map(r => r.studentId)).toEqual(["b"]);
      await classReminderRetryJob.handler(due.data, { ...context, jobId: classReminderRetryJob.id });
      expect((await classReminderRetryJob.preAggregator!()).count).toBe(0);
      expect(provider).toHaveBeenCalledTimes(2);
    });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await driver.withDatabase(db => db.dropDatabase());
    await driver.disconnect();
  }
}, 30000);

it("separates signed dashboard budgets on a shared network", async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.stubEnv("THINKOVA_MULTI_REPLICA", "false");
  try {
    const check = (id: string) => checkSharedRateLimit("/api/learning/games", new Headers(), id);
    for (let i=0;i<300;i++) expect((await check("a"))?.allowed).toBe(true);
    expect((await check("a"))?.allowed).toBe(false);
    expect((await check("b"))?.allowed).toBe(true);
  } finally { vi.unstubAllEnvs(); }
});

it("keeps the overlap guard after a timeout until the provider settles", async () => {
  const save = vi.fn(async () => {});
  const engine = new CronEngine(new MetricsCollector(), undefined, save);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const handler = vi.fn(async () => { await waiting; return { recordsProcessed: 1 }; });
  engine.registerJob({ id: "fixture", name: "fixture", description: "fixture", enabled: true,
    trigger: { type: "interval", intervalMs: 5000 }, timeoutMs: 20, retryLimit: 2, handler });
  try {
    expect((await engine.runJobNow("fixture")).status).toBe("FAILED");
    expect((await engine.runJobNow("fixture")).id).toMatch(/^skip-/);
    expect(handler).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();
  } finally { release(); }
});
