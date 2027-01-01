import { createHmac, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as checkout, GET as verify } from "@backend/app/api/cashfree/order/route";
import { POST as webhook } from "@backend/app/api/cashfree/webhook/route";
import { GET as getSession } from "@backend/app/api/auth/me/route";
import { createTestSession } from "./fixtures";
import { GET as getProgress } from "@backend/app/api/learning/progress/route";
import { dbManager, dbRouter } from "@backend/database/client";
import { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import type { EnrollmentEntity, OrderEntity, PaymentEntity, RefundEntity } from "@backend/database/types";
import { activateLearnerSubscription, getLearnerSubscription } from "@backend/payments/subscriptions";
import { confirmCashfreePayment } from "@backend/payments/confirmation";
import {
  isSubscriptionPlan,
  monthlyCostOverYear,
  subscriptionGstLabel,
  subscriptionGstPercent,
  subscriptionPeriodEnd,
  subscriptionPlans,
  subscriptionPriceLabels,
  subscriptionPriceSummary,
  yearlyApproximateMonthlyCost,
  yearlyDiscountPercent,
  yearlySavings,
} from "@shared/lib/subscription-pricing";
import { authenticateParent, seedDynamicTestData } from "./fixtures";

const secret = "fixture-only-cashfree-secret";
const endpoint = "https://sandbox.example.test/api/cashfree/order";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function gateway() {
  vi.stubEnv("CASHFREE_APP_ID", "fixture-only");
  vi.stubEnv("CASHFREE_SECRET_KEY", secret);
  vi.stubEnv("CASHFREE_ENV", "SANDBOX");
  vi.stubEnv("CASHFREE_SITE_URL", "https://sandbox.example.test");
  const orders = new Map<string, object>();
  const attempts = new Map<string, object[]>();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== "https://sandbox.cashfree.com") throw Error("Unexpected external call");
    if (options?.method === "POST") {
      const order = JSON.parse(String(options.body));
      const result = { ...order, cf_order_id: "fixture", order_status: "ACTIVE", payment_session_id: "fixture-session" };
      orders.set(order.order_id, result);
      return Response.json(result);
    }
    const parts = url.pathname.split("/");
    if (parts.at(-1) === "payments") return Response.json(attempts.get(parts.at(-2)!) ?? []);
    const order = orders.get(parts.at(-1)!);
    return Response.json(order ?? {}, { status: order ? 200 : 404 });
  }));
  return { orders, attempts };
}

function attempt(orderId: string, amount: number, success = true) {
  return {
    order_id: orderId, payment_status: success ? "SUCCESS" : "FAILED",
    payment_amount: amount, payment_currency: "INR", cf_payment_id: (success ? "paid-" : "failed-") + orderId,
  };
}

function deliver(orderId: string, amount: number, success = true) {
  return signedWebhook({
    type: success ? "PAYMENT_SUCCESS_WEBHOOK" : "PAYMENT_FAILED_WEBHOOK",
    data: { order: { order_id: orderId }, payment: attempt(orderId, amount, success) },
  });
}

function signedWebhook(event: object) {
  const body = JSON.stringify(event);
  const timestamp = String(Date.now());
  return webhook(new Request("https://sandbox.example.test/api/cashfree/webhook", {
    method: "POST", body, headers: {
      "x-webhook-timestamp": timestamp,
      "x-webhook-signature": createHmac("sha256", secret).update(timestamp + body).digest("base64"),
    },
  }));
}

async function seedRefund(order: OrderEntity, amount: number) {
  const [payment] = await dbRouter.find<PaymentEntity>("payments", { orderId: order.id }, undefined, "commerce");
  const refund: RefundEntity = {
    id: randomUUID(), paymentId: payment!.id, enrollmentId: order.enrollmentId, amountInPaise: amount,
    reason: "CLIENT_WITHDRAWAL", initiatedBy: "MANAGEMENT", status: "PROCESSING",
    initiatedAt: new Date(), estimatedCreditDays: "5–7",
  };
  await dbManager.commerce.upsertRefund(refund);
  return refund;
}

