import { database, DashboardError } from "./access";
import { ledger } from "./learner-ledger";
import { channels, profile } from "./learners";
import { reviewRefund, reviewInput, owner } from "./learner-refunds";
import { act } from "./learner-actions";
import { claimPaymentReminder } from "./payment-reminders";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { cashfreeClient, CashfreeRefundNotFound } from "@backend/payments/cashfree";
import { applyCashfreeRefund, submitCashfreeRefund } from "@backend/payments/refund-dispatch";
import { reconcileCashfreeOrder } from "@backend/payments/confirmation";
import { failedAttemptStatuses, recordCashfreeAttempt } from "@backend/payments/attempts";
import type { RefundEntity } from "@backend/database/types";
import { indiaDay, type Course } from "@shared/lib/admin-learners";
import {
  paidPayment,
  pendingPayment,
  failedPayment,
  type PaymentDirectory,
  type PaymentRow,
  type RefundRow,
} from "@shared/lib/admin-payments";
import type { Db, Document } from "mongodb";
import { z } from "zod";

const key = z.string().min(1).max(200);
const selection = z.object({ studentId: key, id: key, preview: z.string().max(2048) });
const channelInput = z
  .array(z.enum(["Email", "WhatsApp", "SMS"]))
  .min(1)
  .max(3);
const reminderInput = z.object({
  kind: z.literal("remind"),
  items: z.array(selection).min(1).max(50),
  channels: channelInput,
  template: z.enum(["Friendly reminder", "Payment due"]).default("Friendly reminder"),
  when: z.string().datetime().optional(),
  draft: z.boolean().default(false),
  id: z.string().uuid().optional(),
});
const conflict = (message: string): never => {
  throw new DashboardError(409, message);
};
const index = (rows: Document[], key: string) => new Map(rows.map((row) => [row[key], row]));
function group(rows: Document[], key: string) {
  const out = new Map<string, Document[]>();
  for (const row of rows) {
    const id = row[key];
    const list = out.get(id) || [];
    list.push(row);
    out.set(id, list);
  }
  return out;
}
const stamp = (value: unknown) => {
  const n = Date.parse(String(value || ""));
  return Number.isFinite(n) ? n : 0;
};

type HomePaymentTotals = Pick<PaymentDirectory, "collected" | "failed" | "awaiting">;
type PaymentSnapshot = HomePaymentTotals & { id: string; asOf: Date };
const paymentSnapshotId = "admin-home-payment-totals";

export function readPaymentHomeTotals(db: Db) {
  return db.collection<PaymentSnapshot & { _id: string }>("dashboard_payment_totals").findOne({ _id: paymentSnapshotId });
}

export async function refreshPaymentHomeTotals() {
  const asOf = new Date();
  const { collected, failed, awaiting } = await paymentDirectory("", true);
  const snapshot = { id: paymentSnapshotId, collected, failed, awaiting, asOf };
  await database("commerce").withDatabase(db => db.collection<PaymentSnapshot & { _id: string }>("dashboard_payment_totals").updateOne(
    { _id: paymentSnapshotId },
    [{ $replaceWith: { $cond: [{ $gte: ["$asOf", asOf] }, "$$ROOT", { $mergeObjects: ["$$ROOT", snapshot] }] } }],
    { upsert: true },
  ));
}

const homeTotalsTtlMs = 60_000;
let homeTotals: { result: Promise<HomePaymentTotals>; expiresAt: number } | undefined;

export function paymentHomeTotals() {
  if (homeTotals && homeTotals.expiresAt > Date.now()) return homeTotals.result;
  const entry = {
    expiresAt: Infinity,
    result: paymentDirectory("", true).then(({ collected, failed, awaiting }) => ({ collected, failed, awaiting })),
  };
  homeTotals = entry;
  void entry.result.then(() => {
    entry.expiresAt = Date.now() + homeTotalsTtlMs;
  }, () => {
    if (homeTotals === entry) homeTotals = undefined;
  });
  return entry.result;
}

