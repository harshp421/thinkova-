import { z } from "zod";
import type { Db, ClientSession } from "mongodb";
import { database, DashboardError } from "./access";
import { cashfreeClient } from "@backend/payments/cashfree";
import { dbManager, dbRouter } from "@backend/database/client";
import type { RefundEntity } from "@backend/database/types";
const key = z.string().min(1).max(180);
export const refundInput = z.object({
  kind: z.literal("refund"),
  student: key,
  id: key,
  type: z.enum(["full", "partial"]),
  amount: z.number().int().positive().safe(),
  reason: z.enum(["CLIENT_WITHDRAWAL", "BATCH_CANCELLED"]),
  removeAccess: z.boolean(),
});
export const reviewInput = z.object({
  kind: z.literal("review"),
  student: key,
  id: key,
  decision: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).optional(),
  amount: z.number().int().positive().safe().optional(),
});
type Request = z.infer<typeof refundInput>;
type Review = z.infer<typeof reviewInput>;
export const owner = (actor: string) => !!actor && actor === process.env.THINKOVA_OWNER_USER_ID?.trim();
const conflict = (message: string): never => {
  throw new DashboardError(409, message);
};

async function verify(
  db: Db,
  session: ClientSession | undefined,
  studentId: string,
  id: string,
  amount: number,
  type: string,
) {
  const payment = await db
    .collection("payments")
    .findOne({ id, status: "SUCCESS", gateway: "CASHFREE" }, { session });
  if (!payment?.gatewayPaymentId || !Number.isSafeInteger(payment.amountInPaise))
    return conflict("Confirmed Cashfree payment required.");
  if (
    (await db
      .collection("payments")
      .countDocuments({ gateway: "CASHFREE", gatewayPaymentId: payment.gatewayPaymentId }, { session })) !== 1
  )
    return conflict("Duplicate payment reference needs reconciliation.");
  const student = await db.collection("students").findOne({ id: studentId }, { session });
  if (!student?.parentUserId) return conflict("Student account unavailable.");
  const order = await db.collection("orders").findOne(
    {
      id: payment.orderId,
      userId: student.parentUserId,
      amountInPaise: payment.amountInPaise,
      status: "PAID",
    },
    { session },
  );
  if (!order) return conflict("Payment and order do not match.");
  const term = await db
    .collection("enrollments")
    .findOne({ id: order.enrollmentId, studentId, status: "ENROLLED" }, { session });
  if (!term || term.accessSource === "PILOT_GRANT") return conflict("Enrolment is not refundable.");
  if (type === "full" ? amount !== payment.amountInPaise : amount >= payment.amountInPaise)
    return conflict("Check the refund amount.");
  if (
    (await db
      .collection("payments")
      .countDocuments({ orderId: order.id, status: { $in: ["SUCCESS", "REFUNDED"] } }, { session })) !== 1
  )
    return conflict("Multiple payments need reconciliation.");
  await db
    .collection("enrollments")
    .updateOne({ id: term.id }, { $set: { refundClaimId: crypto.randomUUID() } }, { session });
  if (await db.collection("refunds").findOne({ paymentId: id, status: { $ne: "FAILED" } }, { session }))
    return conflict("This payment already has a refund.");
  return { orderId: order.id, enrollmentId: term.id, reference: payment.gatewayPaymentId };
}
export async function requestRefund(a: Request, actor: string) {
  const driver = database("commerce");
  return driver.transaction(() =>
    driver.withDatabase(async (db, session) => {
      const link = await verify(db, session, a.student, a.id, a.amount, a.type);
      const requests = db.collection("learner_refund_requests");
      if (await requests.findOne({ paymentId: a.id, status: "PENDING_APPROVAL" }, { session }))
        return conflict("Already awaiting owner approval.");
      await requests.insertOne(
        {
          ...link,
          id: crypto.randomUUID(),
          studentId: a.student,
          paymentId: a.id,
          amount: a.amount,
          type: a.type,
          reason: a.reason,
          removeAccess: a.removeAccess,
          actor,
          requestedAt: new Date(),
          status: "PENDING_APPROVAL",
        },
        { session },
      );
      return { message: "Refund submitted for owner approval." };
    }),
  );
}
export async function reviewRefund(a: Review, actor: string) {
  if (!owner(actor)) throw new DashboardError(403, "Owner approval required.");
  const driver = database("commerce");
  const claim = await driver.transaction(() =>
    driver.withDatabase(async (db, session) => {
      const requests = db.collection("learner_refund_requests");
      const match = { id: a.id, studentId: a.student, status: "PENDING_APPROVAL" };
      const r = await requests.findOne(match, { session });
      if (!r) return conflict("Request already reviewed or unavailable.");
      const audit = { reviewedBy: actor, reviewedAt: new Date(), decisionNote: a.note || "" };
      if (a.decision === "reject") {
        await requests.updateOne(match, { $set: { ...audit, status: "REJECTED" } }, { session });
        return null;
      }
      if (!cashfreeClient.isConfigured()) throw new DashboardError(503, "Cashfree is not configured.");
      const amount = a.amount ?? r.amount;
      if(amount > r.amount) return conflict("Approved amount cannot exceed the request.");
      const link = await verify(db, session, a.student, r.paymentId, amount, amount===r.amount?r.type:"partial");
      if (
        link.reference !== r.reference ||
        link.orderId !== r.orderId ||
        link.enrollmentId !== r.enrollmentId
      )
        return conflict("Payment changed. Review the original transaction.");
      const refund: RefundEntity = {
        id: "ref_" + crypto.randomUUID().replaceAll("-", "").slice(0, 20),
        paymentId: r.paymentId,
        enrollmentId: r.enrollmentId,
        amountInPaise: amount,
        reason: r.reason,
        initiatedBy: "MANAGEMENT",
        status: "PROCESSING",
        estimatedCreditDays: "5–7 business days",
        initiatedAt: new Date(),
        approvedBy: actor,
        removeAccess: r.removeAccess,
        requestId: a.id,
      };
      await requests.updateOne(
        match,
        { $set: { ...audit, status: "APPROVED", approvedAmount: amount, refundId: refund.id } },
        { session },
      );
      await dbManager.commerce.upsertRefund(refund);
      return { refund, orderId: r.orderId };
    }),
  );
  if (!claim) return { message: "Refund request rejected." };
  const { refund, orderId } = claim;
  // Never retry an uncertain gateway result as a new refund. Webhook uses the reserved merchant ID.
  try {
    const result = await cashfreeClient.createRefund({
      orderId,
      refundId: refund.id,
      refundAmount: refund.amountInPaise / 100,
      refundNote: refund.reason,
      refundSpeed: "STANDARD",
    });
    if (
      result.orderId !== orderId ||
      result.refundId !== refund.id ||
      result.refundCurrency !== "INR" ||
      Math.round(result.refundAmount * 100) !== refund.amountInPaise
    )
      throw Error("Gateway mismatch");
    const status =
      result.refundStatus === "SUCCESS"
        ? "COMPLETED"
        : ["FAILED", "CANCELLED"].includes(result.refundStatus)
          ? "FAILED"
          : "INITIATED";
    const updated = await dbRouter.commerceTransaction(() =>
      dbManager.commerce.applyRefundLifecycleStatus({
        refundId: refund.id,
        status,
        gatewayRefundId: result.cfRefundId || refund.id,
      }),
    );
    return { message: "Refund " + (updated?.status || status).toLowerCase() + "." };
  } catch {
    return { message: "Owner approved. Awaiting Cashfree confirmation for " + refund.id + "." };
  }
}
export async function reviews(db: Db, studentId: string, actor: string) {
  const rows = await db
    .collection("learner_refund_requests")
    .find({ studentId })
    .sort({ requestedAt: -1 })
    .toArray();
  const refunds = await db
    .collection("refunds")
    .find({ id: { $in: rows.map((r) => r.refundId).filter(Boolean) } })
    .toArray();
  return rows.map((r) => ({
    id: r.id,
    paymentId: r.paymentId,
    amount: r.amount,
    reason: r.reason,
    removeAccess: r.removeAccess,
    status: refunds.find((x) => x.id === r.refundId)?.status || r.status,
    actor: r.actor,
    reviewedBy: r.reviewedBy,
    canReview: r.status === "PENDING_APPROVAL" && owner(actor),
  }));
}
