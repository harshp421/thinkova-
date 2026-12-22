import { getLearnerSubscription, lockLearnerSubscription } from "@backend/payments/subscriptions";
import { isSubscriptionPlan, subscriptionPlans, type SubscriptionPlan } from "@shared/lib/subscription-pricing";
import { checkoutParentSchema, normalisePhone } from "@shared/lib/validations";
import {activeSeat} from "@backend/lib/enrolment-access";
import { createHash } from "node:crypto";
import { reconcileCashfreeOrder } from "@backend/payments/confirmation";
import { registrationResponse } from "@backend/lib/registration-response";
import { generatedSchool } from "@backend/lib/school-identity";
import { flagUnknownSchool } from "@backend/lib/school-registry";
import type { CohortBatchEntity, EnrollmentEntity, OrderEntity } from "@backend/database/types";
import { enrollmentPricing } from "@shared/lib/enrollment-pricing";
import { dbRouter } from "@backend/database/router/db-router";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextResponse } from "next/server";
import { cashfreeClient, CashfreeOrderNotFound } from "@backend/payments/cashfree";
import { dbManager } from "@backend/database/client";
import { ruleDefaults, type RuleValues } from "@shared/lib/admin-settings";

export const runtime = "nodejs";

interface CreateCashfreeOrderBody {
  orderId?: string;
  studentId?: string;
  studentName: string;
  parentName: string;
  parentEmail: string;
  parentPhone: string;
  schoolUid: string;
  grade: number;
  subscriptionPlan?: SubscriptionPlan;
  joinOnly?: boolean;
  renewOnly?: boolean;
  paymentPlan?: "FULL" | "INSTALLMENTS";
  orderType?: "FULL_PAYMENT" | "INSTALLMENT_1" | "INSTALLMENT_2";
  amountInRupees?: number;
  courseId?: string;
  courseTitle?: string;
  trackId?: string;
  autoConfirm?: boolean;
  returnUrl?: string;
  termsAccepted?: boolean;
}

/**
 * POST /api/cashfree/order
 * Initiates an order with Cashfree and links student, course, and enrollment in MongoDB Atlas.
 */