export async function paymentDirectory(actor: string, summaryOnly = false): Promise<PaymentDirectory> {
  return database("commerce").withDatabase((db) =>
    database("schools").withDatabase(async (schools) => {
      const [
        students,
        parents,
        terms,
        orders,
        payments,
        refunds,
        history,
        attempts,
        requests,
        catalog,
        batches,
      ] = await Promise.all([
        db
          .collection("students")
          .find({}, { projection: { id: 1, fullName: 1, parentUserId: 1, currentGrade: 1 } })
          .toArray(),
        db
          .collection("users")
          .find(
            { role: "PARENT" },
            {
              projection: {
                id: 1,
                fullName: 1,
                username: 1,
                email: 1,
                phone: 1,
                isEmailVerified: 1,
                isPhoneVerified: 1,
              },
            },
          )
          .toArray(),
        db.collection("enrollments").find({}, {
          projection: {
            id: 1, studentId: 1, courseId: 1, cohortBatchId: 1, status: 1, enrolledAt: 1,
            accessSource: 1, paymentPlan: 1, installmentBalanceInPaise: 1, installment2Paid: 1,
            subscriptionStatus: 1, pausedAt: 1, expiresAt: 1, accessUntil: 1, plan: 1,
          },
        }).toArray(),
        db.collection("orders").find({}, {
          projection: {
            id: 1, enrollmentId: 1, userId: 1, orderType: 1, status: 1,
            amountInPaise: 1, createdAt: 1, expiresAt: 1, failureReason: 1, checkoutUrl: 1,
          },
        }).sort({ createdAt: -1 }).toArray(),
        db.collection("payments").find({}, {
          projection: {
            id: 1, orderId: 1, gateway: 1, gatewayPaymentId: 1, status: 1,
            paymentMethod: 1, paidAt: 1, amountInPaise: 1, receiptNumber: 1, gstInPaise: 1,
          },
        }).sort({ paidAt: 1 }).toArray(),
        db.collection("refunds").find({}, {
          projection: {
            id: 1, paymentId: 1, enrollmentId: 1, studentId: 1, status: 1,
            amountInPaise: 1, approvedAmount: 1, amount: 1, requestedAt: 1, initiatedAt: 1,
            completedAt: 1, reason: 1, submissionReviewRequired: 1, actor: 1, initiatedBy: 1,
            reviewedBy: 1, approvedBy: 1, decisionNote: 1,
          },
        }).toArray(),
        summaryOnly ? [] : db
          .collection("learner_messages")
          .find({ kind: "reminder", status: "sent" }, { projection: { id: 1, student: 1, sentAt: 1 } })
          .sort({ sentAt: -1 })
          .toArray(),
        db.collection("payment_attempts").find({}, {
          projection: { id: 1, orderId: 1, reference: 1, status: 1, method: 1, date: 1, reason: 1, code: 1, amount: 1 },
        }).sort({ date: -1 }).toArray(),
        db.collection("learner_refund_requests").find({}, {
          projection: {
            id: 1, refundId: 1, paymentId: 1, enrollmentId: 1, studentId: 1, status: 1,
            approvedAmount: 1, amount: 1, amountInPaise: 1, requestedAt: 1, initiatedAt: 1,
            reason: 1, submissionReviewRequired: 1, actor: 1, initiatedBy: 1,
            reviewedBy: 1, approvedBy: 1, decisionNote: 1,
          },
        }).sort({ requestedAt: -1 }).toArray(),
        schools
          .collection("courses")
          .find({}, { projection: { id: 1, title: 1, price: 1 } })
          .toArray(),
        schools
          .collection("batches")
          .find({}, { projection: { id: 1, batchCode: 1, level5Date: 1 } })
          .toArray(),
      ]);
      const studentsBy = index(students, "id"),
        parentsBy = index(parents, "id"),
        termsBy = index(terms, "id"),
        ordersBy = index(orders, "id");
      const coursesBy = index(catalog, "id"),
        batchesBy = index(batches, "id"),
        paymentBy = index(payments, "id"),
        refundBy = index(refunds, "id");
      const linkedOrders = orders.filter((o) => {
        const term = termsBy.get(o.enrollmentId);
        return term && studentsBy.get(term.studentId)?.parentUserId === o.userId;
      });
      const linkedIds = new Set(linkedOrders.map((o) => o.id));
      const references = new Map<string, number>();
      for (const p of payments)
        if (p.gatewayPaymentId && ["SUCCESS", "REFUNDED"].includes(p.status)) {
          const ref = p.gateway + ":" + p.gatewayPaymentId;
          references.set(ref, (references.get(ref) || 0) + 1);
        }
      const paymentsByOrder = group(payments, "orderId"),
        ordersByTerm = group(linkedOrders, "enrollmentId"),
        refundsByTerm = group(refunds, "enrollmentId"),
        termsByStudent = group(terms, "studentId"),
        historyByStudent = group(history, "student"),
        attemptsByOrder = group(attempts, "orderId");
      const rows: PaymentRow[] = [];
      for (const [studentId, es] of termsByStudent) {
        const student = studentsBy.get(studentId);
        if (!student) continue;
        const parent = parentsBy.get(student.parentUserId) || null;
        const courses = es.map((e) => {
          const course = coursesBy.get(e.courseId),
            batch = batchesBy.get(e.cohortBatchId);
          e.catalogPrice = course?.price;
          e.dueDate = batch?.level5Date;
          return {
            id: e.id,
            name: course?.title || e.courseId || "Unlinked course",
            batch: batch?.batchCode || e.cohortBatchId || "—",
            status: e.status,
            info: "",
            metrics: [],
            moves: [],
          } as Course;
        });
        const ownOrders = es.flatMap((e) => ordersByTerm.get(e.id) || []);
        const ownPayments = ownOrders.flatMap((o) =>
          (paymentsByOrder.get(o.id) || []).map((p) =>
            (references.get(p.gateway + ":" + p.gatewayPaymentId) || 0) > 1
              ? { ...p, status: "RECONCILE" }
              : p,
          ),
        );
        const records = {
          orders: ownOrders,
          payments: ownPayments,
          refunds: es.flatMap((e) => refundsByTerm.get(e.id) || []),
          history: historyByStudent.get(studentId) || [],
        };
        const result = await ledger(db, student, parent, es, courses, records);
        const identity = {
          studentId,
          name: student.fullName || studentId,
          parentId: student.parentUserId,
          parent: parent?.fullName || parent?.username || "—",
          grade: student.currentGrade,
          availableChannels: channels(parent),
        };
        for (const entry of result.entries) {
          const orderAttempts = entry.orderId ? attemptsByOrder.get(entry.orderId) || [] : [];
          if (
            failedPayment(entry) &&
            entry.id.startsWith("order-") &&
            orderAttempts.some((a) => failedAttemptStatuses.includes(a.status))
          )
            continue;
          rows.push({ ...entry, ...identity, key: studentId + ":" + entry.id });
        }
        for (const order of ownOrders) {
          const term = termsBy.get(order.enrollmentId)!;
          const course = courses.find((c) => c.id === term.id)!;
          const orderAttempts = attemptsByOrder.get(order.id) || [];
          const views = orderAttempts.map((a) => ({
            id: a.id,
            reference: a.reference,
            status: a.status,
            method: a.method,
            date: a.date,
            reason: a.reason,
            code: a.code,
          }));
          for (const a of orderAttempts.filter(
            (a) =>
              failedAttemptStatuses.includes(a.status) ||
              (a.status === "SUCCESS" &&
                !ownPayments.some(
                  (p) => p.gatewayPaymentId === a.reference && ["SUCCESS", "REFUNDED"].includes(p.status),
                )),
          )) {
            if (ownPayments.some((p) => p.gatewayPaymentId === a.reference && p.status === "FAILED"))
              continue;
            rows.push({
              ...identity,
              id: a.id,
              key: studentId + ":" + a.id,
              orderId: order.id,
              enrollmentId: term.id,
              courseId: term.courseId,
              course: course.name,
              batch: course.batch,
              plan:
                order.orderType === "INSTALLMENT_2"
                  ? "Part 2 of 2"
                  : order.orderType === "INSTALLMENT_1"
                    ? "Part 1 of 2"
                    : "Pay in full",
              amount: a.amount,
              reference: a.reference,
              date: a.date,
              method: a.method,
              status: a.status === "SUCCESS" ? "Check payment" : "Failed",
              reason: [a.reason, a.code].filter(Boolean).join(" · "),
              attempts: views,
            });
          }
        }
      }
      // A stored gateway payment is credited only once, to the student reached through its own order.
      const refundRows: RefundRow[] = [];
      function addRefund(r: Document, execution?: Document) {
        const payment = paymentBy.get(r.paymentId);
        const order = payment && ordersBy.get(payment.orderId);
        const term = order && termsBy.get(order.enrollmentId);
        const student = term && studentsBy.get(term.studentId);
        if (
          !payment ||
          !order ||
          !term ||
          !student ||
          !linkedIds.has(order.id) ||
          (r.studentId && r.studentId !== student.id) ||
          (r.enrollmentId && r.enrollmentId !== term.id)
        )
          return;
        const parent = parentsBy.get(student.parentUserId);
        refundRows.push({
          id: r.id || "legacy-" + r.paymentId,
          studentId: student.id,
          name: student.fullName || student.id,
          parent: parent?.fullName || parent?.username || "—",
          course: coursesBy.get(term.courseId)?.title || term.courseId,
          amount: r.approvedAmount ?? r.amount ?? r.amountInPaise,
          paid: payment.amountInPaise,
          paymentId: payment.id,
          method: payment.paymentMethod,
          reference: payment.gatewayPaymentId || payment.id,
          paidDate: payment.paidAt,
          requested: r.requestedAt || r.initiatedAt,
          reason: r.reason,
          decision:
            r.status === "PENDING_APPROVAL" ? "Requests" : r.status === "REJECTED" ? "Rejected" : "Approved",
          status: (execution || r).submissionReviewRequired && ["PROCESSING", "INITIATED"].includes((execution || r).status)
            ? "Manual review required" : execution?.status || r.status,
          actor: r.actor || r.initiatedBy,
          reviewedBy: r.reviewedBy || r.approvedBy,
          note: r.decisionNote,
          canReview: r.status === "PENDING_APPROVAL" && owner(actor),
        });
      }
      for (const r of requests) addRefund(r, refundBy.get(r.refundId));
      const linkedRefunds = new Set(requests.map(request => request.refundId));
      for (const r of refunds) if (!linkedRefunds.has(r.id)) addRefund(r);
      const month = indiaDay().slice(0, 7);
      const pending = rows.filter(pendingPayment);
      const now = Date.now();
      const paid = rows.filter(paidPayment);
      const paidIds = new Set(paid.map((row) => row.id));
      const completedRefunds = refunds.filter(
        (r) =>
          r.status === "COMPLETED" &&
          paidIds.has(r.paymentId) &&
          stamp(r.completedAt || r.initiatedAt) > 0 &&
          stamp(r.completedAt || r.initiatedAt) <= now &&
          indiaDay(new Date(r.completedAt || r.initiatedAt)).startsWith(month) &&
          ordersBy.get(paymentBy.get(r.paymentId)?.orderId)?.enrollmentId === r.enrollmentId,
      );
      return {
        rows: summaryOnly ? [] : rows.sort((a, b) => stamp(b.date) - stamp(a.date) || a.key.localeCompare(b.key)),
        refunds: summaryOnly ? [] : refundRows,
        collected: paid
          .filter((r) => r.date && stamp(r.date) > 0 && stamp(r.date) <= now && indiaDay(new Date(r.date)).startsWith(month))
          .reduce((sum, r) => sum + r.amount, 0),
        refunded: completedRefunds.reduce((sum, r) => sum + r.amountInPaise, 0),
        pending: pending.reduce((sum, r) => sum + r.amount, 0),
        pendingLearners: new Set(pending.map((r) => r.studentId)).size,
        failed: rows.filter(failedPayment).length,
        awaiting: refundRows.filter((r) => r.decision === "Requests").length,
        unlinked:
          orders.length - linkedOrders.length + payments.filter((p) => !linkedIds.has(p.orderId)).length,
        checkedAt: new Date().toISOString(),
        gatewayConfigured: cashfreeClient.isConfigured(),
      };
    }),
  );
}

