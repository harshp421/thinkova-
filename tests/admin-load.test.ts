import { readPaymentHomeTotals, refreshPaymentHomeTotals } from "../backend/admin/payments";
import { adminDashboardDb } from "../backend/database/admin-dashboard";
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
  "tracks", "requests", "workflows", "enrollment-overview", "audit", "students", "enrollments", "progress", "assessments", "orders", "payments",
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
        "enrollments","course_progress","assessments","notifications","admin_requests","workflow_events","audit_events","batch_course_assignments"]) {
        const status = name === "payments" ? "SUCCESS" : name === "refunds" ? "COMPLETED" :
          name === "enrollments" ? "ENROLLED" : name === "admin_requests" ? "PENDING" : "ACTIVE";
        const target = ["admin_requests", "workflow_events"].includes(name) ? adminDashboardDb(db) : db;
        await target.collection(name).insertMany(Array.from({ length: name === "course_progress" ? 10000 : 1000 }, (_, index) => ({
          courseId: "row-0", studentId: name === "enrollments" ? "row-" + index : "student-" + index, id: "row-" + index, status, price: 5499, kind: "LEAVE", tutorId: "row-0", userId: "row-" + index,
          name: "Pilot", labCapacity: 25, backgroundVerified: true, paymentPlan: "INSTALLMENTS", installmentBalanceInPaise: 25000,
          amountInPaise: name === "payments" ? 50000 : 10000, secret: "omit-this-field",
        })));
      }
      for (const name of ["class_sessions","class_attendance","class_recording_events","tutor_activity"]) {
        await tutorDashboardDb(db).collection(name).insertMany(Array.from({ length: 100 }, (_, i) => ({
          id: "class-" + i, tutorId: "row-0", classId: "class-" + i, status: "SCHEDULED", endsAt: new Date(Date.now() + 600000),
        })));
      }
      await db.collection("users").insertOne({ id: "row-1", email: "staff@example.test", role: "TUTOR" });
      await db.collection("tutors").updateOne({ id: "row-1" }, { $set: { email: "staff@example.test" } });
      const progress = db.collection("course_progress");
      await progress.createIndex({ studentId: 1, _id: -1 });
      const plan = await progress.find({ studentId: "student-2" }).sort({ _id: -1 }).limit(26).explain("executionStats");
      expect(plan.executionStats.totalDocsExamined).toBe(1);
      await tutorDashboardDb(db).collection("class_sessions").insertOne({
        batchId: "row-1", tutorId: "row-0", revision: 1, status: "SCHEDULED", startsAt: new Date(Date.now() + 600000),
      });
      await db.collection("video_uploads").insertOne({ id: video, status: "READY", storage: "azure_blob", courseId: "row-0" });
    });
    // Match Atlas indexes for both the mixed and fully linked workloads.
    await driver.withDatabase(async db => {
      const dashboard = tutorDashboardDb(db);
      for (const name of ["sessions", "users", "enrollments", "students", "schools", "batches", "courses", "tutors"])
        await db.collection(name).createIndex({ id: 1 });
      for (const name of ["orders", "refunds"]) await db.collection(name).createIndex({ enrollmentId: 1, _id: -1 });
      await db.collection("payments").createIndex({ orderId: 1 });
      await db.collection("assessments").createIndex({ studentId: 1, courseId: 1, cohortBatchId: 1 });
      await adminDashboardDb(db).collection("workflow_events").createIndex({ targetId: 1, _id: -1 });
      await dashboard.collection("class_sessions").createIndex({ batchId: 1, courseId: 1, startsAt: -1 });
      await dashboard.collection("class_attendance").createIndex({ studentId: 1, batchId: 1, courseId: 1, classId: 1 });
      await dashboard.collection("tutor_recording_publications").createIndex({ courseId: 1, batchId: 1, publishedAt: -1 });
    });
    await refreshPaymentHomeTotals();
    await driver.withDatabase(async db => {
      const summaries = await Promise.all(Array.from({ length: 32 }, () => readPaymentHomeTotals(db)));
      expect(summaries.every(row => row && row.asOf instanceof Date &&
        typeof row.collected === "number" && typeof row.failed === "number" && typeof row.awaiting === "number")).toBe(true);
      expect(await db.collection("dashboard_payment_totals").countDocuments()).toBe(1);
    });
    const request = (name: string, method = "GET", body?: object) => new NextRequest("https://example.test/api/admin/" + name,
      { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    const context = (name: string) => ({ params: Promise.resolve({ module: name }) });
    const timings: { name: string; ms: number }[] = [];
    const start = performance.now();
    for (let round = 0; round < 20; round++) {
      await Promise.all(modules.map(async name => {
        const at = performance.now();
        const req = request(name === "enrollment-overview" ? name + "?enrollmentId=row-2" : name);
        const res = await (name === "" ? root(req) : name === "recordings" ? recordings(req) : GET(req, context(name)));
        const result = await res.json();
        timings.push({ name, ms: performance.now() - at });
        expect(res.status, name).toBe(200);
        expect(JSON.stringify(result)).not.toContain("omit-this-field");
        if (name === "finance") expect(result.netCollectedPaise).toBe(40000000);
        else if (["", "overview", "dashboard"].includes(name)) expect(result.students).toBe(1000);
        else if (name === "enrollment-overview") expect(result.student.id).toBe("row-2");
        else if (name === "recordings") expect(result.recordings[0].id).toBe(video);
        else if (name === "school-leads" || name === "school-code-reviews") expect(result.items).toHaveLength(0);
        else if (name === "cron-logs") expect(result.deliveries.items).toHaveLength(25);
        else expect(result.items, name).toHaveLength(25);
      }));
    }
    const elapsed = performance.now() - start;
    expect(globalCronEngine.getAllJobs()).toHaveLength(0);
    console.log("First cron logs ms", timings.find(t => t.name === "cron-logs")?.ms);
    timings.sort((a,b) => a.ms - b.ms);
    const percentile = (p: number) => Math.round(timings[Math.ceil(p * timings.length) - 1]!.ms);
    console.log({ reads: timings.length, concurrency: modules.length, rps: Math.round(timings.length * 1000 / elapsed),
      p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), slowest: timings.at(-1) });
    const overview = timings.filter(row => row.name === "enrollment-overview");
    console.log("Mixed overview ms", { p50: overview[9]!.ms, p95: overview[18]!.ms, max: overview[19]!.ms });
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
    // Exercise every join with a mix of distinct and simultaneous identical requests.
    await driver.withDatabase(async db => {
      const dashboard = tutorDashboardDb(db);
      const fixtures = Array.from({ length: 120 }, (_, i) => "row-" + (i+100));
      for (const name of ["enrollments","batches","orders","payments","refunds","course_progress","assessments","workflow_events"]) {
        const target = name === "workflow_events" ? adminDashboardDb(db) : db;
        await target.collection(name).bulkWrite(fixtures.map(id => ({ updateOne: { filter: { id },
          update: { $set: { cohortBatchId: id, schoolId: id, studentId: id, enrollmentId: id, targetId: id, orderId: id } } } })));
      }
      for (const name of ["class_sessions","class_attendance","tutor_recording_publications"])
        await dashboard.collection(name).insertMany(fixtures.map(id => ({
          id, classId: id, batchId: id, studentId: id, courseId: "row-0", title: id, secret: "omit-this-field",
        })));
      for (const repeated of [false, true]) {
        const samples: number[] = [];
        for (let round = 0; round < 10; round++) {
          await Promise.all(fixtures.slice(round*12, round*12+12).map(async value => {
            const id = repeated ? fixtures[0]! : value;
            const start = performance.now();
            const response = await GET(request("enrollment-overview?enrollmentId=" + id), context("enrollment-overview"));
            const body = await response.json();
            samples.push(performance.now() - start);
            expect(response.status).toBe(200);
            expect(JSON.stringify(body)).not.toContain("omit-this-field");
            expect(body).toMatchObject({ enrollment: { id }, student: { id }, batch: { id }, school: { id },
              tutor: { id: "row-0" }, progress: { status: "ACTIVE" }, orders: [{ id }], payments: [{ orderId: id }],
              refunds: [{ id }], classes: [{ id }], attendance: [{ classId: id }], recordings: [{ title: id }],
              events: expect.arrayContaining([expect.objectContaining({ targetId: id })]) });
            expect(body.assessments).toHaveLength(1);
          }));
        }
        samples.sort((a,b) => a-b);
        console.log("Full overview ms", { repeated, count: samples.length, p50: samples[59], p95: samples[113], max: samples.at(-1) });
      }
    });
  } finally {
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    await driver.disconnect();
  }
}, 180000);
