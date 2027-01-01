import { it, expect } from "vitest";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { dbRouter } from "@backend/database/client";
import { changeTutor, tutorDirectory } from "@backend/admin/tutor-management";
import { issueInvitation, activateInvitation } from "@backend/lib/tutor-registration";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)(
  "persists tutor onboarding settings, restricts assignments and transfers future classes",
  async () => {
    if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
      throw Error("Disposable Mongo required");
    const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_tutor_admin_test_" + crypto.randomUUID().slice(0, 8)));
    dbRouter.registerDriver("tutor-admin-test", driver);
    for (const d of ["schools", "commerce"] as const) dbRouter.setDomainRoute(d, "tutor-admin-test");
    try {
      const invite = await issueInvitation("admin", {
        email: "test@example.test",
        phone: "9000000001",
        fullName: "Test Tutor",
        backgroundVerified: true,
        city: "Pune",
        tracks: ["Robotics"],
        grades: [6],
        availabilityWindows: [{ day: 5, start: "08:00", end: "12:00" }],
      });
      expect(+invite.expiresAt - Date.now()).toBeGreaterThan(6 * 86400000);
      await activateInvitation({
        email: "test@example.test",
        code: invite.code,
        fullName: "Test Tutor",
        password: "ExampleTest!567",
        availability: "Saturday",
        subject: "Robotics",
        accepted: true,
      });
      await driver.withDatabase(async (db) => {
        const t = await db.collection("tutors").findOne({ email: "test@example.test" });
        expect(t).toMatchObject({ tracks: ["Robotics"], grades: [6], city: "Pune", status: "ACTIVE" });
        await db
          .collection("tutors")
          .insertOne({
            id: "other",
            userId: "other-account",
            status: "ACTIVE",
            backgroundVerified: true,
            fullName: "Other",
            email: "other@example.test",
          });
        await db.collection("schools").insertOne({ id: "school", officialName: "School", schoolUid: "S" });
        await db
          .collection("courses")
          .insertOne({ id: "course", title: "Course", status: "ACTIVE", trackName: "Robotics" });
        await db
          .collection("batches")
          .insertOne({
            id: "b",
            schoolId: "school",
            batchCode: "B",
            tutorId: "",
            status: "UPCOMING",
            gradeLevels: [6],
            dayOfWeek: "Saturday",
            startTime: "10:00",
            endTime: "11:30",
            startDate: new Date("2099-01-03"),
            demoDayDate: new Date("2099-02-03"),
            maxCapacity: 10,
          });
        await db
          .collection("batch_course_assignments")
          .insertOne({ batchId: "b", courseId: "course", status: "DRAFT" });
        const dash = tutorDashboardDb(db);
        await dash
          .collection("class_sessions")
          .insertOne({
            id: "class",
            batchId: "b",
            courseId: "course",
            tutorId: "",
            status: "SCHEDULED",
            revision: 1,
            startsAt: new Date("2099-01-03T04:30:00Z"),
            endsAt: new Date("2099-01-03T06:00:00Z"),
          });
        await expect(
          changeTutor("admin", {
            kind: "assign",
            id: t!.id,
            expected: ["wrong"],
            selected: ["b"],
            notify: false,
          }),
        ).rejects.toThrow("Assignments changed");
        await changeTutor("admin", {
          kind: "assign",
          id: t!.id,
          expected: [],
          selected: ["b"],
          notify: false,
        });
        expect(await dash.collection("class_sessions").findOne({ id: "class" })).toMatchObject({
          tutorId: t!.id,
          revision: 2,
        });
        await expect(
          changeTutor("admin", { kind: "deactivate", id: t!.id, expected: ["b"], notify: false }),
        ).rejects.toThrow("replacement");
        await changeTutor("admin", {
          kind: "deactivate",
          id: t!.id,
          expected: ["b"],
          replacement: "other",
          notify: false,
        });
        expect(await dash.collection("class_sessions").findOne({ id: "class" })).toMatchObject({
          tutorId: "other",
          revision: 3,
        });
        expect((await tutorDirectory()).rows.find((row) => row.id === t!.id)?.status).toBe("Inactive");
      });
    } finally {
      await driver.withDatabase(async db => {
        await tutorDashboardDb(db).dropDatabase();
        await db.dropDatabase();
      });
      await driver.disconnect();
    }
  },
  30000,
);