export async function syncPayments(actor: string) {
  if (!cashfreeClient.isConfigured()) throw new DashboardError(503, "Cashfree is not configured.");
  return database("commerce").withDatabase(async (db) => {
    const [openOrders, paidOrders] = await Promise.all([
      db
        .collection("orders")
        .find({ status: { $in: ["AWAITING_PAYMENT", "FAILED", "EXPIRED"] } })
        .sort({ gatewayCheckedAt: 1, createdAt: -1 })
        .limit(12)
        .toArray(),
      db
        .collection("orders")
        .find({ status: "PAID" })
        .sort({ gatewayCheckedAt: 1, createdAt: -1 })
        .limit(4)
        .toArray(),
    ]);
    const orders = [...openOrders, ...paidOrders];
    const refundRecords = db.collection<Omit<RefundEntity, "gatewayRefundId"> & {
      gatewayRefundId?: string | null; gatewayCheckedAt?: Date | null;
      submissionAttempts?: number; submissionReviewRequired?: boolean;
    }>("refunds");
    const refunds = await refundRecords
      .find({ status: { $in: ["INITIATED", "PROCESSING"] } })
      .sort({ gatewayCheckedAt: 1, initiatedAt: -1 })
      .limit(12)
      .toArray();
    let checked = 0,
      failed = 0;
    for (const order of orders) {
      try {
        if (order.status === "PAID") {
          for (const attempt of await cashfreeClient.getPayments(order.id))
            await recordCashfreeAttempt(order as never, attempt);
        } else await reconcileCashfreeOrder(order as never);
        checked++;
      } catch {
        failed++;
      }
      await db.collection("orders").updateOne({ id: order.id }, { $set: { gatewayCheckedAt: new Date() } });
    }
    for (const refund of refunds) {
      try {
        const payment = await db
          .collection("payments")
          .findOne({ id: refund.paymentId, gateway: "CASHFREE" });
        const order =
          payment &&
          (await db
            .collection("orders")
            .findOne({ id: payment.orderId, enrollmentId: refund.enrollmentId, status: "PAID" }));
        if (!order) throw Error("Order unavailable");
        try {
          const result = await cashfreeClient.getRefund(order.id, refund.id);
          await applyCashfreeRefund(refund, order.id, result);
          if (refund.submissionReviewRequired) await refundRecords.updateOne({ id: refund.id }, { $unset: { submissionReviewRequired: "" } });
        } catch (error) {
          if (!(error instanceof CashfreeRefundNotFound) || refund.gatewayRefundId ||
              refund.status !== "PROCESSING" || Date.now() - +refund.initiatedAt < 60000) throw error;
          const approved = refund.requestId && await db.collection("learner_refund_requests").findOne({
            id: refund.requestId, refundId: refund.id, status: "APPROVED", orderId: order.id,
            paymentId: refund.paymentId, enrollmentId: refund.enrollmentId,
            $or: [{ approvedAmount: refund.amountInPaise }, { approvedAmount: { $exists: false }, amount: refund.amountInPaise }],
          });
          const direct = !refund.requestId && await db.collection<{ refundNote: string; refundSpeed: "STANDARD" | "INSTANT" }>("refund_submissions").findOne({
            id: refund.id, orderId: order.id, paymentId: refund.paymentId, enrollmentId: refund.enrollmentId,
            amountInPaise: refund.amountInPaise, approvedBy: { $type: "string", $ne: "" },
          });
          if ((!approved && !direct) || (refund.submissionAttempts || 0) >= 3) {
            await refundRecords.updateOne({ id: refund.id, status: "PROCESSING" }, { $set: { submissionReviewRequired: true } });
            throw error;
          }
          const claim = await refundRecords.updateOne({
            id: refund.id, status: "PROCESSING", gatewayRefundId: null,
            submissionAttempts: refund.submissionAttempts ?? { $exists: false },
            $or: [{ gatewayCheckedAt: null }, { gatewayCheckedAt: { $lte: new Date(Date.now() - 60000) } }],
          }, { $inc: { submissionAttempts: 1 }, $set: { gatewayCheckedAt: new Date() } });
          if (!claim.modifiedCount) throw error;
          await submitCashfreeRefund(refund, order.id, direct || undefined);
        }
        checked++;
      } catch {
        failed++;
      }
      await db.collection("refunds").updateOne({ id: refund.id }, { $set: { gatewayCheckedAt: new Date() } });
    }
    await db.collection("payment_sync_runs").insertOne({ actor, checked, failed, at: new Date() });
    return { message: checked + " gateway records checked; " + failed + " unavailable.", checked, failed };
  });
}

