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
    const {
      studentName,
      parentName,
      parentEmail,
      parentPhone,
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
    if (!parentEmail || !parentPhone || !studentName || !schoolUid) {
      return registrationResponse(
        { error: "Missing required fields: studentName, parentName, parentEmail, parentPhone, schoolUid" },
        { status: 422 },
      );
    }

    if (body.termsAccepted !== true)
      return registrationResponse(
        { error: "Accept the enrollment and safety terms before paying." },
        { status: 422 },
      );

    if (!cashfreeClient.isConfigured()) {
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
    if (!["FULL", "INSTALLMENTS"].includes(paymentPlan))
      return registrationResponse({ error: "Invalid payment plan" }, { status: 400 });
    if (paymentPlan === "INSTALLMENTS" && catalogCourse.parts === null)
      return registrationResponse({ error: "Only full payment is available." }, { status: 422 });
    const amount =
      paymentPlan === "INSTALLMENTS"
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
    const cleanPhone = (user.phone || parentPhone).replace(/\D/g, "").slice(-10);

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

    const orderType = paymentPlan === "INSTALLMENTS" ? "INSTALLMENT_1" : "FULL_PAYMENT";
    const studentKey = student.id;
    const enrolledStudent = { ...student, schoolUid, schoolName: school.officialName, currentGrade: grade };
    const reserve = () =>
      dbRouter.commerceTransaction(async () => {
        // Serialize retries for the same learner and course even when they target different batches.
        const checkoutKey = createHash("sha256")
          .update(JSON.stringify([studentKey, courseId]))
          .digest("hex");
        await dbRouter.upsert("checkout_locks", { id: checkoutKey, orderId }, "commerce");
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
        if (enrollments.some((row) => row.status === "ENROLLED")) return { kind: "enrolled" as const };
        if (enrollments.length) {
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
        for (const batch of eligibleBatches) {
          const seats = { ...activeSeat(), cohortBatchId: batch.id, status: { $in: ["ENROLLED", "PENDING_PAYMENT"] } };
          if ((await dbRouter.count("enrollments", seats, "commerce")) >= batch.maxCapacity) continue;
          await dbRouter.upsert("seat_reservation_locks", { id: batch.id, orderId }, "commerce");
          await dbManager.commerce.upsertStudent(enrolledStudent);
          const enrollmentId = "enr_" + crypto.randomUUID();
          await dbManager.commerce.upsertEnrollment({
            id: enrollmentId,
            studentId: studentKey,
            cohortBatchId: batch.id,
            courseId,
            schoolUid,
            paymentPlan,
            status: "PENDING_PAYMENT",
            currentLevel: 1,
            enrolledAt: new Date(),
            installment2Paid: false,
            installmentBalanceInPaise:
              paymentPlan === "INSTALLMENTS"
                ? Math.round(enrollmentPricing(catalogCourse.price, catalogCourse.parts).second * 100)
                : undefined,
            termsAcceptedAt: new Date(),
          });
          const order: OrderEntity = {
            id: orderId,
            enrollmentId,
            userId,
            orderType,
            amountInPaise,
            status: "AWAITING_PAYMENT",
            checkoutUrl: "",
            expiresAt: new Date(Date.now() + 2 * 3600 * 1000),
            createdAt: new Date(),
          };
          await dbManager.commerce.upsertOrder(order);
          return { kind: "new" as const, order };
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
    if (bookedOrder.orderType !== orderType || bookedOrder.amountInPaise !== amountInPaise) {
      return registrationResponse(
        {
          error:
            "An earlier checkout is open for this course. Complete it or wait until it expires before changing payment options.",
        },
        { status: 409 },
      );
    }

    const { paymentSessionId, cfOrderId, checkoutUrl, orderStatus, orderCurrency, environment } =
      await cashfreeClient.openCheckout(
        {
          orderId: bookedOrder.id,
          orderAmount: amount,
          orderCurrency: "INR",
          expiresAt: new Date(bookedOrder.expiresAt),
          customer: {
            customerId: userId,
            customerName: parentName,
            customerEmail: user.email,
            customerPhone: cleanPhone || parentPhone,
          },
          orderNote: `ThinkOva Course Admission - ${schoolUid} (${studentName})`,
          returnUrl: body.returnUrl,
        },
        !!bookedOrder.checkoutUrl,
      ).catch(async (error) => {
        const status = await reconcileCashfreeOrder(bookedOrder).catch(() => bookedOrder.status);
        if (status === "PAID") throw new PaymentAlreadyConfirmed(bookedOrder.id);
        throw error;
      });
    await dbRouter.update("orders", bookedOrder.id, { checkoutUrl }, "commerce");

    return registrationResponse({
      status: "success",
      orderId: bookedOrder.id,
      cfOrderId,
      paymentSessionId,
      orderStatus,
      amount,
      currency: orderCurrency,
      environment,
      checkoutUrl,
      enrollmentId,
      studentId: student.id,
      courseId,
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
  const id = new URL(request.url).searchParams.get("orderId");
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
      studentName: student.fullName,
      schoolName: student.schoolName,
      orderId: id,
      enrollmentId: enrollment.id,
      orderType: order.orderType,
      dbStatus,
      isPaid: dbStatus === "PAID",
      amount: order.amountInPaise / 100,
      currency: "INR",
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