function deliverRefund(refund: RefundEntity, status: "PENDING" | "SUCCESS") {
  return signedWebhook({ type: "REFUND_STATUS_WEBHOOK", data: { refund: {
    refund_id: refund.id, refund_amount: refund.amountInPaise / 100, refund_currency: "INR", refund_status: status,
  } } });
}

const payload = {
  subscriptionPlan: "monthly", studentName: "Subscription learner", parentName: "Fixture parent",
  parentPhone: "9876543210", parentEmail: "subscription@example.test", grade: 6,
  termsAccepted: true, courseId: "robotics-starter",
};

function request(body: object, headers?: Headers) {
  return new Request(endpoint, { method: "POST", body: JSON.stringify(body), headers });
}

async function verifiedProgress(headers: Headers, studentId: string, courseId = payload.courseId) {
  const query = new URLSearchParams({ studentId, courseId });
  const response = await getProgress(new NextRequest("https://sandbox.example.test/api/learning/progress?" + query, { headers }));
  expect(response.status).toBe(200);
  return response.json();
}

describe("learner subscription checkout", () => {
  it("prices on the server, gates learning until verified and renews manually after expiration", async () => {
    await seedDynamicTestData();
    const { orders, attempts } = gateway();
    const first = request({ ...payload, returnUrl: "https://sandbox.example.test/admin?role=admin", parentPhone: "+91 98765 43210" });
    await authenticateParent(first, "usr_parent_01");
    const headers = first.headers;
    const initialOrderCount = await dbRouter.count("orders", {}, "commerce");
    for (const fields of [{ parentName: " " }, { parentEmail: "invalid" }, { parentPhone: "123" }]) {
      expect((await checkout(request({ ...payload, ...fields }, headers))).status).toBe(422);
    }
    expect(orders.size).toBe(0);
    expect(await dbRouter.count("orders", {}, "commerce")).toBe(initialOrderCount);
    expect((await checkout(request({ ...payload, amountInRupees: 1 }, headers))).status).toBe(400);
    const response = await checkout(first);
    const a = await response.json();
    expect(response.status, JSON.stringify(a)).toBe(200);
    expect(a.amount).toBe(349);
    expect(orders.get(a.orderId)).toMatchObject({
      order_amount: 349, order_currency: "INR",
      order_meta: { return_url: "https://sandbox.example.test/confirmation?order_id=" + a.orderId },
      customer_details: { customer_name: payload.parentName, customer_email: payload.parentEmail, customer_phone: "9876543210" },
    });
    expect((await checkout(request({ ...payload, courseId: "ai-study-helper", studentId: a.studentId }, headers))).status).toBe(409);
    const admin = await createTestSession({ userId: "fixture-admin", email: "admin@example.test",
      fullName: "Test admin", username: "admin", role: "SUPER_ADMIN" });
    const staff = new Headers({ authorization: "Bearer " + admin });
    expect((await checkout(request(payload, staff))).status).toBe(403);
    expect((await verify(new Request(endpoint + "?studentId=" + a.studentId, { headers: staff }))).status).toBe(403);
    expect((await deliver(a.orderId, 349, false)).status).toBe(200);
    expect(await getLearnerSubscription(a.studentId)).toBeNull();
    const planStatus = () => verify(new Request(endpoint + "?studentId=" + a.studentId, { headers }));
    expect(await (await planStatus()).json()).toMatchObject({ expiresAt: null, plan: null });
    expect(await verifiedProgress(headers, a.studentId)).toMatchObject({ isEnrolled: false, progress: null });
    attempts.set(a.orderId, [attempt(a.orderId, 349)]);
    const verification = () => verify(new Request(endpoint + "?orderId=" + a.orderId, { headers }));
    const [lookup, callback] = await Promise.all([verification(), deliver(a.orderId, 349)]);
    expect(await lookup.json()).toMatchObject({ isPaid: true, subscriptionPlan: "monthly" });
    expect(callback.status).toBe(200);
    expect(await (await planStatus()).json()).toMatchObject({ expiresAt: expect.any(String), plan: "monthly" });
    expect(await dbRouter.count("subscription_applied_orders", { studentId: a.studentId }, "commerce")).toBe(1);
    expect(await verifiedProgress(headers, a.studentId)).toMatchObject({ isEnrolled: true });

    const other = await checkout(request({ ...payload, courseId: "ai-study-helper", studentId: a.studentId, joinOnly: true }, headers));
    expect(await other.json()).toMatchObject({ covered: true });
    expect(orders.size).toBe(1);
    expect(await verifiedProgress(headers, a.studentId, "ai-study-helper")).toMatchObject({ isEnrolled: true });
    const sessionBeforeExpiry = await getSession(new NextRequest("https://sandbox.example.test/api/auth/me", { headers }));
    expect((await sessionBeforeExpiry.json()).students).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.studentId, activeCourseIds: expect.arrayContaining(["robotics-starter", "ai-study-helper"]) }),
    ]));

    const originalOrder = (await dbManager.commerce.getOrderById(a.orderId))!;
    const fullRefund = await seedRefund(originalOrder, originalOrder.amountInPaise);
    expect((await deliverRefund(fullRefund, "PENDING")).status).toBe(200);
    expect(await verifiedProgress(headers, a.studentId)).toMatchObject({ isEnrolled: true });
    expect((await deliverRefund(fullRefund, "SUCCESS")).status).toBe(200);
    expect((await deliverRefund(fullRefund, "SUCCESS")).status).toBe(200);
    const expired = new Date(0);
    expect(await (await planStatus()).json()).toMatchObject({ expiresAt: expired.toISOString(), plan: "monthly" });
    const terms = await dbManager.commerce.getEnrollmentsByStudentId(a.studentId);
    expect(terms).toHaveLength(2);
    expect(terms.every(term => term.status === "ENROLLED" && +new Date(term.subscriptionAccessUntil!) === +expired)).toBe(true);
    expect(await verifiedProgress(headers, a.studentId)).toMatchObject({ isEnrolled: false, progress: null });
    expect(await verifiedProgress(headers, a.studentId, "ai-study-helper")).toMatchObject({ isEnrolled: false, progress: null });
    expect(await verifiedProgress(headers, "stu_01")).toMatchObject({ isEnrolled: true });
    expect((await checkout(request({ ...payload, studentId: a.studentId, joinOnly: true }, headers))).status).toBe(409);

    await dbRouter.update("batches", "batch_dps_01", { status: "COMPLETED" }, "schools");
    expect((await checkout(request({ ...payload, studentId: a.studentId }, headers))).status).toBe(409);
    const beforeRenewal = await dbManager.commerce.getEnrollmentsByStudentId(a.studentId);
    const renewBody = { parentName: payload.parentName, parentEmail: payload.parentEmail, parentPhone: payload.parentPhone,
      renewOnly: true, studentId: a.studentId, subscriptionPlan: "yearly", termsAccepted: true };
    const renewal = () => checkout(request(renewBody, headers));
    const [b, duplicate] = await Promise.all([renewal(), renewal()].map(async result => (await result).json()));
    expect(b).toMatchObject({ amount: 2999, enrollmentId: a.enrollmentId });
    expect(duplicate.orderId).toBe(b.orderId);
    expect(await dbManager.commerce.getEnrollmentsByStudentId(a.studentId)).toEqual(beforeRenewal);
    expect(await verifiedProgress(headers, a.studentId)).toMatchObject({ isEnrolled: false, progress: null });
    expect((await deliver(b.orderId, 2999)).status).toBe(200);
    const renewed = await getLearnerSubscription(a.studentId);
    expect(renewed?.plan).toBe("yearly");
    expect((await renewal()).status).toBe(409);
    expect((await dbManager.commerce.getEnrollmentsByStudentId(a.studentId)).map(row => row.id))
      .toEqual(beforeRenewal.map(row => row.id));
    expect((await deliver(a.orderId, 349)).status).toBe(200);
    expect(await getLearnerSubscription(a.studentId)).toEqual(renewed);
    expect(await verifiedProgress(headers, a.studentId, "ai-study-helper")).toMatchObject({ isEnrolled: true });
    expect(await dbManager.commerce.getOrderById("ord_paid_202")).toMatchObject({ amountInPaise: 300000, status: "PAID" });
  });
});

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("rolls back every subscription write on failure and serializes paid renewals in MongoDB", async () => {
  if (!uri?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/))
    throw Error("Use disposable local MongoDB.");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_sub_" + randomUUID().replaceAll("-", "").slice(0, 12)));
  dbRouter.registerDriver("subscription-test", driver);
  try {
    await seedDynamicTestData("subscription-test");
    gateway();
    const anchor: EnrollmentEntity = {
      id: "subscription-anchor", studentId: "stu_01", cohortBatchId: "batch_dps_01",
      courseId: "ai-study-helper", schoolUid: "DPS-PUN-01", paymentPlan: "SUBSCRIPTION",
      status: "ENROLLED", enrolledAt: new Date(), currentLevel: 1, installment2Paid: false,
    };
    const other = { ...anchor, id: "other-term", courseId: "another-course" };
    await dbManager.commerce.upsertEnrollment(anchor);
    await dbManager.commerce.upsertEnrollment(other);
    const order = (id: string): OrderEntity => ({
      id, enrollmentId: anchor.id, userId: "usr_parent_01", orderType: "FULL_PAYMENT",
      amountInPaise: 34900, subscriptionPlan: "monthly", subscriptionStudentId: anchor.studentId,
      status: "AWAITING_PAYMENT", expiresAt: new Date(Date.now() + 300_000), createdAt: new Date(), checkoutUrl: "",
    });
    const a = order("fixture-a");
    const b = order("fixture-b");
    const c = order("fixture-c");
    for (const row of [a, b, c]) await dbManager.commerce.upsertOrder(row);
    const confirm = (row: OrderEntity) => confirmCashfreePayment({
      orderId: row.id, paymentId: "gateway-" + row.id, amountInPaise: row.amountInPaise,
    });
    const upsert = dbRouter.upsert.bind(dbRouter);
    const write = dbRouter.update.bind(dbRouter);
    const breakAtExpiry = vi.spyOn(dbRouter, "upsert").mockImplementation(async (...args) => {
      if (args[0] === "learner_subscriptions") throw Error("injected expiry write failure");
      return upsert(...args);
    });
    await expect(confirm(a)).rejects.toThrow("injected expiry write failure");
    breakAtExpiry.mockRestore();
    expect(await dbRouter.get("subscription_applied_orders", a.id, "commerce")).toBeNull();

    const breakAtCourse = vi.spyOn(dbRouter, "update").mockImplementation(async (...args) => {
      if (args[0] === "enrollments" && args[1] === anchor.id) throw Error("injected entitlement failure");
      return write(...args);
    });
    await expect(confirm(a)).rejects.toThrow("injected entitlement failure");
    breakAtCourse.mockRestore();
    expect(await getLearnerSubscription(anchor.studentId)).toBeNull();
    expect(await dbRouter.get("subscription_applied_orders", a.id, "commerce")).toBeNull();
    expect((await dbManager.commerce.getEnrollmentById(other.id))?.subscriptionAccessUntil).toBeUndefined();
    expect(await dbRouter.count("payments", { orderId: a.id }, "commerce")).toBe(0);
    expect((await dbManager.commerce.getOrderById(a.id))?.status).toBe("AWAITING_PAYMENT");

    await confirm(a);
    const first = (await getLearnerSubscription(anchor.studentId))!;
    await Promise.all([confirm(b), confirm(c), confirm(b)]);
    const after = (await getLearnerSubscription(anchor.studentId))!;
    expect(after.expiresAt).toEqual(subscriptionPeriodEnd(subscriptionPeriodEnd(first.expiresAt, "monthly"), "monthly"));
    // Exercise the durable application guard as well as the caller's PAID short circuit.
    await dbRouter.commerceTransaction(() => activateLearnerSubscription(a, anchor, new Date()));
    await confirm(a);
    expect(await getLearnerSubscription(anchor.studentId)).toEqual(after);
    expect(await dbRouter.count("subscription_applied_orders", { studentId: anchor.studentId }, "commerce")).toBe(3);
    for (const term of [anchor, other]) {
      expect((await dbManager.commerce.getEnrollmentById(term.id))?.subscriptionAccessUntil).toEqual(after.expiresAt);
    }
    const partialRefund = await seedRefund(b, 1000);
    expect((await deliverRefund(partialRefund, "SUCCESS")).status).toBe(200);
    expect(await getLearnerSubscription(anchor.studentId)).toEqual(after);

    const fullRefund = await seedRefund(a, a.amountInPaise);
    const failRecalculation = vi.spyOn(dbRouter, "update").mockImplementation(async (...args) => {
      if (args[0] === "learner_subscriptions") throw Error("injected refund access failure");
      return write(...args);
    });
    expect((await deliverRefund(fullRefund, "SUCCESS")).status).toBe(503);
    failRecalculation.mockRestore();
    expect(await getLearnerSubscription(anchor.studentId)).toEqual(after);
    expect(await dbManager.commerce.getRefundById(fullRefund.id)).toMatchObject({ status: "PROCESSING" });
    expect((await deliverRefund(fullRefund, "SUCCESS")).status).toBe(200);
    const surviving = await dbRouter.find<{ id: string; paidAt: Date }>("subscription_applied_orders", { studentId: anchor.studentId, id: { $ne: a.id } }, { sort: { paidAt: "asc", startsAt: "asc" } }, "commerce");
    const expectedExpiry = subscriptionPeriodEnd(subscriptionPeriodEnd(surviving[0]!.paidAt, "monthly"), "monthly");
    expect(await getLearnerSubscription(anchor.studentId)).toMatchObject({ orderId: surviving[1]!.id, expiresAt: expectedExpiry });
    for (const term of [anchor, other]) {
      expect(await dbManager.commerce.getEnrollmentById(term.id)).toMatchObject({ status: "ENROLLED", subscriptionAccessUntil: expectedExpiry });
    }
  } finally {
    await driver.withDatabase(db => db.dropDatabase());
    await driver.disconnect();
    for (const domain of ["schools", "commerce", "default"] as const) dbRouter.setDomainRoute(domain, "memory");
  }
}, 60000);

