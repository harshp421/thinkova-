import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";
import { GET, POST } from "@backend/app/api/learning/games/route";
import { learningPool } from "@backend/learning/repository";
import { drainLearningProjections } from "@backend/learning/projection";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { dbRouter } from "@backend/database/client";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { SESSION_COOKIE_NAME } from "@backend/lib/auth-session";
import { studentLiveClasses } from "@backend/lib/tutor-class-sessions";
import { createTestSession } from "./fixtures";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
const minutes = Number(process.env.THINKOVA_SOAK_MINUTES ?? 0);
const localPg = "postgresql://postgres@127.0.0.1:55439/postgres";
if (minutes && (![1, 30, 45, 60].includes(minutes) || process.env.THINKOVA_LEARNING_TEST_URI !== localPg ||
    process.env.THINKOVA_STRESS !== "1" || !uri)) throw Error("Use the disposable local fixtures for soak tests");
it.skipIf(!uri || process.env.THINKOVA_STRESS !== "1")("measures authenticated class listing bursts with separate learners", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Local fixture required");
  const prefix = "scale_" + randomUUID().replaceAll("-", "");
  const [commerce, schools] = (["commerce", "schools"] as const).map(domain => {
    const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", prefix + domain));
    dbRouter.registerDriver(prefix + domain, driver);
    dbRouter.setDomainRoute(domain, prefix + domain);
    return driver;
  });
  const students = Array.from({ length: 200 }, (_, i) => ({
    id: "student_" + i, parentUserId: "parent_" + i, batchId: "group_" + Math.floor(i / 25),
  }));
  try {
    await commerce!.withDatabase(async db => {
      for (const name of ["users", "students", "sessions"]) await db.collection(name).createIndex({ id: 1 });
      await db.collection("enrollments").createIndex({ studentId: 1 });
      await db.collection("students").insertMany(students);
      await db.collection("enrollments").insertMany(students.map(s => ({
        id: "term_" + s.id, studentId: s.id, cohortBatchId: s.batchId, courseId: "ai-study-helper", status: "ENROLLED",
      })));
    });
    await schools!.withDatabase(async db => {
      const groups = [...new Set(students.map(s => s.batchId))];
      await db.collection("batches").insertMany(groups.map(id => ({ id, tutorId: id })));
      await db.collection("tutors").insertMany(groups.map(id => ({ id, status: "ACTIVE" })));
      await db.collection("courses").insertOne({ id: "ai-study-helper", status: "ACTIVE" });
      await db.collection("batch_course_assignments").insertMany(groups.map(batchId => ({ batchId, courseId: "ai-study-helper", status: "ACTIVE" })));
      const classes = tutorDashboardDb(db).collection("class_sessions");
      await classes.createIndex({ batchId: 1, courseId: 1, startsAt: 1 });
      await classes.insertMany(groups.flatMap(batchId => Array.from({ length: 25 }, (_, i) => ({
        id: batchId + "_" + i, batchId, tutorId: batchId, courseId: "ai-study-helper", status: "SCHEDULED",
        startsAt: new Date(Date.now() + (i + 1) * 86400000), endsAt: new Date(Date.now() + (i + 1) * 86400000 + 3600000),
      }))));
    });
    const tokens: string[] = [];
    for (const s of students) tokens.push(await createTestSession({ userId: s.parentUserId, role: "PARENT",
      username: s.parentUserId, fullName: "Fixture", email: s.id + "@example.test" }));
    if (!minutes) for (const n of [25, 50, 100, 200]) {
      const start = performance.now();
      const durations = await Promise.all(students.slice(0, n).map(async (s, i) => {
        const res = await studentLiveClasses(new NextRequest("https://example.test/api/learning/class-sessions?activeOnly=1&studentId=" + s.id,
          { headers: { cookie: SESSION_COOKIE_NAME + "=" + tokens[i] } }));
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.classes).toHaveLength(25);
        expect(data.classes.every((c: { id: string }) => c.id.startsWith(s.batchId + "_"))).toBe(true);
        return performance.now() - start;
      }));
      durations.sort((a, b) => a - b);
      console.info("CLASS_BURST", n, "p95_ms", Math.ceil(durations[Math.ceil(n * .95) - 1]!), "max_ms", Math.ceil(durations[n - 1]!));
    }
    const pg = process.env.THINKOVA_LEARNING_TEST_URI;
    if (pg === "postgresql://postgres@127.0.0.1:55439/postgres") {
      const owner = new Pool({ connectionString: pg });
      await owner.query("CREATE DATABASE " + prefix);
      vi.stubEnv("LEARNING_DATABASE_URL", new URL("/" + prefix, pg).href);
      vi.stubEnv("LEARNING_PROJECTION_ENABLED", "false");
      vi.stubEnv("LEARNING_MANAGED_MODULES", "all");
      try {
        for (const file of ["schema.sql", "002-foundation.sql", "003-recovery-integrity.sql", "004-projection-queue.sql"])
          await learningPool().query(readFileSync(new URL("../backend/learning/" + file, import.meta.url), "utf8"));
        const hook = ROADMAP_WEEKS[0]!.modules[0]!.hook.options[0]!.id;
        if (minutes) {
          await soak(students, tokens, hook);
          return;
        }
        for (const n of [25, 50, 100, 200]) {
          const start = performance.now();
          const durations = await Promise.all(students.slice(0, n).map(async (s, i) => {
            const headers = { cookie: SESSION_COOKIE_NAME + "=" + tokens[i], "Content-Type": "application/json" };
            const url = "https://example.test/api/learning/games?studentId=" + s.id + "&courseId=ai-study-helper";
            const [listing, module] = await Promise.all([
              studentLiveClasses(new NextRequest("https://example.test/api/learning/class-sessions?activeOnly=1&studentId=" + s.id, { headers })),
              GET(new NextRequest(url, { headers })),
            ]);
            expect((await listing.json()).classes).toHaveLength(25);
            expect(module.status).toBe(200);
            const state = await module.json();
            expect(state.enabled).toBe(true);
            const revision = state.attempt?.revision ?? 0;
            const response = await POST(new NextRequest(url, { method: "POST", headers, body: JSON.stringify({
              studentId: s.id, courseId: "ai-study-helper", revision, checkpoint: { step: 1, hook, game: {}, quiz: {} },
            }) }));
            expect(response.status).toBe(200);
            expect((await response.json()).attempt.revision).toBe(revision + 1);
            return performance.now() - start;
          }));
          durations.sort((a,b) => a-b);
          const drain = performance.now();
          let processed = 0;
          while (processed < n) {
            const count = await drainLearningProjections();
            expect(count).toBeGreaterThan(0);
            processed += count;
          }
          expect(processed).toBe(n);
          console.info("MIXED_BURST", n, "p95_ms", Math.ceil(durations[Math.ceil(n*.95)-1]!),
            "max_ms", Math.ceil(durations[n-1]!), "projection_ms", Math.ceil(performance.now()-drain));
        }
      } finally {
        await learningPool().end();
        await owner.query("DROP DATABASE " + prefix);
        await owner.end();
        vi.unstubAllEnvs();
      }
    }
  } finally {
    await schools!.withDatabase(async db => { await tutorDashboardDb(db).dropDatabase(); await db.dropDatabase(); });
    await commerce!.withDatabase(db => db.dropDatabase());
    await Promise.all([commerce!.disconnect(), schools!.disconnect()]);
  }
}, 120000 + minutes * 60_000);

