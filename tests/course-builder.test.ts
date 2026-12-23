import { GET as settings, POST as saveSettings } from "../backend/app/api/tutor/settings/route";
import { hashPassword, verifyPassword } from "../backend/auth/crypto";
import { POST as checkout } from "../backend/app/api/cashfree/order/route";
import { cashfreeClient } from "../backend/payments/cashfree";
import { vi } from "vitest";
import { GET as learn, POST as uploadMedia } from "../backend/app/api/learning/builder/route";
import { enrollmentPricing } from "../shared/lib/enrollment-pricing";
import { GET as list, POST as save } from "../backend/app/api/tutor/builder/route";
import { GET as reviews, POST as checkReview } from "../backend/app/api/admin/course-reviews/route";
import { GET as catalog } from "../backend/app/api/courses/route";
import { builderReviewItems, level } from "../shared/lib/course-builder";
import { it, expect } from "vitest";
import { NextRequest } from "next/server";
import { PATCH } from "../backend/app/api/admin/[module]/route";
import { POST as submit } from "../backend/app/api/tutor/requests/route";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { createTestSession } from "./fixtures";

function request(token: string, method = "GET", body?: object, query = "") {
  return new NextRequest("https://example.test/api/admin/dashboard" + query, {
    method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
}
const context = (name: string) => ({ params: Promise.resolve({ module: name }) });
const login = (userId: string, role: "SUPER_ADMIN" | "TUTOR" | "PARENT") =>
  createTestSession({ userId, role, username: userId, fullName: userId, email: userId + "@example.test" });

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)(
  "keeps drafts private and publishes only the reviewed revision with its exact prices and grades",
  async () => {
    if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri))
      throw Error("Disposable Mongo only");
    const driver = new MongoDatabaseDriver(uri.replace("class_test", "builder_test"));
    dbRouter.registerDriver("build-test", driver);
    dbRouter.setDomainRoute("schools", "build-test");
    dbRouter.setDomainRoute("commerce", "build-test");
    try {
      await driver.withDatabase(async (db) => {
        await db.collection("tracks").insertOne({ id: "ai", name: "AI", status: "ACTIVE" });
        await db.collection("tutors").insertOne({ id: "t", userId: "teach", status: "ACTIVE" });
      });
      const t = await login("teach", "TUTOR"),
        admin = await login("admin", "SUPER_ADMIN");
      const data = {
        title: "Prompt studio",
        trackId: "ai",
        grades: [5, 7],
        summary: "Learn",
        price: 4499,
        split: true,
        first: 2500,
        second: 2499,
        levels: [level(), level()],
      };
      const post = (body: object) => save(request(t, "POST", body));
      const first = await post({ data, revision: 0 });
      expect(first.status).toBe(200);
      const { id } = await first.json();
      const send = (revision: number) => submit(request(t, "POST", { kind: "BUILDER", revision, id }));
      expect((await send(1)).status).toBe(422);
      for (const l of data.levels) {
        l.title = "Title";
        l.tasks.push({ title: "Build", format: "Link", instructions: "Share" });
        l.lessons[0]!.title = "Example";
        l.lessons[0]!.description = "Description";
        l.questions.push({
          prompt: "Pick",
          options: ["A", "B"],
          correct: 1,
          explanation: "Because",
          pattern: [],
        });
        l.ready = true;
      }
      expect((await post({ id, revision: 1, data })).status).toBe(200);
      const pending = await send(2);
      expect(pending.status).toBe(200);
      const proposal = await pending.json();
      expect((await post({ id, revision: 2, data })).status).toBe(409);
      expect((await reviews(request(t))).status).toBe(403);
      expect((await (await reviews(request(admin))).json())[0].requestId).toBe(proposal.id);
      const directory = async () => (await reviews(request(admin, "GET", undefined, "?view=all"))).json();
      expect(await directory()).toEqual(expect.arrayContaining([expect.objectContaining({ id, status: "Pending", levels: 2, lessons: 2, live: false })]));
      await driver.withDatabase(async db => {
        await db.collection("courses").insertOne({ id: "legacy-ai", title: "Legacy AI", trackId: "ai", status: "ACTIVE" });
        await db.collection("batches").insertMany([
          { id: "legacy-batch", batchCode: "AI-01", status: "UPCOMING", tutorId: "t" },
          { id: "other-batch", courseId: "other-ai", status: "UPCOMING" },
        ]);
        await db.collection("batch_course_assignments").insertOne({ batchId: "legacy-batch", courseId: "legacy-ai", status: "ACTIVE" });
      });
      const legacy = (token: string, course = "legacy-ai") => reviews(request(token, "GET", undefined, "?course=" + course + "&release=1"));
      expect(await (await legacy(admin)).json()).toMatchObject({
        source: "catalog", live: true, title: "Legacy AI", track: "AI",
        batches: [{ id: "legacy-batch", code: "AI-01", status: "UPCOMING", tutor: "t", canAssign: true }],
      });
      expect((await legacy(t)).status).toBe(403);
      expect((await legacy(admin, "missing-ai")).status).toBe(404);
      const mark = (requestId: string, revision: number, item: string, status = "approved", note = "", token = admin, mediaVersion = 0) =>
        checkReview(request(token, "POST", { id, requestId, revision, item, status, note, mediaVersion }));
      async function approveRevision(requestId: string, revision: number) {
        for (const item of builderReviewItems(data)) expect((await mark(requestId, revision, item.key)).status).toBe(200);
        for (const index of data.levels.keys()) expect((await mark(requestId, revision, "week_" + index)).status).toBe(200);
      }
      const lookup = () => catalog(request(t, "GET", undefined, "?courseId=" + id));
      expect((await lookup()).status).toBe(404);
      const decide = () =>
        PATCH(
          request(admin, "PATCH", { id: proposal.id, status: "APPROVED", decisionNote: "Ready" }),
          context("requests"),
        );
      expect((await decide()).status).toBe(409);
      expect((await mark(proposal.id, 2, "week_0")).status).toBe(409);
      expect((await mark(proposal.id, 2, "lesson_0_0", "approved", "", t)).status).toBe(403);
      await approveRevision(proposal.id, 2);
      const media = await uploadMedia(new NextRequest("https://example.test/api/learning/builder?" + new URLSearchParams({
        course: id, requestId: proposal.id, revision: "2", mediaVersion: "0", target: "0_0_material", name: "review.pdf",
      }), { method: "POST", headers: { authorization: "Bearer " + admin, origin: "https://example.test" }, body: "%PDF-fixture" }));
      expect(media.status).toBe(200);
      const withMedia = await media.json();
      expect(withMedia.data.levels[0].lessons[0].materials[0].name).toBe("review.pdf");
      expect((await mark(proposal.id, 2, "test_0")).status).toBe(409);
      expect((await decide()).status).toBe(409);
      for (const item of ["lesson_0_0", "material_0_0_0", "week_0"])
        expect((await mark(proposal.id, 2, item, "approved", "", admin, 1)).status).toBe(200);
      expect((await decide()).status).toBe(200);
      expect((await decide()).status).toBe(409);
      expect(await directory()).toEqual(expect.arrayContaining([expect.objectContaining({ id, status: "Published", live: true })]));
      const live = await (await lookup()).json();
      expect(live.course).toMatchObject({
        price: 4499,
        targetGrades: [5, 7],
        parts: { first: 2500, second: 2499 },
        weeklyPlan: [{ title: "Title" }, { title: "Title" }],
      });
      expect(JSON.stringify(live)).not.toContain("correct");
      expect((await (await list(request(t))).json()).rows[0].status).toBe("Published");
      expect((await post({ id, revision: 3, data: { ...data, split: false, price: 100 } })).status).toBe(200);
      expect((await (await lookup()).json()).course.price).toBe(4499);
      const parent = await login("parent", "PARENT");
      const ids: Record<string, string> = { none: "none" };
      const student = (child: string) =>
        learn(request(parent, "GET", undefined, "?course=" + id + "&student=" + ids[child]));
      await driver.upsert("users", { id: "parent", email: "parent@example.test" });
      await driver.withDatabase(async (db) => {
        await db
          .collection("schools")
          .insertOne({ id: "school", officialName: "Test Academy", schoolUid: "ABC123", status: "ACTIVE" });
        await db.collection("batches").insertOne({
          id: "batch",
          schoolId: "school",
          gradeLevels: [5],
          maxCapacity: 8,
          status: "RUNNING",
        });
        await db
          .collection("batch_course_assignments")
          .insertOne({ batchId: "batch", courseId: id, status: "ACTIVE" });
        await db.collection("students").insertOne({ id: "none", fullName: "Other", parentUserId: "parent" });
      });
      vi.spyOn(cashfreeClient, "isConfigured").mockReturnValue(true);
      vi.spyOn(cashfreeClient, "getPayments").mockResolvedValue([]);
      vi.spyOn(cashfreeClient, "getOrder").mockImplementation(async orderId => {
        const order = await driver.withDatabase(db => db.collection("orders").findOne({id:orderId}));
        if (!order) throw Error("Missing test order");
        return {orderId,cfOrderId:orderId,orderStatus:"ACTIVE",orderAmount:order.amountInPaise/100,
          orderCurrency:"INR",raw:{payment_session_id:"test"}};
      });
      const gateway = vi.spyOn(cashfreeClient, "createOrder").mockImplementation(
        async (input) =>
          ({
            orderId: input.orderId,
            orderStatus: "ACTIVE",
            orderCurrency: "INR",
            orderAmount: input.orderAmount,
            cfOrderId: input.orderId,
            paymentSessionId: "test",
            environment: "SANDBOX",
            checkoutUrl: "https://payments-test.cashfree.com/order/#test",
          }) as Awaited<ReturnType<typeof cashfreeClient.createOrder>>,
      );
      const order = (paymentPlan: string, amountInRupees: number, grade = 5) =>
        checkout(
          request(parent, "POST", {
            courseId: id,
            schoolUid: "ABC123",
            parentEmail: "parent@example.test",
            parentPhone: "9876543210",
            parentName: "Parent",
            studentName: paymentPlan,
            grade,
            paymentPlan,
            amountInRupees,
            termsAccepted: true,
          }),
        );
      expect((await order("FULL", 4499, 6)).status).toBe(422);
      expect((await order("INSTALLMENTS", 1)).status).toBe(400);
      for (const [child, plan, amount] of [
        ["full", "FULL", 4499],
        ["split", "INSTALLMENTS", 2500],
      ] as const) {
        const [response, retry] = await Promise.all([order(plan, amount), order(plan, amount)]);
        const result = await response.json();
        const retried = await retry.json();
        expect(retry.status, JSON.stringify(retried)).toBe(200);
        expect(retried.orderId).toBe(result.orderId);
        expect(response.status, JSON.stringify(result)).toBe(200);
        expect(result.amount).toBe(amount);
        ids[child] = result.studentId;
        expect((await student(child)).status).toBe(403);
        await driver.withDatabase(async (db) => {
          const enrollment = await db.collection("enrollments").findOne({ id: result.enrollmentId });
          if (child === "split") expect(enrollment?.installmentBalanceInPaise).toBe(249900);
          await db
            .collection("enrollments")
            .updateOne({ id: result.enrollmentId }, { $set: { status: "ENROLLED" } });
        });
      }
      expect(new Set(gateway.mock.calls.map(([input]) => input.orderId)).size).toBe(2);
      expect((await student("none")).status).toBe(403);
      const full = await (await student("full")).json();
      expect(full.levels).toHaveLength(2);
      expect(full.levels[0].questions[0]).not.toHaveProperty("correct");
      expect((await (await student("split")).json()).levels).toHaveLength(1);
      await driver.withDatabase(async (db) => {
        await db
          .collection("enrollments")
          .updateOne({ studentId: ids.split }, { $set: { installment2Paid: true } });
      });
      expect((await (await student("split")).json()).levels).toHaveLength(2);
      const second = await (await send(4)).json();
      expect((await mark(second.id, 4, "test_0", "changes", "Add an explanation")).status).toBe(200);
      expect(
        (
          await PATCH(
            request(admin, "PATCH", { id: second.id, status: "REJECTED", decisionNote: "Revise" }),
            context("requests"),
          )
        ).status,
      ).toBe(200);
      expect((await (await list(request(t))).json()).rows[0]).toMatchObject({ status: "Rejected", checks: { test_0: { status: "changes", note: "Add an explanation" } } });
      expect((await (await lookup()).json()).course.price).toBe(4499);
      const edited = { ...data, title: "Revised course", price: 3999, split: false };
      const revised = await (await post({ id, revision: 5, data: edited })).json();
      expect(revised.publishedRevision).toBe(2);
      const third = await (await send(6)).json();
      expect((await mark(second.id, 4, "test_0")).status).toBe(409);
      expect((await (await reviews(request(admin, "GET", undefined, "?course=" + id))).json()).checks).toBeUndefined();
      await approveRevision(third.id, 6);
      expect((await (await student("full")).json()).title).toBe(data.title);
      expect(
        (
          await PATCH(
            request(admin, "PATCH", { id: third.id, status: "APPROVED", decisionNote: "Reviewed", publishGrades: [5, 7, 10] }),
            context("requests"),
          )
        ).status,
      ).toBe(200);
      expect((await (await lookup()).json()).course).toMatchObject({
        id,
        title: edited.title,
        price: 3999,
        targetGrades: [5, 7, 10],
        parts: null,
      });
      expect((await (await student("full")).json()).title).toBe(edited.title);
      expect((await order("INSTALLMENTS", 2500)).status).toBe(422);
      const oldPassword = "Original-password-123!";
      const newPassword = "Updated-password-456!";
      const oldHash = hashPassword(oldPassword);
      await driver.withDatabase((db) =>
        db.collection("users").updateOne({ id: "teach" }, { $set: { passwordHash: oldHash } }),
      );
      const updateSettings = (body: object) => saveSettings(request(t, "POST", body));
      expect((await settings(request(parent))).status).toBe(403);
      expect((await updateSettings({ action: "preferences", preferences: { classes: false } })).status).toBe(
        200,
      );
      expect(
        (
          await updateSettings({
            action: "availability",
            windows: [{ day: 3, start: "18:00", end: "20:00" }],
          })
        ).status,
      ).toBe(200);
      expect((await updateSettings({ action: "read", ids: ["class-test"] })).status).toBe(200);
      const before = await (await settings(request(t))).json();
      expect(before).toMatchObject({
        preferences: { classes: false, portfolio: true },
        windows: [{ day: 3, start: "18:00", end: "20:00" }],
        read: ["class-test"],
      });
      expect(before).not.toHaveProperty("passwordHash");
      expect(
        (await updateSettings({ action: "password", current: "Wrong-password-123!", next: newPassword }))
          .status,
      ).toBe(422);
      expect(
        (await updateSettings({ action: "password", current: oldPassword, next: newPassword })).status,
      ).toBe(200);
      expect((await settings(request(t))).status).toBe(401);
      const stored = await driver.withDatabase((db) => db.collection("users").findOne({ id: "teach" }));
      expect(stored?.passwordHash).not.toBe(oldHash);
      expect(verifyPassword(newPassword, stored?.passwordHash)).toBe(true);
      expect(verifyPassword(oldPassword, stored?.passwordHash)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      await driver.disconnect();
    }
  },
  90000,
);

it("keeps the approved one-payment price separate from the two-part total", () => {
  expect(enrollmentPricing(4499, { first: 2500, second: 2499, due: 5 })).toEqual({
    first: 2500,
    second: 2499,
    due: 5,
    total: 4999,
    full: 4499,
    split: true,
  });
  expect(enrollmentPricing(4499, null)).toMatchObject({ split: false, total: 4499, second: 0 });
  expect(enrollmentPricing(4499)).toMatchObject({ split: true, first: 3000, second: 1999 });
});
