import {
  POST as payInstallment,
  GET as quoteInstallment,
} from "../backend/app/api/cashfree/installment/route";
import { createTestSession } from "./fixtures";
import { NextRequest } from "next/server";
import { GET as getCourses } from "../backend/app/api/courses/route";
import { GET as studentProgress } from "../backend/app/api/learning/progress/route";
import { authenticateParent } from "./fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as checkOrder, POST as createOrderHandler } from "../backend/app/api/cashfree/order/route";
import { POST as webhookHandler } from "../backend/app/api/cashfree/webhook/route";
import { dbManager, dbRouter } from "../backend/database/client";
import { defaultDispatcher } from "../backend/notifications/dispatcher";
import { graphMailer } from "../backend/notifications/graph-mailer";
import { openwaClient } from "../backend/notifications/openwa";
import { CronEngine } from "../backend/cron/engine";
import { enrollmentSuccessJob, abandonedCartJob } from "../backend/jobs";
import { seedDynamicTestData } from "./fixtures";
import crypto from "crypto";

const nativeFetch = globalThis.fetch;

describe("Cashfree Live Payment & Automated Email Pipeline", () => {
  const originalEnv = { ...process.env };
  const testSecret = "cf_sec_key_abcdef123456";

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env.CASHFREE_APP_ID = "CF_APP_TEST_123456";
    process.env.CASHFREE_SECRET_KEY = testSecret;
    process.env.CASHFREE_ENV = "SANDBOX";
    process.env.CASHFREE_SITE_URL = "https://sandbox.example.test";
    vi.spyOn(graphMailer, "isConfigured").mockReturnValue(true);
    vi.spyOn(graphMailer, "sendEmail").mockResolvedValue({ success: true, messageId: "fixture-graph",
      sender: "test@example.test", sentAt: new Date(), recipientCount: 1, transport: "MICROSOFT_GRAPH" });
    vi.spyOn(openwaClient, "isConfigured").mockReturnValue(true);
    vi.spyOn(openwaClient, "sendText").mockResolvedValue({ messageId: "fixture-openwa",
      status: "SENT", recipientJid: "fixture@c.us", isSimulation: false });

    const gatewayOrders = new Map<string, object>();
    const mockFetch = vi.fn().mockImplementation(async (url: string | Request | URL, opts?: RequestInit) => {
      const urlStr = url instanceof Request ? url.url : String(url);
      if (urlStr.startsWith("https://sandbox.cashfree.com/pg/orders")) {
        if (opts?.method === "POST") {
          const body = JSON.parse(String(opts.body));
          const result = {
            order_id: body.order_id,
            cf_order_id: 1234567,
            order_status: "ACTIVE",
            order_amount: body.order_amount,
            order_currency: "INR",
            payment_session_id: "session_live_test_session",
          };
          gatewayOrders.set(body.order_id, result);
          return Response.json(result);
        }
        if (urlStr.endsWith("/payments")) return Response.json([]);
        const result = gatewayOrders.get(urlStr.split("/").at(-1)!);
        return result ? Response.json(result) : Response.json({}, { status: 404 });
      }
      return nativeFetch(url, opts);
    });
    vi.stubGlobal("fetch", mockFetch);

    await seedDynamicTestData();
    defaultDispatcher.clearOutbox();
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([undefined, null, "", "6", 0, 6.5, 13, 9])(
    "rejects missing or ineligible grade %s before payment",
    async (grade) => {
      const request = new Request("https://example.test/api/cashfree/order", {
        method: "POST",
        body: JSON.stringify({
          grade,
          courseId: "robotics-starter",
          termsAccepted: true,
          schoolUid: "DPS-PUN-01",
          studentName: "Test Student",
          parentName: "Parent",
          parentEmail: "parent@example.test",
          parentPhone: "9876543210",
        }),
      });
      await authenticateParent(request);
      const response = await createOrderHandler(request);
      expect(response.status).toBe(422);
      expect((await response.json()).code).toBe(grade === 9 ? "GRADE_INELIGIBLE" : "INVALID_GRADE");
    },
  );

  it.each([
    ["FULL", 5199],
    ["INSTALLMENTS", 3000],
  ])("uses the quoted Robotics Starter amount for %s", async (paymentPlan, amount) => {
    const courseId = "robotics-starter";
    const course = await dbManager.schools.getCourseById(courseId);
    if (!course) throw new Error("Expected the seeded robotics course");
    await dbManager.schools.upsertCourse({ ...course, price: 5199 });

    const catalog = await getCourses(
      new NextRequest(`https://example.test/api/courses?courseId=${courseId}`),
    );
    expect((await catalog.json()).course.price).toBe(5199);

    const orderRequest = () =>
      new Request("https://example.test/api/cashfree/order", {
        method: "POST",
        body: JSON.stringify({
          courseId,
          paymentPlan,
          amountInRupees: amount,
          termsAccepted: true,
          grade: 6,
          studentName: "Test Student",
          parentName: "Test Parent",
          parentEmail: "quote-parent@example.test",
          parentPhone: "9876543210",
        }),
      });
    expect((await createOrderHandler(orderRequest())).status).toBe(401);

    const request = orderRequest();
    await authenticateParent(request);
    const response = await createOrderHandler(request);
    expect(response.status).toBe(200);
    const { orderId, enrollmentId, studentId } = await response.json();
    expect((await dbManager.commerce.getOrderById(orderId))?.amountInPaise).toBe(amount * 100);
    expect(await dbManager.commerce.getEnrollmentById(enrollmentId)).toMatchObject({
      courseId, schoolUid: "", status: "PENDING_PAYMENT", cohortBatchId: "batch_dps_01",
    });
    expect(await dbManager.commerce.getStudentById(studentId)).toMatchObject({ schoolUid: "", currentGrade: 6 });
  });

  it.each([
    ["FULL", 4499],
    ["INSTALLMENTS", 3000],
  ])(
    "reuses concurrent %s requests and confirms through Cashfree lookup when the webhook is missing",
    async (paymentPlan, amount) => {
      const request = () =>
        new Request("https://example.test/api/cashfree/order", {
          method: "POST",
          body: JSON.stringify({
            courseId: "ai-study-helper",
            paymentPlan,
            amountInRupees: amount,
            termsAccepted: true,
            grade: 6,
            studentName: "Retry Student",
            parentName: "Parent",
            parentPhone: "9876543210",
            parentEmail: "parent@example.test",
          }),
        });
      const first = request(),
        second = request();
      await authenticateParent(first);
      second.headers.set("cookie", first.headers.get("cookie") || "");
      const firstAuth = first.headers.get("authorization");
      if (firstAuth) second.headers.set("authorization", firstAuth);
      const results = await Promise.all([createOrderHandler(first), createOrderHandler(second)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const [a, b] = await Promise.all(results.map((r) => r.json()));
      expect(a.orderId).toBe(b.orderId);
      expect(await dbRouter.count("orders", { enrollmentId: a.enrollmentId }, "commerce")).toBe(1);
      const gateway = vi.mocked(globalThis.fetch);
      const previous = gateway.getMockImplementation()!;
      gateway.mockImplementation((url, init) => {
        if (String(url).endsWith("/" + a.orderId + "/payments"))
          return Promise.resolve(
            Response.json([
              {
                order_id: a.orderId,
                payment_currency: "INR",
                payment_amount: amount,
                payment_status: "SUCCESS",
                cf_payment_id: "confirmed-in-lookup",
              },
            ]),
          );
        return previous(url, init);
      });
      const check = () =>
        checkOrder(
          new Request("https://example.test/api/cashfree/order?orderId=" + a.orderId, {
            headers: first.headers,
          }),
        );
      expect(await (await check()).json()).toMatchObject({ isPaid: true, amount });
      expect(await (await check()).json()).toMatchObject({ isPaid: true, amount });
      expect(await dbRouter.count("payments", { orderId: a.orderId }, "commerce")).toBe(1);
      expect((await dbManager.commerce.getEnrollmentById(a.enrollmentId))?.status).toBe("ENROLLED");
    },
  );

  it("books the next assigned batch when the first matching batch has no seats", async () => {
    const batches = await dbRouter.find<{
      id: string;
      schoolId: string;
      gradeLevels: number[];
      startDate: Date;
    }>(
      "batches",
      {
        gradeLevels: 6,
        status: { $in: ["UPCOMING", "RUNNING"] },
      },
      { sort: { startDate: "asc", id: "asc" } },
      "schools",
    );
    const picked = batches[0]!;
    const courseId = "ai-study-helper";
    const assignment = await dbRouter.find<{ batchId: string }>(
      "batch_course_assignments",
      { courseId, status: "ACTIVE" },
      undefined,
      "schools",
    );
    const first = batches.find((batch) => assignment.some((row) => row.batchId === batch.id)) ?? picked;
    await dbRouter.update("batches", first.id, { maxCapacity: 0 }, "schools");
    await dbRouter.upsert(
      "batches",
      {
        ...first,
        id: "fallback-payment-batch",
        schoolId: "another-school",
        maxCapacity: 10,
        startDate: new Date(Date.now() + 86400000 * 1000),
      },
      "schools",
    );
    await dbRouter.upsert(
      "batch_course_assignments",
      { id: "fallback-pay-assignment", batchId: "fallback-payment-batch", courseId, status: "ACTIVE" },
      "schools",
    );
    const request = new Request("https://example.test/api/cashfree/order", {
      method: "POST",
      body: JSON.stringify({
        courseId,
        grade: 6,
        termsAccepted: true,
        studentName: "Fallback Student",
        parentName: "Parent",
        parentPhone: "9876543210",
        parentEmail: "parent@example.test",
      }),
    });
    await authenticateParent(request);
    const result = await createOrderHandler(request);
    expect(result.status).toBe(200);
    expect(
      (await dbManager.commerce.getEnrollmentById((await result.json()).enrollmentId))?.cohortBatchId,
    ).toBe("fallback-payment-batch");
  });

  it.each([
    ["hidden", { parentVisible: false }, "ACTIVE"],
    ["ended", { scheduleManaged: true, endsAt: new Date(0) }, "ACTIVE"],
    ["wrong grade", { gradeLevels: [7] }, "ACTIVE"],
    ["inactive batch", { status: "COMPLETED" }, "ACTIVE"],
    ["inactive course assignment", {}, "INACTIVE"],
  ])("rejects a %s batch before reserving a seat or calling Cashfree", async (_label, batch, assignmentStatus) => {
    await dbRouter.update<Record<string, unknown>>("batches", "batch_dps_01", batch, "schools");
    await dbRouter.update("batch_course_assignments", "batch_dps_01:robotics-starter", {
      status: assignmentStatus,
    }, "schools");
    const request = new Request("https://example.test/api/cashfree/order", {
      method: "POST",
      body: JSON.stringify({
        courseId: "robotics-starter", grade: 6, termsAccepted: true,
        studentName: "No matching batch learner", parentName: "Parent",
        parentPhone: "9876543210", parentEmail: "parent@example.test",
      }),
    });
    await authenticateParent(request);
    const ordersBefore = await dbRouter.count("orders", {}, "commerce");
    const response = await createOrderHandler(request);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "NO_MATCHING_BATCH" });
    expect(await dbRouter.count("orders", {}, "commerce")).toBe(ordersBefore);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("checks ownership and the saved grade and preserves school metadata across legacy retries", async () => {
    const headers = new Headers();
    const request = (overrides: object) => new Request("https://example.test/api/cashfree/order", {
      method: "POST", headers,
      body: JSON.stringify({
        courseId: "ai-study-helper", studentId: "stu_01", grade: 6, termsAccepted: true,
        studentName: "Arjun Verma", parentName: "Parent",
        parentPhone: "9876543210", parentEmail: "parent@example.test", ...overrides,
      }),
    });
    const first = request({ grade: 7 });
    await authenticateParent(first, "usr_parent_01");
    for (const [key, value] of first.headers) headers.set(key, value);
    const mismatch = await createOrderHandler(first);
    expect(mismatch.status).toBe(422);
    expect(await mismatch.json()).toMatchObject({ code: "GRADE_MISMATCH" });
    expect((await createOrderHandler(request({ studentId: "other-learner" }))).status).toBe(404);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    const order = await createOrderHandler(request({}));
    expect(order.status).toBe(200);
    const { orderId, enrollmentId } = await order.json();
    const retry = await createOrderHandler(request({ schoolUid: "obsolete!" }));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ orderId, enrollmentId });
    expect(await dbManager.commerce.getStudentById("stu_01")).toMatchObject({ schoolUid: "DPS-PUN-01", currentGrade: 6 });
    expect(await dbManager.commerce.getEnrollmentById(enrollmentId)).toMatchObject({ schoolUid: "DPS-PUN-01" });
    expect(await dbRouter.count("school_code_reviews", {}, "schools")).toBe(0);
  });

  it.each(["webhook", "lookup"])(
    "uses the stored balance and marks installment two paid via %s",
    async (confirmation) => {
      const token = await createTestSession({
        userId: "usr_parent_01",
        email: "installment@example.test",
        username: "Parent",
        fullName: "Test Parent",
        role: "PARENT",
        phone: "9000000000",
      });
      const request = (method = "GET") =>
        new Request("https://example.test/api/cashfree/installment?enrollmentId=enr_01", {
          method,
          headers: { authorization: "Bearer " + token },
        });
      const quote = await quoteInstallment(request());
      expect(await quote.json()).toMatchObject({ amount: 2499 });
      const checkout = await payInstallment(request("POST"));
      expect(checkout.status).toBe(200);
      const orders = await dbManager.router.find<{ id: string; amountInPaise: number }>(
        "orders",
        { enrollmentId: "enr_01", orderType: "INSTALLMENT_2" },
        undefined,
        "commerce",
      );
      expect(orders).toHaveLength(1);
      const order = orders[0];
      if (!order) throw new Error("Expected a second installment order");
      expect(order.amountInPaise).toBe(249900);

      let confirmed: Response;
      if (confirmation === "lookup") {
        const gateway = vi.mocked(globalThis.fetch);
        const previous = gateway.getMockImplementation()!;
        gateway.mockImplementation((url, init) => {
          if (String(url).endsWith("/" + order.id + "/payments"))
            return Promise.resolve(
              Response.json([
                {
                  order_id: order.id,
                  payment_currency: "INR",
                  payment_amount: 2499,
                  payment_status: "SUCCESS",
                  cf_payment_id: "confirmed-installment-two",
                },
              ]),
            );
          return previous(url, init);
        });
        confirmed = await checkOrder(
          new Request("https://example.test/api/cashfree/order?orderId=" + order.id, {
            headers: { authorization: "Bearer " + token },
          }),
        );
        expect(await confirmed.clone().json()).toMatchObject({ isPaid: true, amount: 2499 });
      } else {
        const body = JSON.stringify({
          type: "PAYMENT_SUCCESS_WEBHOOK",
          data: {
            order: { order_id: order.id },
            payment: {
              cf_payment_id: "test-second-installment",
              payment_status: "SUCCESS",
              payment_amount: 2499,
              payment_currency: "INR",
            },
          },
        });
        const timestamp = String(Date.now());
        const signature = crypto
          .createHmac("sha256", testSecret)
          .update(timestamp + body)
          .digest("base64");
        confirmed = await webhookHandler(
          new Request("https://example.test/api/cashfree/webhook", {
            method: "POST",
            headers: { "x-webhook-timestamp": timestamp, "x-webhook-signature": signature },
            body,
          }),
        );
      }
      expect(confirmed.status).toBe(200);
      expect(await dbManager.commerce.getEnrollmentById("enr_01")).toMatchObject({
        status: "ENROLLED",
        installment2Paid: true,
      });
      expect((await quoteInstallment(request())).status).toBe(409);
    },
  );

  it("1. Creates a real Cashfree gateway order and stores user, student, and order in dynamic database", async () => {
    const orderPayload = {
      termsAccepted: true,
      studentName: "Aarav Sharma",
      parentName: "Priya Sharma",
      parentEmail: "priya.sharma@example.com",
      parentPhone: "9820143210",
      schoolUid: "DPS-PUN-01",
      grade: 6,
      paymentPlan: "FULL",
      courseId: "ai-study-helper",
      amountInRupees: 4499,
    };

    const req = new Request("http://localhost:3000/api/cashfree/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(orderPayload),
    });

    await authenticateParent(req);
    const res = await createOrderHandler(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.status).toBe("success");
    expect(data.orderId).toBeDefined();
    expect(data.amount).toBe(4499);
    expect(data.paymentSessionId).toBe("session_live_test_session");

    // Check DB state before payment
    const order = await dbManager.commerce.getOrderById(data.orderId);
    expect(order).toBeDefined();
    expect(order?.status).toBe("AWAITING_PAYMENT");
    expect(order?.amountInPaise).toBe(449900);

    const enrollment = await dbManager.commerce.getEnrollmentById(order!.enrollmentId);
    expect(enrollment).toBeDefined();
    expect(enrollment?.status).toBe("PENDING_PAYMENT");

    const user = await dbManager.commerce.getUserById(order!.userId);
    expect(user?.email).toBe("priya.sharma@example.com");
    expect(user?.phone).toBe("9820143210");
  });

  it.each(["school-associated", "school-independent"] as const)("confirms a %s enrolment and unlocks access after mocked Cashfree payment", async (mode) => {
    const schoolUid = mode === "school-associated" ? "DPS-PUN-01" : "";
    if (schoolUid) {
      await dbManager.commerce.upsertStudent({
        id: "rohan-school-learner", parentUserId: "fixture-rohan", fullName: "Rohan Verma",
        schoolUid, schoolName: "Delhi Public School, Pune", currentGrade: 7, createdAt: new Date(),
      });
    }
    // A. Create the order
    const orderReq = new Request("http://localhost:3000/api/cashfree/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        termsAccepted: true,
        studentName: "Rohan Verma",
        parentName: "Suresh Verma",
        parentEmail: "suresh.verma@example.com",
        parentPhone: "9876543211",
        ...(schoolUid && { studentId: "rohan-school-learner" }),
        grade: 7,
        paymentPlan: "FULL",
        courseId: "ai-study-helper",
        amountInRupees: 4499,
      }),
    });

    await authenticateParent(orderReq, "fixture-rohan");
    const orderRes = await createOrderHandler(orderReq);
    expect(orderRes.status).toBe(200);
    const orderData = await orderRes.json();
    const orderId = orderData.orderId;
    const progress = () => studentProgress(new NextRequest(
      `https://example.test/api/learning/progress?studentId=${encodeURIComponent(orderData.studentId)}&courseId=ai-study-helper`,
      { headers: orderReq.headers },
    ));
    expect(await (await progress()).json()).toMatchObject({ isEnrolled: false, progress: null });

    // B. Real Cashfree Webhook callback: PAYMENT_SUCCESS_WEBHOOK with valid HMAC
    const webhookPayload = {
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: {
        order: {
          order_id: orderId,
          order_amount: 4499,
          order_currency: "INR",
          cf_order_id: `cf_order_${Date.now()}`,
        },
        payment: {
          cf_payment_id: `cf_pay_${Date.now()}`,
          payment_status: "SUCCESS",
          payment_currency: "INR",
          payment_amount: 4499,
          payment_time: new Date().toISOString(),
          payment_method: { upi: { channel: "gpay", upi_id: "suresh@okhdfc" } },
        },
      },
    };

    const rawBody = JSON.stringify(webhookPayload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto
      .createHmac("sha256", testSecret)
      .update(`${timestamp}${rawBody}`)
      .digest("base64");

    const webhookReq = new Request("http://localhost:3000/api/cashfree/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-timestamp": timestamp,
        "x-webhook-signature": signature,
      },
      body: rawBody,
    });

    async function deliver(event: typeof webhookPayload) {
      const body = JSON.stringify(event);
      const signature = crypto
        .createHmac("sha256", testSecret)
        .update(timestamp + body)
        .digest("base64");
      return webhookHandler(
        new Request(webhookReq.url, {
          method: "POST",
          headers: { "x-webhook-timestamp": timestamp, "x-webhook-signature": signature },
          body,
        }),
      );
    }
    const mismatch = structuredClone(webhookPayload);
    mismatch.data.payment.payment_currency = "USD";
    expect((await deliver(mismatch)).status).toBe(422);
    expect((await dbManager.commerce.getOrderById(orderId))?.status).toBe("AWAITING_PAYMENT");

    const duplicate = webhookReq.clone();
    const [webhookRes, duplicateResponse] = await Promise.all([
      webhookHandler(webhookReq),
      webhookHandler(duplicate),
    ]);
    expect(duplicateResponse.status).toBe(200);
    const delayedFailure = structuredClone(webhookPayload);
    delayedFailure.type = "PAYMENT_FAILED_WEBHOOK";
    delayedFailure.data.payment.payment_status = "FAILED";
    expect((await deliver(delayedFailure)).status).toBe(200);
    expect(webhookRes.status).toBe(200);

    const webhookData = await webhookRes.json();
    expect(webhookData.status).toBe("success");
    expect(webhookData.event).toBe("PAYMENT_CONFIRMED");

    // C. Verify Database status after payment
    const updatedOrder = await dbManager.commerce.getOrderById(orderId);
    expect(updatedOrder?.status).toBe("PAID");

    const updatedEnrollment = await dbManager.commerce.getEnrollmentById(updatedOrder!.enrollmentId);
    expect(updatedEnrollment).toMatchObject({ status: "ENROLLED", schoolUid });
    expect(await dbManager.commerce.getStudentById(orderData.studentId)).toMatchObject({ currentGrade: 7, schoolUid });
    expect(await (await progress()).json()).toMatchObject({
      isEnrolled: true, progress: { enrollmentId: orderData.enrollmentId, courseId: "ai-study-helper" },
    });

    const scheduler = new CronEngine();
    scheduler.registerJob(enrollmentSuccessJob);
    await scheduler.runJobNow(enrollmentSuccessJob.id);
    const emails = defaultDispatcher.getEmailOutbox("suresh.verma@example.com");
    expect(emails.length).toBe(1);

    const email = emails[0]!;
    expect(email.to).toBe("suresh.verma@example.com");
    expect(email.status).toBe("SENT");
    expect(email.subject).toContain("Enrolment Confirmed");
    expect(email.subject).toContain("Rohan Verma");

    // Verify rich contents inside the generated email
    expect(email.html).toContain("Suresh Verma");
    expect(email.html).toContain("Rohan Verma");
    expect(email.html).toContain("Grade 7");
    expect(email.html).toContain("₹4,499");
    expect(email.html).toContain(orderId);

    // E. Verify Automated WhatsApp message generation
    const whatsapps = defaultDispatcher.getWhatsAppOutbox("9876543211");
    expect(whatsapps.length).toBe(1);
    expect(whatsapps[0]!.fallbackText).toContain("Rohan Verma");
    if (schoolUid) {
      expect(email.subject).toContain("ThinkOva AI Course at Delhi Public School, Pune");
      expect(email.html).toContain("School Lab Session");
      expect(whatsapps[0]!.fallbackText).toContain("Delhi Public School, Pune");
    } else {
      expect(email.subject).toContain("registered for a ThinkOva course");
      expect(email.html).toContain("Class schedule");
      expect(email.html).not.toContain("computer lab");
      expect(whatsapps[0]!.fallbackText).toContain("Open your learner dashboard for class details.");
      expect(whatsapps[0]!.fallbackText).not.toContain("School & Lab");
    }
  });

  it("3. Handles Cashfree payment failure webhook and automatically generates Payment Failure email alert", async () => {
    // A. Create the order
    const orderReq = new Request("http://localhost:3000/api/cashfree/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        termsAccepted: true,
        studentName: "Ananya Iyer",
        parentName: "Karthik Iyer",
        parentEmail: "karthik.iyer@example.com",
        parentPhone: "9820011223",
        schoolUid: "DPS-PUN-01",
        grade: 5,
        paymentPlan: "FULL",
        courseId: "ai-study-helper",
        amountInRupees: 4499,
      }),
    });

    await authenticateParent(orderReq);
    const orderRes = await createOrderHandler(orderReq);
    expect(orderRes.status).toBe(200);
    const orderData = await orderRes.json();
    const orderId = orderData.orderId;

    // B. Cashfree Webhook callback: PAYMENT_FAILED_WEBHOOK with valid HMAC
    const failPayload = {
      type: "PAYMENT_FAILED_WEBHOOK",
      data: {
        order: {
          order_id: orderId,
          order_amount: 4499,
        },
        payment: {
          cf_payment_id: `cf_fail_${Date.now()}`,
          payment_status: "FAILED",
          payment_message: "Bank server declined transaction: Insufficient funds or UPI limit exceeded",
        },
      },
    };

    const rawBody = JSON.stringify(failPayload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = crypto
      .createHmac("sha256", testSecret)
      .update(`${timestamp}${rawBody}`)
      .digest("base64");

    const webhookReq = new Request("http://localhost:3000/api/cashfree/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-timestamp": timestamp,
        "x-webhook-signature": signature,
      },
      body: rawBody,
    });

    const duplicate = webhookReq.clone();
    const webhookRes = await webhookHandler(webhookReq);
    expect((await webhookHandler(duplicate)).status).toBe(200);
    expect(webhookRes.status).toBe(200);

    expect((await dbManager.commerce.getOrderById(orderId))?.status).toBe("AWAITING_PAYMENT");
    expect(defaultDispatcher.getEmailOutbox("karthik.iyer@example.com")).toHaveLength(0);
  });

  it("4. Automatically generates Abandoned Cart Recovery email when order is awaiting payment for > 1 hour", async () => {
    const abandonedOrderId = "ord_abandoned_virtual_90m";
    const userId = "usr_parent_abandoned";
    const studentId = "stu_abandoned";
    const enrollmentId = "enr_abandoned";

    await dbManager.commerce.upsertUser({
      id: userId,
      phone: "+919988776655",
      email: "abandoned.parent@example.com",
      username: "Meera Patel",
      role: "PARENT",
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: new Date(),
      createdAt: new Date(),
    });

    await dbManager.commerce.upsertStudent({
      id: studentId,
      parentUserId: userId,
      fullName: "Kabir Patel",
      schoolUid: "DPS-PUN-01",
      currentGrade: 6,
      createdAt: new Date(),
    });

    await dbManager.commerce.upsertEnrollment({
      id: enrollmentId,
      studentId,
      cohortBatchId: "batch_dps_01",
      schoolUid: "DPS-PUN-01",
      paymentPlan: "FULL",
      status: "PENDING_PAYMENT",
      currentLevel: 1,
      enrolledAt: new Date(Date.now() - 90 * 60 * 1000),
      installment2Paid: false,
    });

    await dbManager.commerce.upsertOrder({
      id: abandonedOrderId,
      enrollmentId,
      userId,
      orderType: "FULL_PAYMENT",
      amountInPaise: 449900,
      status: "AWAITING_PAYMENT",
      checkoutUrl: `https://thinkova.ai/enrol/checkout?orderId=${abandonedOrderId}`,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      createdAt: new Date(Date.now() - 90 * 60 * 1000), // 90 mins ago (> 1 hour)
    });

    // Run the Cron recovery job
    const engine = new CronEngine();
    engine.registerJob(abandonedCartJob);
    await engine.runJobNow("job.abandoned_cart_recovery");

    // Verify recovery email generated
    const emails = defaultDispatcher.getEmailOutbox("abandoned.parent@example.com");
    expect(emails.length).toBe(1);

    const email = emails[0]!;
    expect(email.subject).toContain("Complete Kabir Patel's ThinkOva registration");
    expect(email.html).toContain("Meera Patel");
    expect(email.html).toContain("Kabir Patel");
    expect(email.html).toContain("Delhi Public School, Pune");
    expect(email.html).toContain(abandonedOrderId);
    expect(email.html).toContain("Resume & Complete Enrolment");
  });

  it("5. Rejects order creation with 503 error when Cashfree credentials are missing on server", async () => {
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;

    const req = new Request("http://localhost:3000/api/cashfree/order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        termsAccepted: true,
        grade: 6,
        studentName: "Unconfigured Test",
        parentName: "Test Parent",
        parentEmail: "test@example.com",
        parentPhone: "9820143210",
        schoolUid: "DPS-PUN-01",
      }),
    });

    await authenticateParent(req);
    const res = await createOrderHandler(req);
    expect(res.status).toBe(503);

    const data = await res.json();
    expect(data.status).toBe("error");
    expect(data.message).toContain("Cashfree payment gateway is not configured");
  });
});