export async function POST(request: Request) {
  try {
    const session = await getSessionFromRequest(request);
    if (!session) return registrationResponse({ error: "Authentication required" }, { status: 401 });
    if (session.role !== "PARENT")
      return registrationResponse({ error: "Parent account required." }, { status: 403 });
    let body: CreateCashfreeOrderBody;
    try {
      body = await request.json();
    } catch {
      return registrationResponse({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body))
      return registrationResponse({ error: "Invalid order payload." }, { status: 400 });
    const parent = checkoutParentSchema.safeParse(body);
    if (!parent.success) {
      return registrationResponse({ error: "Check the required parent details.", issues: parent.error.flatten().fieldErrors }, { status: 422 });
    }
    if (body.renewOnly === true) return await renewSubscription(session.userId, body, parent.data);
    const {
      studentName,
      schoolUid: suppliedCode,
      grade,
      paymentPlan = "FULL",

      courseId,
    } = body;

    const schoolUid = typeof suppliedCode === "string" ? suppliedCode.trim().toUpperCase() : "";
    if (!/^[A-Z0-9_-]{1,64}$/.test(schoolUid)) {
      return registrationResponse(
        { error: "Enter the school code provided by your school." },
        { status: 422 },
      );
    }
    if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
      return registrationResponse(
        { error: "Select a grade from 1 to 12.", code: "INVALID_GRADE" },
        { status: 422 },
      );
    }
    if (typeof studentName !== "string" || !studentName.trim()) {
      return registrationResponse(
        { error: "Select a learner before continuing." },
        { status: 422 },
      );
    }

    if (body.termsAccepted !== true)
      return registrationResponse(
        { error: "Accept the enrollment and safety terms before paying." },
        { status: 422 },
      );

    if (!cashfreeClient.isConfigured() && body.subscriptionPlan === undefined) {
      return registrationResponse(
        {
          status: "error",
          message:
            "Cashfree payment gateway is not configured on the server. Please contact ThinkOva support.",
        },
        { status: 503 },
      );
    }

    // [SEC-04] Authoritative Server-Side Pricing Validation:
    // Determine the authoritative fee from the course database & plan. Prevent client-controlled price tampering.
    if (typeof courseId !== "string" || !courseId.trim()) {
      return registrationResponse({ error: "Select a course." }, { status: 422 });
    }
    const catalogCourse = await dbManager.schools.getCourseById(courseId);
    if (!catalogCourse || catalogCourse.status !== "ACTIVE")
      return registrationResponse({ error: "Course unavailable" }, { status: 404 });
    if (
      grade < catalogCourse.minGrade ||
      grade > catalogCourse.maxGrade ||
      (catalogCourse.targetGrades?.length && !catalogCourse.targetGrades.includes(grade))
    ) {
      return registrationResponse(
        { error: "This course is unavailable for the selected grade.", code: "GRADE_INELIGIBLE" },
        { status: 422 },
      );
    }
    const subscriptionPlan = body.subscriptionPlan;
    if (subscriptionPlan !== undefined && !isSubscriptionPlan(subscriptionPlan))
      return registrationResponse({ error: "Invalid subscription plan." }, { status: 422 });
    if (!subscriptionPlan && !["FULL", "INSTALLMENTS"].includes(paymentPlan))
      return registrationResponse({ error: "Invalid payment plan" }, { status: 400 });
    if (!subscriptionPlan && paymentPlan === "INSTALLMENTS" && catalogCourse.parts === null)
      return registrationResponse({ error: "Only full payment is available." }, { status: 422 });
    const amount =
      subscriptionPlan ? subscriptionPlans[subscriptionPlan].amountInPaise / 100 : paymentPlan === "INSTALLMENTS"
        ? enrollmentPricing(catalogCourse.price, catalogCourse.parts).first
        : catalogCourse.price;
    if (!amount || amount <= 0 || (body.amountInRupees !== undefined && body.amountInRupees !== amount)) {
      return registrationResponse(
        {
          error: "Price tampering detected: checkout amount differs from the course fee.",
          code: "PRICE_TAMPERING_DETECTED",
        },
        { status: 400 },
      );
    }
    const amountInPaise = Math.round(amount * 100);

    const orderId = `ord_${crypto.randomUUID()}`;
    const userId = session.userId;
    const user = await dbManager.commerce.getUserById(userId);
    if (!user) return registrationResponse({ error: "Account unavailable" }, { status: 401 });
    if (subscriptionPlan && parent.data.parentEmail.toLowerCase() !== user.email.toLowerCase())
      return registrationResponse({ error: "Use the email on the signed-in parent account." }, { status: 422 });
    const cleanPhone = subscriptionPlan ? parent.data.parentPhone : normalisePhone(user.phone || parent.data.parentPhone);

    // Resolve the verified school and its real assigned batch before changing any student or payment data.
    const school = await dbManager.schools.findByUid(schoolUid);
    if (!school) {
      try {
        await flagUnknownSchool(schoolUid);
      } catch {
        return registrationResponse(
          { error: "School verification unavailable. Please retry." },
          { status: 503 },
        );
      }
      return registrationResponse(
        { error: "School code awaiting verification. Check the code with your school." },
        { status: 422 },
      );
    }
    if (school.status !== "ACTIVE" || generatedSchool(school)) {
      return registrationResponse(
        { error: "School verification required before checkout." },
        { status: 409 },
      );
    }
    const directory = dbRouter.getDriverForDomain("schools");
    const batches = await directory.find<CohortBatchEntity>(
      "batches",
      {
        schoolId: school.id,
        gradeLevels: grade,
        parentVisible: { $ne: false },
        $or: [{scheduleManaged:{$ne:true}},{endsAt:{$gt:new Date()}}],
        status: { $in: ["UPCOMING", "RUNNING"] },
      },
      { sort: { startDate: "asc", id: "asc" } },
    );
    const assignments = batches.length
      ? await directory.find<{ batchId: string }>("batch_course_assignments", {
          batchId: { $in: batches.map((row) => row.id) },
          courseId,
          status: "ACTIVE",
        })
      : [];
    const eligible = new Set(assignments.map((row) => row.batchId));
    const eligibleBatches = batches.filter((row) => eligible.has(row.id));
    if (!eligibleBatches.length)
      return registrationResponse(
        { error: "No matching batch for this school, course and grade." },
        { status: 409 },
      );

    // 2. Ensure Student entity exists in thinkova_commerce.students (re-use if provided or found by name)
    let studentId = body.studentId;
    let student = studentId ? await dbManager.commerce.getStudentById(studentId) : null;
    if (studentId && student?.parentUserId !== userId)
      return registrationResponse({ error: "Student unavailable" }, { status: 404 });
    if (!student) {
      const parentStudents = await dbManager.commerce.getStudentsByParentId(userId);
      student =
        parentStudents.find((s) => s.fullName.toLowerCase().trim() === studentName.toLowerCase().trim()) ||
        null;
      if (student) {
        studentId = student.id;
      }
    }

    if (!student) {
      studentId =
        "stu_" +
        createHash("sha256")
          .update(JSON.stringify([userId, studentName.trim().toLowerCase()]))
          .digest("hex")
          .slice(0, 32);
      student = {
        id: studentId,
        parentUserId: userId,
        fullName: studentName.trim(),
        schoolName: school.officialName,
        schoolUid,
        currentGrade: grade,
        preferredTrack: body.trackId || "robotics",
        createdAt: new Date(),
      };
    }

    const orderType = !subscriptionPlan && paymentPlan === "INSTALLMENTS" ? "INSTALLMENT_1" : "FULL_PAYMENT";
    const studentKey = student.id;
    const enrolledStudent = { ...student, schoolUid, schoolName: school.officialName, currentGrade: grade };
    const reserve = () =>
      dbRouter.commerceTransaction(async () => {
        // Serialize retries for the same learner and course even when they target different batches.
        const checkoutKey = createHash("sha256")
          .update(JSON.stringify(subscriptionPlan ? ["subscription", studentKey] : [studentKey, courseId]))
          .digest("hex");
        if (subscriptionPlan) await lockLearnerSubscription(studentKey);
        else await dbRouter.upsert("checkout_locks", { id: checkoutKey, orderId }, "commerce");
        const enrollments = await dbRouter.find<EnrollmentEntity>(
          "enrollments",
          {
            studentId: studentKey,
            courseId,
            status: { $in: ["ENROLLED", "PENDING_PAYMENT"] },
          },
          undefined,
          "commerce",
        );
        const enrolled = enrollments.find((row) => row.status === "ENROLLED");
        const subscription = subscriptionPlan && await getLearnerSubscription(studentKey);
        const hasSubscription = !!subscription && +new Date(subscription.expiresAt) > Date.now();
        if (body.joinOnly && !hasSubscription) return { kind: "expired" as const };
        if (enrolled && (!subscriptionPlan || hasSubscription || enrolled.paymentPlan !== "SUBSCRIPTION"))
          return { kind: "enrolled" as const };
        if (subscriptionPlan) {
          const [previous] = await dbRouter.find<OrderEntity>("orders", {
            userId, subscriptionStudentId: studentKey, status: "AWAITING_PAYMENT",
          }, { sort: { createdAt: "asc" }, limit: 1 }, "commerce");
          if (previous) {
            const term = enrollments.find(row => row.id === previous.enrollmentId);
            return { kind: "existing" as const, order: previous, matchesBatch: !!term &&
              term.schoolUid === schoolUid && eligible.has(term.cohortBatchId) };
          }
        }
        if (!enrolled && enrollments.length) {
          const [existing] = await dbRouter.find<OrderEntity>(
            "orders",
            {
              userId,
              enrollmentId: { $in: enrollments.map((row) => row.id) },
              status: "AWAITING_PAYMENT",
            },
            { sort: { createdAt: "asc" }, limit: 1 },
            "commerce",
          );
          const enrollment = existing && enrollments.find(row => row.id === existing.enrollmentId);
          return existing ? { kind: "existing" as const, order: existing, matchesBatch: !!enrollment &&
            enrollment.schoolUid === schoolUid && eligible.has(enrollment.cohortBatchId) } : { kind: "pending" as const };
        }
        let installmentDueDays: number | undefined;
        if (orderType === "INSTALLMENT_1") {
          const policy = await dbRouter.get<{ values: RuleValues }>("admin_platform_rules", "commerce", "commerce");
          if (policy?.values.splitPayment === false) return { kind: "full-payment-required" as const };
          installmentDueDays = Number.parseInt(String(policy?.values.secondDue ?? ruleDefaults("commerce").secondDue), 10);
        }
        if (!hasSubscription && !cashfreeClient.isConfigured()) return { kind: "unavailable" as const };
        const makeOrder = async (enrollmentId: string) => {
          const order: OrderEntity = {
            id: orderId, enrollmentId, userId, orderType, amountInPaise,
            ...(subscriptionPlan ? { subscriptionPlan, subscriptionStudentId: studentKey } : {}),
            status: "AWAITING_PAYMENT",
            checkoutUrl: "",
            expiresAt: new Date(Date.now() + 2 * 3600 * 1000),
            createdAt: new Date(),
          };
          await dbManager.commerce.upsertOrder(order);
          return { kind: "new" as const, order };
        };
        if (enrolled && enrolled.schoolUid === schoolUid && eligible.has(enrolled.cohortBatchId))
          return makeOrder(enrolled.id);
        if (enrolled) return { kind: "ineligible" as const };
        for (const batch of eligibleBatches) {
          const seats = { ...activeSeat(), cohortBatchId: batch.id, status: { $in: ["ENROLLED", "PENDING_PAYMENT"] } };
          if ((await dbRouter.count("enrollments", seats, "commerce")) >= batch.maxCapacity) continue;
          await dbRouter.upsert("seat_reservation_locks", { id: batch.id, orderId }, "commerce");
          await dbManager.commerce.upsertStudent(enrolledStudent);
          const enrollmentId = "enr_" + crypto.randomUUID();
          const enrolledAt = new Date();
          const enrollment: EnrollmentEntity = {
            id: enrollmentId,
            studentId: studentKey,
            cohortBatchId: batch.id,
            courseId,
            schoolUid,
            paymentPlan: subscriptionPlan ? "SUBSCRIPTION" : paymentPlan,
            ...(hasSubscription ? { subscriptionAccessUntil: new Date(subscription.expiresAt) } : {}),
            status: "PENDING_PAYMENT",
            currentLevel: 1,
            enrolledAt,
            ...(installmentDueDays ? { installment2DueAt: new Date(+enrolledAt + installmentDueDays * 86400_000) } : {}),
            installment2Paid: false,
            installmentBalanceInPaise:
              !subscriptionPlan && paymentPlan === "INSTALLMENTS"
                ? Math.round(enrollmentPricing(catalogCourse.price, catalogCourse.parts).second * 100)
                : undefined,
            termsAcceptedAt: new Date(),
          };
          await dbManager.commerce.upsertEnrollment(enrollment);
          if (hasSubscription) {
            await dbManager.commerce.initializeEnrollment(enrollment, userId);
            return { kind: "covered" as const, enrollmentId };
          }
          return makeOrder(enrollmentId);
        }
        return { kind: "full" as const };
      });

    let reservation = await reserve();
    if (reservation.kind === "existing" && new Date(reservation.order.expiresAt).getTime() <= Date.now()) {
      if (await releaseExpiredReservations([reservation.order])) reservation = await reserve();
    } else if (reservation.kind === "full") {
      const pending = await dbRouter.find<EnrollmentEntity>(
        "enrollments",
        {
          cohortBatchId: { $in: eligibleBatches.map((batch) => batch.id) },
          status: "PENDING_PAYMENT",
        },
        undefined,
        "commerce",
      );
      if (pending.length) {
        const expired = await dbRouter.find<OrderEntity>(
          "orders",
          {
            enrollmentId: { $in: pending.map((row) => row.id) },
            status: "AWAITING_PAYMENT",
            expiresAt: { $lte: new Date() },
          },
          { sort: { expiresAt: "asc" }, limit: 4 },
          "commerce",
        );
        if (await releaseExpiredReservations(expired)) reservation = await reserve();
      }
    }
    if (reservation.kind === "full-payment-required")
      return registrationResponse({ error: "Only full payment is available for new enrolments." }, { status: 422 });
    if (reservation.kind === "covered")
      return registrationResponse({ covered: true, enrollmentId: reservation.enrollmentId, studentId: studentKey, courseId });
    if (reservation.kind === "expired")
      return registrationResponse({ error: "The subscription has expired. Refresh checkout to choose a renewal." }, { status: 409 });
    if (reservation.kind === "unavailable")
      return registrationResponse({ error: "Cashfree payment gateway is unavailable." }, { status: 503 });
    if (reservation.kind === "ineligible")
      return registrationResponse({ error: "Choose an eligible batch before renewing this plan." }, { status: 409 });
    if (reservation.kind === "enrolled")
      return registrationResponse(
        { error: "This learner is already enrolled in the course." },
        { status: 409 },
      );
    if (reservation.kind === "full")
      return registrationResponse({ error: "All matching batches are full." }, { status: 409 });
    if (reservation.kind === "pending")
      return registrationResponse(
        { error: "An earlier checkout is awaiting confirmation." },
        { status: 409 },
      );
    const bookedOrder = reservation.order;
    const enrollmentId = bookedOrder.enrollmentId;
    if (reservation.kind === "existing" && !reservation.matchesBatch) {
      return registrationResponse({error:"An earlier checkout is open for this learner at a different school or grade."}, {status:409});
    }
    if (bookedOrder.orderType !== orderType || bookedOrder.subscriptionPlan !== subscriptionPlan || bookedOrder.amountInPaise !== amountInPaise) {
      return registrationResponse(
        {
          error:
            "An earlier checkout is open for this course. Complete it or wait until it expires before changing payment options.",
        },
        { status: 409 },
      );
    }

    return await openReservedOrder(bookedOrder, {
      customerId: userId, customerName: parent.data.parentName, customerEmail: user.email, customerPhone: cleanPhone,
    }, {
      studentId: student.id, courseId, returnUrl: subscriptionPlan ? undefined : body.returnUrl,
      note: subscriptionPlan ? `ThinkOva ${subscriptionPlans[subscriptionPlan].label} learner subscription` : `ThinkOva Course Admission - ${schoolUid} (${studentName})`,
    });
  } catch (err: unknown) {
    if (err instanceof PaymentAlreadyConfirmed) {
      return registrationResponse({ error: "Payment already confirmed.", confirmedOrderId: err.orderId }, { status: 409 });
    }
    const message = "Unable to start checkout. Please retry.";
    console.error("[Cashfree Order Creation Error]:", err);
    return registrationResponse({ status: "error", message }, { status: 500 });
  }
}