describe("Thinkova subscription pricing", () => {
  it("uses the documented GST-inclusive amounts in paise", () => {
    expect(subscriptionPlans.monthly).toMatchObject({ amountInPaise: 34_900, interval: "month" });
    expect(subscriptionPlans.yearly).toMatchObject({ amountInPaise: 299_900, interval: "year" });
    expect(subscriptionGstPercent).toBe(18);
  });

  it("derives the advertised yearly comparison from the actual charges", () => {
    expect(monthlyCostOverYear).toBe(418_800);
    expect(yearlySavings).toBe(118_900);
    expect(yearlyDiscountPercent).toBe(28);
    expect(yearlyApproximateMonthlyCost).toBe(25_000);
  });

  it("formats the same GST-inclusive plan labels for catalog and marketing surfaces", () => {
    expect(subscriptionPriceLabels).toEqual({ monthly: "₹349/month", yearly: "₹2,999/year" });
    expect(subscriptionPriceSummary).toBe("₹349/month or ₹2,999/year");
    expect(subscriptionGstLabel).toBe("Includes 18% GST");
  });

  it("recognizes only the two supported subscription plan identifiers", () => {
    expect(isSubscriptionPlan("monthly")).toBe(true);
    expect(isSubscriptionPlan("yearly")).toBe(true);
    for (const value of ["full", "installments", "MONTHLY", null, 349]) {
      expect(isSubscriptionPlan(value)).toBe(false);
    }
  });
});
