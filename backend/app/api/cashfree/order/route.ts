import { registrationResponse } from "@backend/lib/registration-response";
import { generatedSchool } from "@backend/lib/school-identity";
import { flagUnknownSchool } from "@backend/lib/school-registry";
import type { CohortBatchEntity } from "@backend/database/types";
import { enrollmentPricing } from "@shared/lib/enrollment-pricing";
import { dbRouter } from "@backend/database/router/db-router";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextResponse } from "next/server";
import { cashfreeClient } from "@backend/payments/cashfree";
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
    if (session.role !== "PARENT") return registrationResponse({ error: "Parent account required." }, { status: 403 });
    let body: CreateCashfreeOrderBody;
    try {
      body = await request.json();
    } catch {
      return registrationResponse({ error: "Invalid JSON body" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) return registrationResponse({ error: "Invalid order payload." }, { status: 400 });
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
      return registrationResponse({ error: "Enter the school code provided by your school." }, { status: 422 });
    }
    if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
      return registrationResponse({ error: "Select a grade from 1 to 12.", code: "INVALID_GRADE" }, { status: 422 });
    }
    if (!parentEmail || !parentPhone || !studentName || !schoolUid) {
      return registrationResponse(
        { error: "Missing required fields: studentName, parentName, parentEmail, parentPhone, schoolUid" },
        { status: 422 }
      );
    }

    if (body.termsAccepted !== true) return registrationResponse({ error: "Accept the enrollment and safety terms before paying." }, { status: 422 });

    if (!cashfreeClient.isConfigured()) {
      return registrationResponse(
        {
          status: "error",
          message: "Cashfree payment gateway is not configured on the server. Please contact ThinkOva support.",
        },
        { status: 503 }
      );
    }

    // [SEC-04] Authoritative Server-Side Pricing Validation:
    // Determine the authoritative fee from the course database & plan. Prevent client-controlled price tampering.
    if (typeof courseId !== "string" || !courseId.trim()) {
      return registrationResponse({ error: "Select a course." }, { status: 422 });
    }
    const catalogCourse = await dbManager.schools.getCourseById(courseId);
    if (!catalogCourse || catalogCourse.status !== "ACTIVE") return registrationResponse({ error: "Course unavailable" }, { status: 404 });
    if (grade < catalogCourse.minGrade || grade > catalogCourse.maxGrade ||
        (catalogCourse.targetGrades?.length && !catalogCourse.targetGrades.includes(grade))) {
      return registrationResponse({ error: "This course is unavailable for the selected grade.", code: "GRADE_INELIGIBLE" }, { status: 422 });
    }
    if (!["FULL", "INSTALLMENTS"].includes(paymentPlan)) return registrationResponse({ error: "Invalid payment plan" }, { status: 400 });
    const amount = paymentPlan === "INSTALLMENTS" ? enrollmentPricing(catalogCourse.price).first : catalogCourse.price;
    if (!amount || amount <= 0 || (body.amountInRupees !== undefined && body.amountInRupees !== amount)) {
      return registrationResponse({ error: "Price tampering detected: checkout amount differs from the course fee.", code: "PRICE_TAMPERING_DETECTED" }, { status: 400 });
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
      try { await flagUnknownSchool(schoolUid); }
      catch { return registrationResponse({ error: "School verification unavailable. Please retry." }, { status: 503 }); }
      return registrationResponse({ error: "School code awaiting verification. Check the code with your school." }, { status: 422 });
    }
    if (school.status !== "ACTIVE" || generatedSchool(school)) {
      return registrationResponse({ error: "School verification required before checkout." }, { status: 409 });
    }
    const directory = dbRouter.getDriverForDomain("schools");
    const batches = await directory.find<CohortBatchEntity>("batches", {
      schoolId: school.id, gradeLevels: grade, status: { $in: ["UPCOMING", "RUNNING"] },
    }, { sort: { startDate: "asc", id: "asc" } });
    const assignments = batches.length ? await directory.find<{ batchId: string }>("batch_course_assignments", {
      batchId: { $in: batches.map(row => row.id) }, courseId, status: "ACTIVE",
    }) : [];
    const eligible = new Set(assignments.map(row => row.batchId));
    const existingBatch = batches.find(row => eligible.has(row.id));
    if (!existingBatch) return registrationResponse({ error: "No matching batch for this school, course and grade." }, { status: 409 });
    const batchId = existingBatch.id;

    // 2. Ensure Student entity exists in thinkova_commerce.students (re-use if provided or found by name)
    let studentId = body.studentId;
    let student = studentId ? await dbManager.commerce.getStudentById(studentId) : null;
    if (studentId && student?.parentUserId !== userId) return registrationResponse({ error: "Student unavailable" }, { status: 404 });
    if (!student) {
      const parentStudents = await dbManager.commerce.getStudentsByParentId(userId);
      student =
        parentStudents.find((s) => s.fullName.toLowerCase().trim() === studentName.toLowerCase().trim()) || null;
      if (student) {
        studentId = student.id;
      }
    }

    if (!student) {
      studentId = `stu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
      await dbManager.commerce.upsertStudent(student);
    } else {
      student.schoolUid = schoolUid.toUpperCase().trim();
      student.schoolName = school.officialName;
      student.currentGrade = grade;
      await dbManager.commerce.upsertStudent(student);
    }

    // Reserve capacity before creating a payable order.
    const enrollmentId = `enr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const enrollment = {
      id: enrollmentId,
      studentId: student.id,
      cohortBatchId: batchId,
      courseId,
      schoolUid: schoolUid.toUpperCase().trim(),
      paymentPlan,
      status: "PENDING_PAYMENT" as const,
      currentLevel: 1,
      enrolledAt: new Date(),
      installment2Paid: false,
      installmentBalanceInPaise: paymentPlan === "INSTALLMENTS" ? Math.round(enrollmentPricing(catalogCourse.price).second * 100) : undefined,
      termsAcceptedAt: body.termsAccepted === true ? new Date() : undefined,
    };
    const existingReservations = await dbManager.commerce.getEnrollmentsByBatchId(batchId);
    const available = existingBatch.maxCapacity;
    if (existingReservations.filter(item => item.status === "ENROLLED" || item.status === "PENDING_PAYMENT").length >= available) {
      for (const pending of existingReservations.filter(item => item.status === "PENDING_PAYMENT")) {
        const orders = await dbRouter.find<{ id: string; expiresAt: Date }>("orders", {
          enrollmentId: pending.id, status: "AWAITING_PAYMENT",
        }, { limit: 1 }, "commerce");
        const expired = orders[0];
        if (!expired || new Date(expired.expiresAt).getTime() > Date.now()) continue;
        const gateway = await cashfreeClient.getOrder(expired.id).catch(() => null);
        if (!gateway || !["EXPIRED", "TERMINATED"].includes(gateway.orderStatus)) continue;
        await dbRouter.commerceTransaction(async () => {
          const current = await dbManager.commerce.getOrderById(expired.id);
          if (current?.status !== "AWAITING_PAYMENT") return;
          await dbManager.commerce.updateOrderStatus(expired.id, "FAILED");
          await dbManager.commerce.updateEnrollmentStatus(pending.id, "DROPPED");
        });
      }
    }

    const reserved = await dbRouter.commerceTransaction(async () => {
      await dbRouter.upsert("seat_reservation_locks", { id: batchId, orderId }, "commerce");
      const reservations = await dbManager.commerce.getEnrollmentsByBatchId(batchId);
      const reservedSeats = reservations.filter(item => item.status === "ENROLLED" || item.status === "PENDING_PAYMENT");
      if (reservedSeats.length >= available) return false;
      await dbManager.commerce.upsertEnrollment(enrollment);
      await dbManager.commerce.upsertOrder({
        id: orderId,
        enrollmentId,
        userId,
        orderType: paymentPlan === "INSTALLMENTS" ? "INSTALLMENT_1" : "FULL_PAYMENT",
        amountInPaise,
        status: "AWAITING_PAYMENT",
        checkoutUrl: "",
        expiresAt: new Date(Date.now() + 2 * 3600 * 1000),
        createdAt: new Date(),
      });
      return true;
    });
    if (!reserved) return registrationResponse({ error: "This batch is full." }, { status: 409 });

    const cfOrder = await cashfreeClient.createOrder({
      orderId,
      orderAmount: amount,
      orderCurrency: "INR",
      customer: {
        customerId: userId,
        customerName: parentName,
        customerEmail: user.email,
        customerPhone: cleanPhone || parentPhone,
      },
      orderNote: `ThinkOva Course Admission - ${schoolUid.toUpperCase()} (${studentName})`,
      returnUrl: body.returnUrl,
    }).catch(async error => {
      await dbRouter.commerceTransaction(async () => {
        const order = await dbManager.commerce.getOrderById(orderId);
        if (order?.status === "AWAITING_PAYMENT") {
          await dbManager.commerce.updateOrderStatus(orderId, "FAILED");
          await dbManager.commerce.updateEnrollmentStatus(enrollmentId, "DROPPED");
        }
      });
      throw error;
    });

    const checkoutUrl = cfOrder.checkoutUrl || "";

    await dbRouter.update("orders", orderId, { checkoutUrl }, "commerce");

    return registrationResponse({
      status: "success",
      orderId,
      cfOrderId: cfOrder.cfOrderId,
      paymentSessionId: cfOrder.paymentSessionId,
      orderStatus: cfOrder.orderStatus,
      amount: cfOrder.orderAmount,
      currency: cfOrder.orderCurrency,
      environment: cfOrder.environment,
      checkoutUrl,
      enrollmentId,
      studentId: student.id,
      courseId,
    });
  } catch (err: unknown) {
    const message = "Unable to start checkout. Please retry.";
    console.error("[Cashfree Order Creation Error]:", err);
    return registrationResponse({ status: "error", message }, { status: 500 });
  }
}

/**
 * GET /api/cashfree/order?orderId=...
 * Checks order status from Cashfree and triggers DB confirmation, inner-join relations & curriculum initialization.
 */
export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  const id = new URL(request.url).searchParams.get("orderId");
  const order = id && await dbManager.commerce.getOrderById(id);
  if (!order || order.userId !== session.userId) return NextResponse.json({ error: "Order unavailable" }, { status: 404 });
  const enrollment = await dbManager.commerce.getEnrollmentById(order.enrollmentId);
  const student = enrollment && await dbManager.commerce.getStudentById(enrollment.studentId);
  if (!enrollment || student?.parentUserId !== session.userId) return NextResponse.json({ error: "Order unavailable" }, { status: 404 });
  return NextResponse.json({ courseId: enrollment.courseId, studentName: student.fullName, schoolName: student.schoolName, orderId: id, dbStatus: order.status, isPaid: order.status === "PAID", amount: order.amountInPaise / 100, currency: "INR" });
}