async function openReservedOrder(
  order: OrderEntity,
  customer: { customerId: string; customerName: string; customerEmail: string; customerPhone: string },
  context: { studentId: string; courseId?: string; returnUrl?: string; note: string; renewal?: boolean },
) {
  const amount = order.amountInPaise / 100;
  const returnUrl = order.subscriptionPlan
    ? "/confirmation?" + new URLSearchParams({ order_id: order.id, ...(context.renewal ? { renew: "1" } : {}) })
    : context.returnUrl;
  const gateway = await cashfreeClient.openCheckout({
    orderId: order.id, orderAmount: amount, orderCurrency: "INR",
    expiresAt: new Date(order.expiresAt), customer, orderNote: context.note, returnUrl,
  }, !!order.checkoutUrl).catch(async (error) => {
    const status = await reconcileCashfreeOrder(order).catch(() => order.status);
    if (status === "PAID") throw new PaymentAlreadyConfirmed(order.id);
    throw error;
  });
  await dbRouter.update("orders", order.id, { checkoutUrl: gateway.checkoutUrl }, "commerce");
  return registrationResponse({
    orderId: order.id, cfOrderId: gateway.cfOrderId, paymentSessionId: gateway.paymentSessionId,
    orderStatus: gateway.orderStatus, amount, currency: gateway.orderCurrency, environment: gateway.environment,
    checkoutUrl: gateway.checkoutUrl, enrollmentId: order.enrollmentId,
    studentId: context.studentId, courseId: context.courseId,
  });
}

