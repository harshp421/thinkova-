import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@backend/app/api/admin/learners/route";
import { GET as getProgress } from "@backend/app/api/learning/progress/route";
import { dbRouter } from "@backend/database/client";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { indiaDay } from "@shared/lib/admin-learners";
import { createTestSession } from "./fixtures";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("resumes a paused learner with a missing original batch into a compatible open batch", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
    throw Error("Use disposable local MongoDB.");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_resume_test"));
  dbRouter.registerDriver("resume-test", driver);
  dbRouter.setDomainRoute("schools", "resume-test");
  dbRouter.setDomainRoute("commerce", "resume-test");
  vi.stubEnv("DASHBOARD_ORIGIN", "http://127.0.0.1:3107");
  try {
    const session = (id: string, role: "PARENT" | "SUPER_ADMIN") => createTestSession({
      userId: id, role, username: id, fullName: id, email: id + "@example.test",
    });
    const [admin, parent] = await Promise.all([session("admin", "SUPER_ADMIN"), session("parent", "PARENT")]);
    await driver.withDatabase(async db => {
      await db.collection("schools").insertOne({ id: "school", schoolUid: "SCHOOL", status: "ACTIVE" });
      await db.collection("students").insertOne({ id: "learner", parentUserId: "parent", fullName: "Learner", schoolUid: "SCHOOL", currentGrade: 6 });
      await db.collection("enrollments").insertOne({
        id: "term", studentId: "learner", schoolUid: "SCHOOL", courseId: "ai-study-helper",
        status: "ENROLLED", paymentPlan: "FULL", currentLevel: 3, enrolledAt: new Date(),
        pause: { id: "pause", from: indiaDay(), holdLive: true, keepRecordings: true },
      });
      await db.collection("course_progress").insertOne({
        id: "progress", enrollmentId: "term", studentId: "learner", courseId: "ai-study-helper",
        currentWeek: 3, completionPercentage: 40, milestones: [],
      });
      await db.collection("batches").insertMany([
        { id: "open", batchCode: "AI-NEW", schoolId: "school", maxCapacity: 1, gradeLevels: [6], status: "UPCOMING" },
        { id: "wrong-grade", batchCode: "AI-OTHER", schoolId: "school", maxCapacity: 2, gradeLevels: [8], status: "RUNNING" },
        { id: "ended", batchCode: "AI-ENDED", schoolId: "school", maxCapacity: 2, gradeLevels: [6],
          status: "RUNNING", scheduleManaged: true, endsAt: new Date(0) },
      ]);
      await db.collection("batch_course_assignments").insertMany(["open", "wrong-grade", "ended"].map(batchId => ({
        batchId, courseId: "ai-study-helper", status: "ACTIVE",
      })));
    });
    const request = (token: string, body?: object) => new NextRequest("http://127.0.0.1:4000/api/admin/learners?student=learner", {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { authorization: "Bearer " + token, origin: "http://127.0.0.1:3107", "content-type": "application/json" },
    });
    const body = { kind: "resume", student: "learner", id: "term", pauseId: "pause" };
    const view = await GET(request(admin));
    const profile = await view.json();
    expect(view.status, JSON.stringify(profile)).toBe(200);
    expect(profile.courses[0]).toMatchObject({ status: "Paused", resumeOptions: [{ id: "open", seats: 1, clash: false }] });
    expect((await POST(request(parent, { ...body, batch: "open" }))).status).toBe(403);
    expect((await POST(request(admin, { ...body, batch: "wrong-grade" }))).status).toBe(409);
    expect((await POST(request(admin, { ...body, batch: "ended" }))).status).toBe(409);
    const resumed = await POST(request(admin, { ...body, batch: "open" }));
    expect(resumed.status, JSON.stringify(await resumed.json())).toBe(200);
    expect((await POST(request(admin, { ...body, batch: "open" }))).status).toBe(409);
    const progress = await getProgress(new NextRequest("http://127.0.0.1:4000/api/learning/progress?studentId=learner", {
      headers: { authorization: "Bearer " + parent },
    }));
    expect(await progress.json()).toMatchObject({ isEnrolled: true, progress: { enrollmentId: "term", completionPercentage: 40 } });
    await driver.withDatabase(async db => {
      expect(await db.collection("enrollments").countDocuments({ studentId: "learner" })).toBe(1);
      expect(await db.collection("enrollments").findOne({ id: "term" })).toMatchObject({ cohortBatchId: "open", currentLevel: 3 });
      expect(await db.collection("learner_actions").countDocuments({ kind: "resume" })).toBe(1);
      expect(await db.collection("learner_batch_moves").countDocuments({ to: "open" })).toBe(1);
    });
  } finally {
    vi.unstubAllEnvs();
    await driver.disconnect();
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
  }
}, 60000);
