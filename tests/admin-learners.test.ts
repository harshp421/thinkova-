import { cashfreeClient, CashfreeRefundNotFound } from "@backend/payments/cashfree";
import { recordCashfreeAttempt } from "@backend/payments/attempts";
import { paymentDirectory, runScheduledPaymentReminders, syncPayments } from "@backend/admin/payments";
import { GET as home } from "@backend/app/api/admin/home/route";
import type { OrderEntity } from "@backend/database/types";
import { allowsLive, allowsReplay, activeSeat } from "@backend/lib/enrolment-access";
import { resumeDue } from "@backend/admin/learner-seats";
import { indiaDay } from "@shared/lib/admin-learners";
import { it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbRouter } from "@backend/database/client";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { createTestSession } from "./fixtures";
import { GET, POST } from "@backend/app/api/admin/learners/route";
import { GET as getCertification, POST as certify } from "@backend/app/api/admin/certification/route";
import { GET as verifyCertificate } from "@backend/app/api/certification/verify/route";
import { finalPortfolioTaskId } from "@shared/data/learning-tasks";
import { graphMailer } from "@backend/notifications/graph-mailer";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import type { Profile } from "@shared/lib/admin-learners";
const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)(
  "isolates learner terms, validates receipts and rechecks instalments before delivery",
  async () => {
    if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
      throw Error("Disposable database required");
    const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_learner_test"));
    dbRouter.registerDriver("learners-test", driver);
    for (const d of ["commerce", "schools"] as const) dbRouter.setDomainRoute(d, "learners-test");
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    try {
      const login = (role: "SUPER_ADMIN" | "PARENT", userId: string) =>
        createTestSession({
          userId,
          role,
          email: userId + "@example.test",
          username: userId,
          fullName: userId,
        });
      const admin = await login("SUPER_ADMIN", "admin"),
        parent = await login("PARENT", "guardian");
      const request = (query = "", body?: object, token = admin) =>
        new NextRequest("http://127.0.0.1:4000/api/admin/learners" + query, {
          method: body ? "POST" : "GET",
          headers: {
            cookie: "thinkova_session=" + token,
            origin: "http://127.0.0.1:3107",
            "content-type": "application/json",
          },
          body: body && JSON.stringify(body),
        });
      const read = async (q = "") => {
        const r = await GET(request(q));
        expect(r.status).toBe(200);
        return r.json();
      };
      const profile = (): Promise<Profile> => read("?student=s");
      const post = (body: object) => POST(request("", { student: "s", ...body }));
      expect((await GET(request("", undefined, parent))).status).toBe(403);
      vi.spyOn(graphMailer, "isConfigured").mockReturnValue(true);
      const send = vi.spyOn(notificationDispatcher, "sendEmail").mockImplementation(async (input) => ({
        id: "mock",
        ...input,
        sentAt: new Date(),
        status: "SENT",
        metadata: { deliveredLive: true },
      }));
      await driver.withDatabase(async (db) => {
        const now = new Date();
        await db.collection("students").insertMany([
          { id: "s", parentUserId: "guardian", fullName: "A learner", currentGrade: 6 },
          { id: "empty", fullName: "No records" },
        ]);
        await db
          .collection("courses")
          .insertMany(["a", "b", "c"].map((id) => ({ id, title: id + " title", status: "ACTIVE" })));
        await db.collection("batches").insertMany(
          ["one", "two"].map((id) => ({
            id,
            batchCode: id,
            status: "RUNNING",
            gradeLevels: [6],
            schoolId: "school",
            confirmedStudentsCount: 0,
            maxCapacity: 5,
            level5Date: now,
          })),
        );
        await db
          .collection("batch_course_assignments")
          .insertOne({ courseId: "a", batchId: "two", status: "ACTIVE" });
        await db.collection("enrollments").insertMany(
          ["a", "b", "c"].map((id) => ({
            id,
            studentId: "s",
            cohortBatchId: "one",
            courseId: id,
            status: "ENROLLED",
            paymentPlan: id === "a" ? "INSTALLMENTS" : "FULL",
            installmentBalanceInPaise: id === "a" ? 249900 : undefined,
          })),
        );
        await db.collection("course_progress").insertMany(
          ["a", "b", "c"].map((id, i) => ({
            enrollmentId: id,
            studentId: "s",
            courseId: id,
            status: ["ACTIVE", "COMPLETED", "PAUSED"][i],
            completionPercentage: [36, 100, 10][i],
          })),
        );
        await db.collection("certificates").insertOne({
          studentId: "s",
          enrollmentId: "b",
          courseId: "b",
          status: "ISSUED",
          id: "cert1",
          issuedAt: now,
        });
        const dash = tutorDashboardDb(db);
        await dash
          .collection("class_sessions")
          .insertOne({ courseId: "a", batchId: "one", id: "class", status: "COMPLETED" });
        await dash
          .collection("class_attendance")
          .insertOne({ studentId: "s", classId: "class", courseId: "a", batchId: "one", status: "PRESENT" });
        const list = await read("?q=guardian%40example.test");
        expect(list.counts).toEqual({ All: 1, Paused: 1, Active: 1, Completed: 1 });
        expect((await read("?status=Paused")).rows[0].percent).toBe(10);
        expect((await read("?course=b&status=Active")).total).toBe(0);
        expect((await read("?student=empty")).entries).toEqual([]);
        expect((await profile()).paid).toBe(0);
        const charge = async (
          id: string,
          enrollmentId: string,
          orderType: string,
          amountInPaise: number,
          userId = "guardian",
        ) => {
          await db.collection("orders").insertOne({
            id,
            enrollmentId,
            userId,
            orderType,
            amountInPaise,
            status: "PAID",
            createdAt: now,
          });
          await db.collection("payments").insertOne({
            id: "pay" + id,
            orderId: id,
            gateway: "CASHFREE",
            gatewayPaymentId: "gateway" + id,
            paymentMethod: "card",
            status: "SUCCESS",
            paidAt: now,
            amountInPaise,
          });
        };
        await charge("1", "a", "INSTALLMENT_1", 300000);
        await charge("2", "b", "FULL_PAYMENT", 399900);
        await charge("3", "a", "INSTALLMENT_2", 249900, "wrong");
        await db
          .collection("payments")
          .insertOne({ id: "failed", orderId: "1", amountInPaise: 300000, status: "FAILED" });
        await db
          .collection("refunds")
          .insertOne({ paymentId: "pay2", enrollmentId: "b", amountInPaise: 10000, status: "COMPLETED" });
        const p = await profile();
        expect(p).toMatchObject({ paid: 699900, due: 249900, refunded: 10000 });
        const order = await db.collection<OrderEntity>("orders").findOne({ id: "1" });
        const attempt = {
          order_id: "1",
          cf_payment_id: "attempt-distinct",
          payment_amount: 3000,
          payment_currency: "INR",
          payment_status: "FAILED",
          payment_group: "upi",
          error_details: { error_code: "U16", error_description: "Declined" },
        };
        await recordCashfreeAttempt(order!, attempt);
        await recordCashfreeAttempt(order!, attempt);
        const payments = await paymentDirectory("admin");
        expect(payments.collected).toBe(699900);
        expect(payments.pending).toBe(249900);
        expect(await (await home(request())).json()).toMatchObject({ revenue: payments.collected, alerts: { ordersDue: payments.failed, refundsDue: payments.awaiting } });
        expect(payments.rows.filter((r) => r.reference === "attempt-distinct")).toHaveLength(1);
        expect(payments.rows.find((r) => r.reference === "attempt-distinct")).toMatchObject({
          studentId: "s",
          orderId: "1",
          status: "Failed",
          reason: "Declined · U16",
        });
        expect(payments.rows.some((r) => r.id === "pay3")).toBe(false);
        expect(p.courses[0]?.metrics[1]?.percent).toBe(100);
        expect(p.entries.find((e) => e.id === "pay1")).toMatchObject({
          method: "CARD",
          plan: "Part 1 of 2",
          reference: "gateway1",
        });
        for (const q of ["receipt&id=pay1", "certificate&id=b"]) {
          const pdf = await GET(request("?student=s&document=" + q));
          expect((await pdf.text()).slice(0, 4)).toBe("%PDF");
        }
        expect((await GET(request("?student=s&document=receipt&id=pay3"))).status).toBe(404);
        const reminder = {
          kind: "reminder",
          id: "due-a",
          channels: ["Email"],
          preview: p.entries.find((e) => e.preview)?.preview,
        };
        expect((await post(reminder)).status).toBe(200);
        expect((await post(reminder)).status).toBe(409);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]?.[0].to).toBe("guardian@example.test");
        const job = "interrupted-reminder";
        await db.collection<{ _id: string } & Record<string, unknown>>("payment_reminder_queue").insertOne({
          _id: job, actor: "admin", status: "SENDING", leaseUntil: new Date(0), runAt: new Date(0),
          input: { kind: "remind", items: [{ studentId: "s", id: reminder.id, preview: reminder.preview }], channels: ["Email"] },
        });
        await db.collection<{ _id: string }>("payment_reminder_locks").updateOne({ _id: "guardian" }, { $set: { operationId: job } });
        await db.collection<{ _id: string } & Record<string, unknown>>("payment_reminder_deliveries").insertOne({
          _id: JSON.stringify([job, "guardian", "Email"]), status: "sending", createdAt: new Date(0),
        });
        await runScheduledPaymentReminders();
        expect(send).toHaveBeenCalledTimes(1);
        expect(await db.collection<{ _id: string }>("payment_reminder_queue").findOne({ _id: job })).toMatchObject({ status: "NEEDS_REVIEW" });
        await charge("4", "a", "INSTALLMENT_2", 249900);
        expect((await profile()).due).toBe(0);
        expect((await post(reminder)).status).toBe(409);
        expect(
          (
            await post({
              kind: "message",
              id: "",
              channels: ["Email"],
              subject: "Update",
              text: "Hello",
              save: true,
            })
          ).status,
        ).toBe(200);
        expect((await profile()).notes[0]).toContain("Hello");
        expect((await post({ kind: "move", id: "a", batch: "two", reason: "Schedule change" })).status).toBe(
          200,
        );
        expect((await profile()).courses[0]?.batch).toBe("two");
        const pause = {
          kind: "pause",
          id: "a",
          from: indiaDay(),
          holdLive: true,
          keepRecordings: true,
          notify: true,
        };
        expect((await post({ ...pause, resumeOn: indiaDay() })).status).toBe(409);
        expect((await post(pause)).status).toBe(200);
        expect((await post(pause)).status).toBe(409);
        const held = (await profile()).courses.find((c) => c.id === "a")!;
        expect(held.status).toBe("Paused");
        expect(allowsLive(held)).toBe(false);
        expect(allowsReplay(held)).toBe(true);
        expect(await db.collection("enrollments").countDocuments({ id: "a", ...activeSeat() })).toBe(0);
        expect((await read("?status=Paused&course=a")).total).toBe(1);
        const resume = { kind: "resume", id: "a", pauseId: held.pause!.id };
        await db
          .collection("batches")
          .updateMany({}, { $set: { dayOfWeek: "Monday", startTime: "10:00", endTime: "11:00" } });
        expect((await post(resume)).status).toBe(409);
        await db
          .collection("batches")
          .updateOne({ id: "two" }, { $set: { dayOfWeek: "Tuesday", maxCapacity: 1 } });
        await db
          .collection("enrollments")
          .insertOne({ id: "occupied", studentId: "empty", cohortBatchId: "two", status: "ENROLLED" });
        expect((await post(resume)).status).toBe(409);
        await db.collection("batches").updateOne({ id: "two" }, { $set: { maxCapacity: 5 } });
        expect((await post({ kind: "resume", id: "a", pauseId: held.pause!.id })).status).toBe(200);
        expect((await profile()).courses.find((c) => c.id === "a")?.metrics[0]?.percent).toBe(36);
        const tomorrow = indiaDay(new Date(Date.now() + 86400000));
        expect((await post({ ...pause, from: tomorrow, notify: false })).status).toBe(200);
        expect((await profile()).courses.find((c) => c.id === "a")?.status).toBe("Active");
        await db
          .collection("enrollments")
          .updateOne({ id: "a" }, { $set: { "pause.from": "2020-01-01", "pause.resumeOn": indiaDay() } });
        expect(await resumeDue("s")).toBe(1);
        expect(await db.collection("learner_actions").countDocuments({ actor: "admin" })).toBe(3);

        expect((await post({ kind: "issue", id: "a" })).status).toBe(409);
        await db
          .collection("course_progress")
          .updateOne({ enrollmentId: "c" }, { $set: {
            status: "COMPLETED", completionPercentage: 100, totalWeeks: 1, milestones: [{ weekNumber: 1, completed: true }],
          } });
        await db.collection("enrollments").updateOne({ id: "c" }, { $set: { enrolledAt: new Date(+now - 1000) } });
        await dash.collection("class_sessions").insertOne({ id: "cert-class", courseId: "c", batchId: "one", status: "COMPLETED", endsAt: now });
        await dash.collection("class_attendance").insertOne({ studentId: "s", classId: "cert-class", courseId: "c", batchId: "one", status: "PRESENT" });
        const portfolio = { termId: "c", courseId: "c", batchId: "one", taskId: finalPortfolioTaskId, version: 1, taskTitle: "Final project" };
        await db.collection("build_submissions").insertOne({ ...portfolio, studentId: "empty", status: "reviewed", review: { grade: "Pass", reviewerId: "teacher" } });
        const detailParams = "?studentId=s&id=c";
        expect((await getCertification(request(detailParams, undefined, parent))).status).toBe(403);
        expect((await getCertification(request("?studentId=empty&id=c"))).status).toBe(404);
        expect((await post({ kind: "issue", id: "c" })).status).toBe(409);
        await db.collection("build_submissions").insertOne({ ...portfolio, studentId: "s", status: "submitted" });
        expect((await (await getCertification(request(detailParams))).json()).status).toBe("Waiting for teacher");
        await db.collection("build_submissions").updateOne({ termId: "c", studentId: "s" }, { $set: { status: "reviewed", review: { grade: "Pass", reviewerId: "teacher" } } });
        expect((await (await getCertification(request(detailParams))).json()).status).toBe("Ready to issue");
        const values = { studentId: "s", id: "c", title: "Course award", showOnProfile: false };
        expect((await certify(request("", { ...values, action: "draft" }))).status).toBe(200);
        expect((await (await getCertification(request(detailParams))).json()).draft.title).toBe(values.title);
        const issued = await Promise.all([certify(request("", { ...values, action: "issue" })), post({ kind: "issue", id: "c" })]);
        expect(issued.map(result => result.status).sort()).toEqual([200, 409]);
        expect((await post({ kind: "issue", id: "c" })).status).toBe(409);
        expect((await post({ kind: "certificate", id: "c" })).status).toBe(200);
        expect(send.mock.calls.at(-1)?.[0].pdf?.content.subarray(0, 4).toString()).toBe("%PDF");
        const cert = await db.collection("certificates").findOne({ enrollmentId: "c", studentId: "s" });
        expect(cert).toMatchObject({ status: "ISSUED", showOnProfile: false });
        const verification = new NextRequest("http://localhost/api/certification/verify?id=" + cert?.id);
        expect((await verifyCertificate(verification)).status).toBe(200);
        expect((await certify(request("", { ...values, action: "revoke" }))).status).toBe(200);
        expect((await verifyCertificate(verification)).status).toBe(404);
        expect((await post({ kind: "certificate", id: "c" })).status).toBe(404);
        await db.collection("enrollments").updateOne({ id: "c" }, { $set: { accessSource: "PILOT_GRANT" } });
        expect((await profile()).warnings?.join(" ")).toContain("Pilot access");
        await db.collection("enrollments").insertMany([
          { id: "lost", studentId: "absent", status: "PENDING_PAYMENT" },
          { id: "next", studentId: "s", courseId: "d", paymentPlan: "FULL", status: "PENDING_PAYMENT" },
        ]);
        expect((await read()).unlinked).toBe(1);
        await db.collection("orders").insertOne({
          id: "new",
          userId: "guardian",
          enrollmentId: "next",
          status: "AWAITING_PAYMENT",
          amountInPaise: 50000,
          orderType: "FULL_PAYMENT",
          expiresAt: new Date(Date.now() + 60000),
        });
        expect((await profile()).due).toBe(0);
        await db
          .collection("orders")
          .updateOne({ id: "new" }, { $set: { checkoutUrl: "https://example.test/checkout" } });
        const pending = (await profile()).entries.find((e) => e.id === "order-new");
        expect(pending?.preview).toContain("studentId=s");
        await db.collection("orders").updateOne({ id: "new" }, { $set: { expiresAt: new Date(0) } });
        expect((await post({ ...reminder, id: "order-new", preview: pending?.preview })).status).toBe(409);
        vi.stubEnv("THINKOVA_OWNER_USER_ID", "owner");
        const owner = await login("SUPER_ADMIN", "owner");
        vi.spyOn(cashfreeClient, "isConfigured").mockReturnValue(true);
        const gateway = vi.spyOn(cashfreeClient, "createRefund").mockImplementation(async (input) => ({
          ...input,
          cfRefundId: "cf-" + input.refundId,
          refundCurrency: "INR",
          refundStatus: "SUCCESS",
          environment: "SANDBOX",
          raw: {},
        }));
        const refund = {
          kind: "refund",
          id: "pay1",
          type: "partial",
          amount: 50000,
          reason: "CLIENT_WITHDRAWAL",
          removeAccess: false,
        };
        expect((await post({ ...refund, amount: 300001 })).status).toBe(409);
        expect((await post({ ...refund, id: "pay3" })).status).toBe(409);
        expect((await post(refund)).status).toBe(200);
        expect((await post(refund)).status).toBe(409);
        const queue = (await read()).pendingReviews;
        expect(queue).toMatchObject([{ studentId: "s", amount: refund.amount }]);
        expect(
          (
            await POST(
              request("", { kind: "review", student: "s", id: queue[0].id, decision: "reject" }, owner),
            )
          ).status,
        ).toBe(200);
        expect((await read()).pendingReviews).toEqual([]);
        expect((await post(refund)).status).toBe(200);
        const pendingReview = (await profile()).requests!.find((r) => r.status === "PENDING_APPROVAL")!;
        const approval = { kind: "review", student: "s", id: pendingReview.id, decision: "approve" };
        expect((await post(approval)).status).toBe(403);
        expect(gateway).not.toHaveBeenCalled();
        const approve = () => POST(request("", approval, owner));
        gateway.mockRejectedValueOnce(new Error("Connection lost before refund submission"));
        expect((await approve()).status).toBe(200);
        expect((await approve()).status).toBe(409);
        expect(gateway).toHaveBeenCalledTimes(1);
        const original = gateway.mock.calls[0]![0];
        await db.collection("refunds").updateOne({ id: original.refundId }, { $set: { initiatedAt: new Date(Date.now() - 120000) } });
        vi.spyOn(cashfreeClient, "getRefund").mockRejectedValue(new CashfreeRefundNotFound());
        vi.spyOn(cashfreeClient, "getPayments").mockResolvedValue([]);
        vi.spyOn(cashfreeClient, "getOrder").mockRejectedValue(new Error("Order gateway unavailable"));
        await syncPayments("admin");
        expect(gateway).toHaveBeenCalledTimes(2);
        expect(gateway.mock.calls[1]![0]).toEqual(original);
        await syncPayments("admin");
        expect(gateway).toHaveBeenCalledTimes(2);
        expect((await profile()).refunded).toBe(60000);
        expect((await profile()).courses.find((c) => c.id === "a")?.status).toBe("Active");
        expect(
          (await post({ ...refund, id: "pay4", type: "full", amount: 249900, removeAccess: true })).status,
        ).toBe(200);
        const second = (await profile()).requests!.find((r) => r.paymentId === "pay4")!;
        expect((await POST(request("", { ...approval, id: second.id }, owner))).status).toBe(200);
        expect((await profile()).courses.find((c) => c.id === "a")?.status).toBe("Refunded");

        expect((await profile()).due).toBe(0);
      });
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await driver.disconnect();
    }
  },
  30000,
);