async function renewSubscription(userId: string, body: CreateCashfreeOrderBody, parent: {
  parentName: string; parentEmail: string; parentPhone: string;
}) {
  const { studentId, subscriptionPlan } = body;
  if (typeof studentId !== "string" || !studentId || !isSubscriptionPlan(subscriptionPlan) || body.termsAccepted !== true)
    return registrationResponse({ error: "Select a learner and plan, and accept the terms." }, { status: 422 });
  const plan = subscriptionPlans[subscriptionPlan];
  if (body.amountInRupees !== undefined && body.amountInRupees !== plan.amountInPaise / 100)
    return registrationResponse({ error: "Price changed. Refresh checkout.", code: "PRICE_TAMPERING_DETECTED" }, { status: 400 });
  const [student, user] = await Promise.all([
    dbManager.commerce.getStudentById(studentId), dbManager.commerce.getUserById(userId),
  ]);
  if (!user || student?.parentUserId !== userId)
    return registrationResponse({ error: "Learner unavailable." }, { status: 404 });
  if (parent.parentEmail.toLowerCase() !== user.email.toLowerCase())
    return registrationResponse({ error: "Use the email on the signed-in parent account." }, { status: 422 });
  if (!cashfreeClient.isConfigured()) return registrationResponse({ error: "Cashfree payment gateway is unavailable." }, { status: 503 });

  const reserve = () => dbRouter.commerceTransaction(async () => {
    await lockLearnerSubscription(studentId);
    const subscription = await getLearnerSubscription(studentId);
    if (!subscription) return { error: "No previous subscription to renew." } as const;
    if (+new Date(subscription.expiresAt) > Date.now())
      return { error: "This subscription is still active." } as const;
    const paidOrder = await dbManager.commerce.getOrderById(subscription.orderId);
    if (paidOrder?.status !== "PAID" || paidOrder.userId !== userId || paidOrder.subscriptionStudentId !== studentId)
      return { error: "Previous subscription payment unavailable." } as const;
    const [pending] = await dbRouter.find<OrderEntity>("orders", {
      userId, subscriptionStudentId: studentId, status: "AWAITING_PAYMENT",
    }, { sort: { createdAt: "asc" }, limit: 1 }, "commerce");
    if (pending) {
      const term = await dbManager.commerce.getEnrollmentById(pending.enrollmentId);
      return { order: pending, courseId: term?.courseId } as const;
    }
    const terms = await dbManager.commerce.getEnrollmentsByStudentId(studentId);
    const term = terms.find(row => row.id === paidOrder.enrollmentId && row.status === "ENROLLED" && row.paymentPlan === "SUBSCRIPTION") ??
      terms.find(row => row.status === "ENROLLED" && row.paymentPlan === "SUBSCRIPTION");
    if (!term) return { error: "No existing subscription enrolment is available to renew." } as const;
    const order: OrderEntity = {
      id: `ord_${crypto.randomUUID()}`, enrollmentId: term.id, userId, orderType: "FULL_PAYMENT",
      subscriptionPlan, subscriptionStudentId: studentId, amountInPaise: plan.amountInPaise,
      status: "AWAITING_PAYMENT", checkoutUrl: "", createdAt: new Date(),
      expiresAt: new Date(Date.now() + 2 * 3600 * 1000),
    };
    await dbManager.commerce.upsertOrder(order);
    return { order, courseId: term.courseId } as const;
  });
  let renewal = await reserve();
  if (renewal.order && +new Date(renewal.order.expiresAt) <= Date.now() &&
      await releaseExpiredReservations([renewal.order])) renewal = await reserve();
  if (!renewal.order) return registrationResponse({ error: renewal.error }, { status: 409 });
  if (renewal.order.subscriptionPlan !== subscriptionPlan || renewal.order.amountInPaise !== plan.amountInPaise)
    return registrationResponse({ error: "An earlier subscription checkout is still open." }, { status: 409 });
  return openReservedOrder(renewal.order, {
    customerId: userId, customerName: parent.parentName, customerEmail: user.email, customerPhone: parent.parentPhone,
  }, { studentId, courseId: renewal.courseId, renewal: true, note: `ThinkOva ${plan.label} learner subscription renewal` });
}