// Closed workload: one active workflow per student, no artificial think time.
// Keep the asynchronous projection drain outside the latency clock.
async function soak(students: { id: string; batchId: string }[], tokens: string[], hook: string) {
  const start = performance.now();
  const end = start + minutes * 60_000;
  const samples = { classes: [] as number[], module: [] as number[], save: [] as number[], workflow: [] as number[] };
  let errors = 0, pending = 0, projected = 0, peakPending = 0, draining = true;
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const pool = learningPool();
  const worker = (async () => {
    while (draining) {
      try {
        const n = await drainLearningProjections();
        projected += n;
        if (!n) await delay(200);
      } catch { errors++; await delay(1000); }
    }
  })();
  let last = 0;
  const report = setInterval(() => {
    const recent = samples.workflow.slice(last);
    last += recent.length;
    console.info("SOAK_INTERVAL", JSON.stringify({ seconds: Math.round((performance.now()-start)/1000),
      cycles: recent.length, p95: percentile(recent, .95), errors, pending, projected,
      backlog: last - projected, waiting: pool.waitingCount, rssMB: Math.round(process.memoryUsage().rss/1048576) }));
  }, 60000);
  console.info("SOAK_START", new Date().toISOString(), students.length, minutes);
  const revisions = await Promise.all(students.map(async (s, i) => {
    const headers = { cookie: SESSION_COOKIE_NAME + "=" + tokens[i], "Content-Type": "application/json" };
    const url = "https://example.test/api/learning/games?studentId=" + s.id + "&courseId=ai-study-helper";
    let revision = 0;
    while (performance.now() < end) {
      const at = performance.now();
      pending++;
      peakPending = Math.max(peakPending, pending);
      try {
        const [, state] = await Promise.all([
          studentLiveClasses(new NextRequest("https://example.test/api/learning/class-sessions?activeOnly=1&studentId="+s.id, { headers })).then(async res => {
            const body = await res.json();
            if (!res.ok || body.classes?.length !== 25 || !body.classes.every((c: { id: string }) => c.id.startsWith(s.batchId+"_"))) throw Error("scope:" + res.status);
            samples.classes.push(performance.now()-at);
          }),
          GET(new NextRequest(url, { headers })).then(async res => {
            const data = await res.json();
            if (!res.ok || !data.enabled || (data.attempt?.revision ?? 0) !== revision) throw Error("resume:" + res.status);
            samples.module.push(performance.now()-at);
            return data;
          }),
        ]);
        const before = performance.now();
        const response = await POST(new NextRequest(url, { method: "POST", headers, body: JSON.stringify({
          studentId: s.id, courseId: "ai-study-helper", revision, checkpoint: {
            step: 1, hook, game: {}, quiz: {}, learnCardIndex: 0,
          },
        }) }));
        const saved = await response.json();
        if (!response.ok || saved.attempt?.revision !== revision+1 ||
            (revision && saved.attempt.id !== state.attempt.id)) throw Error("write:" + response.status);
        revision++;
        samples.save.push(performance.now()-before);
        samples.workflow.push(performance.now()-at);
      } catch (e) {
        if (++errors <= 3) console.error("SOAK_ERROR", e instanceof Error ? e.message.slice(0, 32) : "request");
        await delay(500);
      } finally { pending--; }
    }
    return revision;
  }));
  clearInterval(report);
  draining = false;
  await worker;
  const elapsed = performance.now()-start;
  const drainStart = performance.now();
  while (performance.now()-drainStart < 60000) {
    const n = await drainLearningProjections();
    if (!n) break;
    projected += n;
  }
  const total = samples.workflow.length;
  console.info("SOAK_RESULT", JSON.stringify({ elapsed, total, projected, errors, peakPending, minCycles: Math.min(...revisions),
    extraDrainMs: performance.now()-drainStart, requestsPerSecond: 3000*total/elapsed,
    latency: Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, [.5,.95,.99].map(p => percentile(values,p))])) }));
  expect(errors).toBe(0);
  expect(peakPending).toBe(200);
  expect(Math.min(...revisions)).toBeGreaterThan(0);
  expect(projected).toBe(total);
  const { rows } = await pool.query("SELECT student_id, revision FROM learning_attempts");
  expect(rows.length).toBe(200);
  const driver = dbRouter.getDriverForDomain("commerce") as MongoDatabaseDriver;
  const docs = await driver.withDatabase(db => db.collection("learning_progress_projections").find({}).toArray());
  expect(docs.length).toBe(200);
  for (const [i,s] of students.entries()) {
    expect(rows.find(r => r.student_id === s.id)?.revision).toBe(revisions[i]);
    expect(docs.find(r => r.studentId === s.id)?.revision).toBe(revisions[i]);
  }
}

function percentile(values: number[], p: number) {
  return Math.round([...values].sort((a,b)=>a-b)[Math.ceil(p*values.length)-1] ?? 0);
}
