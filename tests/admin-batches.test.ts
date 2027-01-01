import { it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { createTestSession } from "./fixtures";
import { GET, POST } from "@backend/app/api/admin/batches/route";
import { scheduledClassReminder, studentLiveClasses } from "@backend/lib/tutor-class-sessions";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { dbRouter } from "@backend/database/client";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { addDays } from "@shared/lib/admin-batches";
import { indiaDay } from "@shared/lib/admin-learners";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)(
  "persists the batch, schedule, seat assignment and class changes across dashboards",
  async () => {
    if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
      throw Error("Use disposable MongoDB.");
    const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_batch_test_" + crypto.randomUUID().slice(0, 8)));
    dbRouter.registerDriver("batch-test", driver);
    dbRouter.setDomainRoute("schools", "batch-test");
    dbRouter.setDomainRoute("commerce", "batch-test");
    const email = vi.spyOn(notificationDispatcher, "sendEmail").mockImplementation(async (input) => ({
      ...input,
      id: "mock",
      status: "SENT",
      sentAt: new Date(),
      metadata: { deliveredLive: true },
    }));
    try {
      const admin = await createTestSession({
        userId: "admin",
        email: "admin@example.test",
        fullName: "Admin",
        username: "admin",
        role: "SUPER_ADMIN",
      });
      const parent = await createTestSession({
        userId: "parent",
        email: "parent@example.test",
        fullName: "Parent",
        username: "parent",
        role: "PARENT",
      });
      vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
      const req = (query = "", body?: object, token = admin) =>
        new NextRequest("http://127.0.0.1:4000/api/admin/batches" + query, {
          method: body ? "POST" : "GET",
          headers: { cookie: "thinkova_session=" + token, origin: "http://127.0.0.1:3107", "content-type": "application/json" },
          body: body && JSON.stringify(body),
        });
      const ok = async (response: Response) => {
        const result = await response.json();
        expect(response.status, JSON.stringify(result)).toBe(200);
        return result;
      };
      const start = addDays(indiaDay(), 3);
      const id = crypto.randomUUID();
      const payload = {
        kind: "create",
        id,
        courseId: "course",
        schoolId: "school",
        grade: 5,
        level: 1,
        day: start,
        time: "10:00",
        weeks: 2,
        duration: 90,
        capacity: 1,
        minimum: 1,
        waitlist: true,
        visible: false,
        draft: true,
      };
      await driver.withDatabase(async (db) => {
        await db.collection("schools").insertOne({
          id: "school",
          schoolUid: "SCH-001",
          officialName: "Verified School",
          labCapacity: 16,
          status: "ACTIVE",
        });
        await db.collection("courses").insertOne({
          id: "course",
          title: "Course",
          trackName: "Robotics",
          status: "ACTIVE",
          targetGrades: [5, 6, 7],
          weeklyPlan: [{ week: 1, title: "Plan" }],
        });
        await db.collection("students").insertMany(
          ["a", "b"].map((id) => ({
            id,
            schoolUid: "SCH-001",
            fullName: id,
            currentGrade: 6,
            parentUserId: "parent",
          })),
        );
        await db.collection("users").insertOne({ id: "parent", email: "parent@example.test" });
        await db.collection("tutors").insertMany(
          ["t1", "t2"].map((id) => ({
            id,
            userId: id,
            status: "ACTIVE",
            fullName: id,
            backgroundVerified: true,
          })),
        );
        expect((await GET(req("", undefined, parent))).status).toBe(403);
        await ok(await POST(req("", payload)));
        await ok(await POST(req("", payload)));
        expect((await POST(req("", { ...payload, capacity: 2 }))).status).toBe(409);
        expect((await POST(req("", { ...payload, id: crypto.randomUUID(), schoolId: "missing" }))).status).toBe(409);
        expect(await tutorDashboardDb(db).collection("class_sessions").countDocuments({ batchId: id })).toBe(
          2,
        );
        const query = "?from=" + start + "&to=" + addDays(start, 14);
        expect((await ok(await GET(req(query)))).classes).toEqual([]);
        const saved = { kind: "assign", id, tutorId: "t1", studentIds: ["a", "b"] };
        await ok(await POST(req("", { ...saved, draft: true })));
        expect((await ok(await GET(req("?id=" + id)))).saved.studentIds).toEqual(["a", "b"]);
        await ok(await POST(req("", { ...saved, notify: true })));
        expect(await db.collection("batches").findOne({ id })).toMatchObject({ confirmedStudentsCount: 1 });
        expect(email).toHaveBeenCalledTimes(1);
        expect(
          await db.collection("enrollments").findOne({ studentId: "a", cohortBatchId: id }),
        ).toMatchObject({ accessSource: "ADMIN_ASSIGNMENT", status: "ENROLLED" });
        expect(
          await db.collection("course_progress").countDocuments({ studentId: "a", courseId: "course" }),
        ).toBe(1);
        expect(await db.collection("batch_waitlist").countDocuments({ batchId: id, studentId: "b" })).toBe(1);
        await db
          .collection("enrollments")
          .insertOne({
            id: "existing",
            studentId: "b",
            courseId: "course",
            status: "ENROLLED",
            schoolUid: "SCH-001",
            cohortBatchId: "",
            paymentPlan: "INSTALLMENTS",
            currentLevel: 2,
          });
        await db.collection("batches").updateOne({ id }, { $set: { maxCapacity: 2 } });
        await ok(await POST(req("", { kind: "assign", id, studentIds: ["b"] })));
        expect(await db.collection("enrollments").findOne({ id: "existing" })).toMatchObject({
          cohortBatchId: id,
          paymentPlan: "INSTALLMENTS",
          currentLevel: 2,
        });
        expect(await db.collection("enrollments").countDocuments({ studentId: "b" })).toBe(1);
        expect(await db.collection("batch_waitlist").countDocuments({ batchId: id })).toBe(0);
        const calendar = (await ok(await GET(req(query)))).classes;
        expect(calendar).toHaveLength(2);
        const row = calendar[0];
        const changed = {
          kind: "reschedule",
          id: row.id,
          revision: row.revision,
          day: addDays(start, 1),
          time: "11:00",
          tutorId: "t2",
        };
        await ok(await POST(req("", changed)));
        expect((await POST(req("", changed))).status).toBe(409);
        const moved = (await ok(await GET(req(query)))).classes.find(
          (item: { id: string }) => item.id === row.id,
        );
        expect(moved).toMatchObject({ tutorId: "t2", revision: row.revision + 1, status: "SCHEDULED" });
        expect(await scheduledClassReminder(id, "course", start)).toBeNull();
        expect(await scheduledClassReminder(id, "course", changed.day)).toMatchObject({
          id: row.id,
          tutorId: "t2",
        });
        const live = () =>
          studentLiveClasses(
            new NextRequest("https://example.test/api/learning/class-sessions?studentId=a", {
              headers: { authorization: "Bearer " + parent },
            }),
          );
        expect(
          (await ok(await live())).classes.find((item: { id: string }) => item.id === row.id).startsAt,
        ).toBe(moved.startsAt);
        await ok(await POST(req("", { kind: "cancel", id: row.id, revision: moved.revision })));
        expect((await ok(await live())).classes.map((item: { id: string }) => item.id)).not.toContain(row.id);
        expect(await scheduledClassReminder(id, "course", changed.day)).toBeNull();
        expect(
          await db.collection("audit_events").countDocuments({ targetId: row.id, actorUserId: "admin" }),
        ).toBe(2);
        const finished = calendar[1];
        const endsAt = new Date(Date.now() - 1000);
        const startsAt = new Date(+endsAt - 60 * 60 * 1000);
        await db.collection("enrollments").updateOne({ studentId: "a", cohortBatchId: id }, {
          $set: { enrolledAt: new Date(+startsAt - 1000) },
        });
        const sessions = tutorDashboardDb(db).collection("class_sessions");
        await sessions.updateOne({ id: finished.id }, { $set: { startsAt, endsAt, status: "ONGOING" } });
        const range = "?from=" + indiaDay(startsAt) + "&to=" + addDays(indiaDay(startsAt), 1);
        const completed = (await ok(await GET(req(range)))).classes.find((item: { id: string }) => item.id === finished.id);
        expect(completed).toMatchObject({ status: "COMPLETED", revision: finished.revision + 1 });
        expect(await sessions.findOne({ id: finished.id })).toMatchObject({
          status: "COMPLETED", completedAt: endsAt.toISOString(), completionSource: "SCHEDULED_END",
        });
        expect((await ok(await live())).completedClasses).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: finished.id, status: "COMPLETED" }),
        ]));
      });
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await driver.withDatabase(async db => {
        await tutorDashboardDb(db).dropDatabase();
        await db.dropDatabase();
      });
      await driver.disconnect();
    }
  },
  30000,
);