class PaymentAlreadyConfirmed extends Error {
  constructor(public readonly orderId: string) { super("Payment already confirmed."); }
}

async function releaseExpiredReservations(orders: OrderEntity[]) {
  // Only release a seat when the gateway confirms the order is closed and all attempts are terminal.
  const releasable = await Promise.all(
    orders.map(async (order) => {
      try {
        const gateway = await cashfreeClient.getOrder(order.id).catch((error: unknown) => {
          if (error instanceof CashfreeOrderNotFound) return null;
          throw error;
        });
        if (!gateway) return order.checkoutUrl ? null : order;
        if (gateway.orderId !== order.id || !["EXPIRED", "TERMINATED"].includes(gateway.orderStatus))
          return null;
        const attempts = await cashfreeClient.getPayments(order.id);
        return attempts.every((attempt) =>
          ["FAILED", "USER_DROPPED", "CANCELLED", "VOID", "NOT_ATTEMPTED"].includes(attempt.payment_status),
        )
          ? order
          : null;
      } catch {
        return null;
      }
    }),
  );
  const expired = releasable.filter((order) => order !== null);
  if (!expired.length) return false;
  return dbRouter.commerceTransaction(async () => {
    let released = false;
    for (const order of expired) {
      const current = await dbManager.commerce.getOrderById(order.id);
      if (current?.status !== "AWAITING_PAYMENT") continue;
      await dbManager.commerce.updateOrderStatus(order.id, "EXPIRED");
      const enrollment = await dbManager.commerce.getEnrollmentById(order.enrollmentId);
      if (enrollment?.status === "PENDING_PAYMENT")
        await dbManager.commerce.updateEnrollmentStatus(order.enrollmentId, "DROPPED");
      released = true;
    }
    return released;
  });
}

