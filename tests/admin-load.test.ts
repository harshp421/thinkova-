import { globalCronEngine } from "../backend/cron/engine";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, it } from "vitest";
import { GET as root } from "../backend/app/api/admin/route";
import { GET, PATCH, POST } from "../backend/app/api/admin/[module]/route";
import { GET as recordings, POST as unpublish } from "../backend/app/api/admin/recordings/route";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { tutorDashboardDb } from "../backend/database/tutor-dashboard";
import { createTestSession } from "./fixtures";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
const modules = ["", "school-leads", "school-code-reviews", "dashboard", "overview", "schools", "tutors", "batches", "assignments", "courses",
  "tracks", "requests", "audit", "students", "enrollments", "progress", "assessments", "orders", "payments",
  "refunds", "installments", "notifications", "classes", "attendance", "recording-events", "tutor-activity",
  "finance", "cron-logs", "recordings"];

it.skipIf(!uri || process.env.THINKOVA_STRESS !== "1")("loads every admin read and races dashboard writes", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Disposable replica set required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "admin_load_" + randomUUID()));
  dbRouter.registerDriver("admin-load", driver);
  dbRouter.setDomainRoute("schools", "admin-load");
  dbRouter.setDomainRoute("commerce", "admin-load");
  try {
    const token = await createTestSession({ userId: "load-admin", email: "load@example.test", username: "load",
      fullName: "Load Test", role: "SUPER_ADMIN" });
    const video = randomUUID();
    await driver.withDatabase(async db => {
      for (const name of ["schools","tutors","batches","courses","tracks","students","orders","payments","refunds",
        "enrollments","course_progress","assessments","notifications","admin_requests","audit_events","batch_course_assignments"]) {
        const status = name === "payments" ? "SUCCESS" : name === "refunds" ? "COMPLETED" :
          name === "enrollments" ? "ENROLLED" : name === "admin_requests" ? "PENDING" : "ACTIVE";
        await db.collection(name).insertMany(Array.from({ length: 1000 }, (_, index) => ({
          studentId: "student-" + index, id: "row-" + index, status, price: 5499, kind: "LEAVE", tutorId: "row-0", userId: "row-" + index,
          name: "Pilot", labCapacity: 25, backgroundVerified: true, paymentPlan: "INSTALLMENTS", installmentBalanceInPaise: 25000,
          amountInPaise: name === "payments" ? 50000 : 10000, secret: "omit-this-field",
        })));
      }
      for (const name of ["class_sessions","class_attendance","class_recording_events","tutor_activity"]) {
        await tutorDashboardDb(db).collection(name).insertMany(Array.from({ length: 100 }, (_, i) => ({
          id: "class-" + i, tutorId: "row-0", classId: "class-" + i, status: "SCHEDULED", endsAt: new Date(Date.now() + 600000),
        })));
      }
      const progress = db.collection("course_progress");
      await progress.createIndex({ studentId: 1, _id: -1 });
      const plan = await progress.find({ studentId: "student-2" }).sort({ _id: -1 }).limit(26).explain("executionStats");
      expect(plan.executionStats.totalDocsExamined).toBe(1);
      await tutorDashboardDb(db).collection("class_sessions").insertOne({
        batchId: "row-1", tutorId: "row-0", revision: 1, status: "SCHEDULED", startsAt: new Date(Date.now() + 600000),
      });
      await db.collection("video_uploads").insertOne({ id: video, status: "READY", storage: "azure_blob", courseId: "row-0" });
    });
    const request = (name: string, method = "GET", body?: object) => new NextRequest("https://example.test/api/admin/" + name,
      { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const context = (name: string) => ({ params: Promise.resolve({ module: name }) });
    const timings: { name: string; ms: number }[] = [];
    const start = performance.now();
    for (let round = 0; round < 20; round++) {
      await Promise.all(modules.map(async name => {
        const at = performance.now();
        const req = request(name);
        const res = await (name === "" ? root(req) : name === "recordings" ? recordings(req) : GET(req, context(name)));
        const result = await res.json();
        timings.push({ name, ms: performance.now() - at });
        expect(res.status, name).toBe(200);
        expect(JSON.stringify(result)).not.toContain("omit-this-field");
        if (name === "finance") expect(result.netCollectedPaise).toBe(40000000);
        else if (["", "overview", "dashboard"].includes(name)) expect(result.students).toBe(1000);
        else if (name === "recordings") expect(result.recordings[0].id).toBe(video);
        else if (name === "school-leads" || name === "school-code-reviews") expect(result.items).toHaveLength(0);
        else if (name === "cron-logs") expect(result.deliveries.items).toHaveLength(25);
        else expect(result.items).toHaveLength(25);
      }));
    }
    const elapsed = performance.now() - start;
    expect(globalCronEngine.getAllJobs()).toHaveLength(0);
    console.log("First cron logs ms", timings.find(t => t.name === "cron-logs")?.ms);
    timings.sort((a,b) => a.ms - b.ms);
    const percentile = (p: number) => Math.round(timings[Math.ceil(p * timings.length) - 1]!.ms);
    console.log({ reads: timings.length, concurrency: modules.length, rps: Math.round(timings.length * 1000 / elapsed),
      p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), slowest: timings.at(-1) });
    const race = async (module: string, body: object, method = "PATCH") => {
      const started = performance.now();
      const statuses = await Promise.all(Array.from({ length: 12 }, async () => {
        const req = request(module, method, body);
        const handler = method === "POST" ? POST : PATCH;
        const response = await (module === "recordings" ? unpublish(req) : handler(req, context(module)));
        return response.status;
      }));
      console.log({ module, method, statuses, elapsedMs: Math.round(performance.now() - started) });
      expect(statuses.every(s => s === 200 || s === 409)).toBe(true);
      return statuses.filter(s => s === 200).length;
    };
    expect(await race("requests", { id: "row-1", status: "APPROVED", decisionNote: "Reviewed" })).toBe(1);
    expect(await race("courses", { id: "row-1", expectedPrice: 5499, price: 5999 })).toBe(1);
    expect(await race("batches", { id: "row-1", expectedTutorId: "row-0", tutorId: "row-2" })).toBe(1);
    await driver.withDatabase(async db => {
      await tutorDashboardDb(db).collection("class_sessions").insertOne({
        batchId: "row-1", tutorId: "row-2", status: "ONGOING",
      });
    });
    const blocked = await PATCH(request("batches", "PATCH",
      { id: "row-1", expectedTutorId: "row-2", tutorId: "row-0" }), context("batches"));
    expect(blocked.status).toBe(409);
    await driver.withDatabase(async db => {
      expect((await db.collection("batches").findOne({ id: "row-1" }))?.tutorId).toBe("row-2");
    });
    expect(await race("schools", { id: "row-1", status: "ACTIVE" })).toBe(12);
    expect(await race("tutors", { id: "row-1", status: "ACTIVE", backgroundVerified: true })).toBe(12);
    expect(await race("recordings", { id: video, action: "unpublish" }, "POST")).toBe(12);
    await race("assignments", { batchId: "row-2", courseId: "row-3", status: "ACTIVE" });
    await driver.withDatabase(async db => {
      expect(await db.collection("batch_course_assignments").countDocuments({ batchId: "row-2", courseId: "row-3" })).toBe(1);
    });
    expect(await race("schools", { officialName: "Pilot", city: "Pune", state: "MH", board: "CBSE", labCapacity: 20 }, "POST")).toBe(12);
    expect(await race("courses", { id: "pilot", trackId: "row-1", title: "Study", price: 5500, weeks: 6,
      minGrade: 5, maxGrade: 7, summary: "Learn", whatTheyBuild: "Rover" }, "POST")).toBe(1);
    await driver.withDatabase(async db => {
      expect(await db.collection("schools").countDocuments({ officialName: "Pilot" })).toBe(1);
      for (const action of ["SCHOOL_CREATED", "RECORDING_UNPUBLISHED"]) {
        expect(await db.collection("audit_events").countDocuments({ action })).toBe(1);
      }
      expect(await tutorDashboardDb(db).collection("class_sessions").countDocuments({
        batchId: "row-1", tutorId: "row-2", revision: 2,
      })).toBe(1);
    });
    await createTestSession({ userId: "teacher", role: "TUTOR", username: "teacher", fullName: "Teacher", email: "teacher@example.test" });
    expect(await race("tutors", { userId: "teacher", fullName: "Teacher", phone: "1234567890" }, "POST")).toBe(1);
    expect(await race("batches", { schoolId: "row-1", tutorId: "row-2", batchCode: "PILOT", startDate: "2027-01-01",
      level5Date: "2027-02-01", demoDayDate: "2027-03-01", gradeLevels: [6], startTime: "10:00", endTime: "11:00",
      dayOfWeek: "Friday", maxCapacity: 15 }, "POST")).toBe(1);
  } finally {
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.disconnect();
  }
}, 180000);