type Reminder = z.infer<typeof reminderInput>;
const reminderLeaseMs = 10 * 60 * 1000;
type ScheduleClaim = { id: string; token: string };
type ScheduledDelivery = { _id: string; status: "sending" | "sent" | "failed" | "uncertain"; createdAt: Date; sentAt?: Date };

async function sendReminders(actor: string, input: Reminder, job?: ScheduleClaim) {
  return database("commerce").withDatabase((db) =>
    database("schools").withDatabase(async (schools) => {
      const grouped = new Map<
        string,
        { parent: Document; items: { studentId: string; id: string; preview: string }[] }
      >();
      for (const item of input.items) {
        const { result, parent } = await profile(db, schools, item.studentId);
        const entry = result.entries.find((e) => e.id === item.id && pendingPayment(e));
        if (!entry?.preview || entry.preview !== item.preview || !parent)
          return conflict("Payment or contact changed. Reload before sending.");
        const group = grouped.get(parent.id) || { parent, items: [] };
        if (!group.items.some((i) => i.studentId === item.studentId && i.id === item.id))
          group.items.push(item);
        grouped.set(parent.id, group);
      }
      let sent = 0,
        skipped = 0,
        uncertain = 0;
      for (const [parentId, { parent, items }] of grouped) {
        const available = input.channels.filter((ch) => channels(parent).includes(ch));
        if (!available.length) {
          skipped++;
          continue;
        }
        try {
          await claimPaymentReminder(db, parentId, job?.id);
        } catch (error) {
          if (!(error instanceof DashboardError) || error.status !== 409) throw error;
          skipped++;
          continue;
        }
        const subject =
          input.template === "Payment due" ? "Thinkova payment due" : "Thinkova payment reminder";
        const text = items.map((i) => i.preview).join("\n\n");
        let delivered = false;
        for (const channel of new Set(available)) {
          const deliveryId = job ? JSON.stringify([job.id, parentId, channel]) : undefined;
          const deliveryRows = db.collection<ScheduledDelivery>("payment_reminder_deliveries");
          let record: ScheduledDelivery | null = null;
          if (job && deliveryId) {
            const now = new Date();
            const fence = await db.collection<{ _id: string } & Document>("payment_reminder_queue").updateOne({
              _id: job.id, status: "SENDING", leaseToken: job.token, leaseUntil: { $gt: now },
            }, { $set: { leaseUntil: new Date(+now + reminderLeaseMs) } });
            if (!fence.matchedCount) throw Error("Scheduled reminder lease expired.");
            record = await deliveryRows.findOne({ _id: deliveryId });
            if (record?.status === "sending") {
              await deliveryRows.updateOne({ _id: deliveryId, status: "sending" }, { $set: { status: "uncertain" } });
              record.status = "uncertain";
            }
            if (!record) await deliveryRows.insertOne({ _id: deliveryId, status: "sending", createdAt: now });
          }
          let ok = record?.status === "sent";
          let deliveryStatus: "sent" | "failed" | "uncertain" = record?.status === "uncertain" ? "uncertain" : ok ? "sent" : "failed";
          let sentAt = record?.sentAt;
          if (!record) {
            try {
              if (channel === "Email") {
                const result = await notificationDispatcher.sendEmail({
                  to: parent.email,
                  subject,
                  text,
                  html:
                    "<p>" +
                    text
                      .replaceAll("&", "&amp;")
                      .replaceAll("<", "&lt;")
                      .replaceAll(">", "&gt;")
                      .replaceAll("\n", "<br>") +
                    "</p>",
                });
                ok = result.status === "SENT" && result.metadata?.deliveredLive === true;
              } else if (channel === "WhatsApp") {
                const result = await notificationDispatcher.sendWhatsApp({
                  to: parent.phone,
                  templateName: "learner_update",
                  fallbackText: text,
                });
                ok = result.status === "SENT" && result.metadata?.deliveredLive === true;
              } else {
                const result = await fetch(process.env.LEARNER_SMS_URL!, {
                  method: "POST",
                  redirect: "error",
                  signal: AbortSignal.timeout(10000),
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + process.env.LEARNER_SMS_TOKEN,
                  },
                  body: JSON.stringify({ to: parent.phone, text }),
                });
                ok = result.ok && (await result.json()).accepted === true;
              }
              deliveryStatus = ok ? "sent" : "failed";
            } catch { deliveryStatus = "uncertain"; }
            sentAt = ok ? new Date() : undefined;
            if (deliveryId) await deliveryRows.updateOne({ _id: deliveryId, status: "sending" }, {
              $set: { status: deliveryStatus, ...(sentAt ? { sentAt } : {}) },
            });
          }
          if (deliveryStatus === "uncertain") uncertain++;
          const messages = items.map((i) => ({
            actor, student: i.studentId, id: i.id, kind: "reminder", channel,
            status: deliveryStatus, createdAt: record?.createdAt || new Date(), ...(sentAt ? { sentAt } : {}),
          }));
          const log = db.collection("learner_messages");
          if (deliveryId) await log.bulkWrite(messages.map((message) => ({ updateOne: {
            filter: { deliveryId, student: message.student, id: message.id },
            update: { $setOnInsert: { ...message, deliveryId } }, upsert: true,
          } })));
          else await log.insertMany(messages);
          delivered ||= ok;
        }
        if (delivered) sent++;
        else skipped++;
      }
      return {
        message: `${sent} parents notified. ${skipped} skipped or delivery unconfirmed.${uncertain ? ` ${uncertain} deliveries need review.` : ""}`,
        sent,
        skipped,
        uncertain,
      };
    }),
  );
}
export async function paymentAction(actor: string, body: unknown) {
  const kind = (body as { kind?: string })?.kind;
  if (kind === "review") {
    const input = reviewInput.parse(body);
    const result = await reviewRefund(input, actor);
    if (input.note)
      try {
        await database("commerce").withDatabase((db) =>
          database("schools").withDatabase(async (schools) => {
            const { parent } = await profile(db, schools, input.student);
            if (!parent || !channels(parent).includes("Email")) return;
            const subject =
              input.decision === "reject" ? "Thinkova refund decision" : "Thinkova refund approval";
            const text = input.note!;
            const response = await notificationDispatcher.sendEmail({
              to: parent.email,
              subject,
              text,
              html:
                "<p>" +
                text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
                "</p>",
            });
            await db
              .collection("learner_messages")
              .insertOne({
                actor,
                student: input.student,
                id: input.id,
                kind: "refundDecision",
                channel: "Email",
                createdAt: new Date(),
                status: response.metadata?.deliveredLive === true ? "sent" : "failed",
              });
          }),
        );
      } catch {
        return { message: result.message + " Parent notification could not be confirmed." };
      }
    return result;
  }
  if (kind === "sync") return syncPayments(actor);
  if (kind === "retry") {
    const input = z.object({ kind: z.literal("retry"), studentId: key, orderId: key }).parse(body);
    return database("commerce").withDatabase((db) =>
      database("schools").withDatabase(async (schools) => {
        const { result, parent, es } = await profile(db, schools, input.studentId);
        const order = await db
          .collection("orders")
          .findOne({ id: input.orderId, userId: parent?.id, enrollmentId: { $in: es.map((e) => e.id) } });
        if (!order || !parent || !channels(parent).includes("Email"))
          return conflict("Order or verified email unavailable.");
        if (!cashfreeClient.isConfigured()) return conflict("Cashfree is unavailable.");
        if (order.status === "PAID" || (await reconcileCashfreeOrder(order as never)) === "PAID")
          return conflict("Payment already confirmed.");
        const term = es.find((e) => e.id === order.enrollmentId)!;
        if (!["PENDING_PAYMENT", "DROPPED", "ENROLLED"].includes(term.status))
          return conflict("Enrolment unavailable.");
        if (
          await db
            .collection("orders")
            .findOne({ enrollmentId: term.id, orderType: order.orderType, status: "PAID" })
        )
          return conflict("This instalment has already been paid.");
        if (order.orderType === "INSTALLMENT_2" && term.installment2Paid)
          return conflict("Instalment already paid.");
        const site = (process.env.NEXT_PUBLIC_SITE_URL || "https://thinkova.ai").replace(/\/$/, "");
        const link =
          order.orderType === "INSTALLMENT_2"
            ? site + "/parent/payments?enrollmentId=" + encodeURIComponent(term.id)
            : site +
              "/checkout?" +
              new URLSearchParams({
                studentId: result.id,
                courseId: term.courseId,
                enrolPlan: order.orderType === "INSTALLMENT_1" ? "installments" : "full",
              });
        await claimPaymentReminder(db, parent.id);
        const response = await notificationDispatcher.sendEmail({
          to: parent.email,
          subject: "Retry your Thinkova payment",
          text: "You can return to secure checkout here: " + link,
          html:
            "<p>Return to secure checkout.</p><p>" +
            link.replaceAll("&", "&amp;").replaceAll("<", "&lt;") +
            "</p>",
        });
        const ok = response.status === "SENT" && response.metadata?.deliveredLive === true;
        await db
          .collection("learner_messages")
          .insertOne({
            actor,
            student: result.id,
            id: order.id,
            kind: "retry",
            channel: "Email",
            createdAt: new Date(),
            status: ok ? "sent" : "failed",
          });
        return { message: ok ? "Secure checkout link emailed." : "Email delivery not confirmed." };
      }),
    );
  }
  if (kind === "remind") {
    const input = reminderInput.parse(body);
    if (input.draft || input.when) {
      const id = input.id || crypto.randomUUID();
      if (input.when && Date.parse(input.when) <= Date.now())
        return conflict("Choose a future reminder time.");
      await database("commerce").withDatabase((db) =>
        db
          .collection<{ _id: string } & Document>("payment_reminder_queue")
          .updateOne(
            { _id: id, actor, status: { $in: ["DRAFT", "SCHEDULED"] } },
            {
              $set: {
                actor,
                input,
                status: input.draft ? "DRAFT" : "SCHEDULED",
                at: new Date(),
                runAt: input.when ? new Date(input.when) : null,
              },
            },
            { upsert: true },
          ),
      );
      return { id, message: input.draft ? "Reminder draft saved." : "Reminder scheduled." };
    }
    const result = await sendReminders(actor, input);
    if (input.id) {
      await database("commerce").withDatabase((db) =>
        db.collection<{ _id: string } & Document>("payment_reminder_queue").updateOne(
          { _id: input.id, actor, status: "DRAFT" },
          { $set: { status: "DONE", result, finishedAt: new Date() } },
        ),
      );
    }
    return result;
  }
  return database("commerce").withDatabase((db) =>
    database("schools").withDatabase((schools) => act(db, schools, actor, body)),
  );
}