/**
 * GET /api/cashfree/order?orderId=...
 * Checks order status from Cashfree and triggers DB confirmation, inner-join relations & curriculum initialization.
 */
export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (session.role !== "PARENT") return NextResponse.json({ error: "Parent account required." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const studentId = params.get("studentId");
  const id = params.get("orderId");
  if (!id && studentId) {
    const learner = await dbManager.commerce.getStudentById(studentId);
    if (learner?.parentUserId !== session.userId)
      return registrationResponse({ error: "Learner unavailable" }, { status: 404 });
    const subscription = await getLearnerSubscription(studentId);
    return registrationResponse({ expiresAt: subscription?.expiresAt ?? null, plan: subscription?.plan ?? null });
  }
  const order = id && (await dbManager.commerce.getOrderById(id));
  if (!order || order.userId !== session.userId)
    return NextResponse.json({ error: "Order unavailable" }, { status: 404 });
  const enrollment = await dbManager.commerce.getEnrollmentById(order.enrollmentId);
  const student = enrollment && (await dbManager.commerce.getStudentById(enrollment.studentId));
  if (!enrollment || student?.parentUserId !== session.userId)
    return NextResponse.json({ error: "Order unavailable" }, { status: 404 });
  let dbStatus = order.status === "PAID" ? order.status :
    await reconcileCashfreeOrder(order).catch(() => order.status);
  if (order.orderType !== "INSTALLMENT_2" && dbStatus === "AWAITING_PAYMENT" &&
      new Date(order.expiresAt).getTime() <= Date.now()) {
    if (await releaseExpiredReservations([order]).catch(() => false)) dbStatus = "EXPIRED";
  }
  const [course, batch] = dbStatus === "PAID" ? await Promise.all([
    enrollment.courseId ? dbManager.schools.getCourseById(enrollment.courseId).catch(() => null) : Promise.resolve(null),
    dbManager.schools.getBatch(enrollment.cohortBatchId).catch(() => null),
  ]) : [null, null];
  return NextResponse.json(
    {
      courseId: enrollment.courseId,
      courseTitle: course?.title,
      batchCode: batch?.batchCode,
      batchStartDate: batch?.startDate,
      studentId: student.id,
      studentName: student.fullName,
      schoolName: student.schoolName,
      orderId: id,
      enrollmentId: enrollment.id,
      orderType: order.orderType,
      subscriptionPlan: order.subscriptionPlan,
      dbStatus,
      isPaid: dbStatus === "PAID",
      amount: order.amountInPaise / 100,
      currency: "INR",
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