export async function runScheduledPaymentReminders() {
  return database("commerce").withDatabase(async (db) => {
    const queue = db.collection<{ _id: string } & Document>("payment_reminder_queue");
    const now = new Date();
    // Jobs claimed before delivery tracking was introduced have no safe replay boundary.
    await queue.updateMany({ status: "SENDING", leaseUntil: null }, {
      $set: { status: "NEEDS_REVIEW", finishedAt: now, failureReason: "Delivery was interrupted before tracking was available." },
    });
    const due = { $or: [
      { status: "SCHEDULED", runAt: { $lte: now } },
      { status: "SENDING", leaseUntil: { $lte: now } },
    ] };
    const rows = await queue.find(due)
      .sort({ runAt: 1 })
      .limit(10)
      .toArray();
    for (const row of rows) {
      const token = crypto.randomUUID();
      const claim = await queue.findOneAndUpdate({ _id: row._id, ...due }, {
        $set: { status: "SENDING", leaseToken: token, leaseUntil: new Date(Date.now() + reminderLeaseMs) },
        $inc: { attempts: 1 },
      }, { returnDocument: "after" });
      if (!claim) continue;
      const current = { _id: row._id, status: "SENDING", leaseToken: token };
      const clear = { leaseToken: "", leaseUntil: "" } as const;
      try {
        const result = await sendReminders(claim.actor, reminderInput.parse(claim.input), { id: row._id, token });
        await queue.updateOne(current, {
          $set: { status: result.uncertain ? "NEEDS_REVIEW" : "DONE", result, finishedAt: new Date() }, $unset: clear,
        });
      } catch (error) {
        const invalid = error instanceof z.ZodError || (error instanceof DashboardError && error.status < 500);
        await queue.updateOne(current, {
          $set: invalid || claim.attempts >= 3
            ? { status: "NEEDS_REVIEW", finishedAt: new Date(), failureReason: invalid ? "Payment or contact information changed." : "Reminder recovery attempts exhausted." }
            : { status: "SCHEDULED", runAt: new Date(Date.now() + 5 * 60000) },
          $unset: clear,
        });
      }
    }
    return rows.length;
  });
}
