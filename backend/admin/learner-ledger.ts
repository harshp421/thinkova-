import type { Db, Document } from "mongodb";
import { date, money, type Entry, type Course } from "@shared/lib/admin-learners";
import { enrollmentPricing } from "@shared/lib/enrollment-pricing";

const plans: Record<string, string> = {
  FULL_PAYMENT: "Pay in full",
  INSTALLMENT_1: "Part 1 of 2",
  INSTALLMENT_2: "Part 2 of 2",
};
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
export type LedgerRecords = { orders: Document[]; refunds: Document[]; history: Document[]; payments: Document[] };
export async function ledger(
  db: Db,
  student: Document,
  parent: Document | null,
  enrolments: Document[],
  courses: Course[],
  supplied?: LedgerRecords,
) {
  const scope = { enrollmentId: { $in: enrolments.map((e) => e.id) } };
  const [orders, refunds, history] = supplied ? [supplied.orders, supplied.refunds, supplied.history] : await Promise.all([
    db
      .collection("orders")
      .find({ ...scope, userId: student.parentUserId })
      .sort({ createdAt: -1 })
      .toArray(),
    db.collection("refunds").find(scope).toArray(),
    db
      .collection("learner_messages")
      .find({ student: student.id, kind: "reminder", status: "sent" })
      .sort({ sentAt: -1 })
      .toArray(),
  ]);
  const payments = supplied?.payments || await db
    .collection("payments")
    .find({ orderId: { $in: orders.map((o) => o.id) } })
    .sort({ paidAt: 1 })
    .toArray();
  const warnings: string[] = [];
  const entries: Entry[] = [],
    seen = new Set<string>();
  let paid = 0,
    refunded = 0,
    due = 0;
  for (const course of courses) {
    const en = enrolments.find((x) => x.id === course.id)!;
    const related = orders.filter((o) => o.enrollmentId === en.id);
    const base = { course: course.name, batch: course.batch, courseId: en.courseId, enrollmentId: en.id };
    if (en.accessSource === "ADMIN_ASSIGNMENT" && !related.length) continue;
    if (en.accessSource === "PILOT_GRANT") warnings.push(course.name + " · Pilot access");
    else if (!related.length && ["PENDING_PAYMENT", "ENROLLED"].includes(en.status))
      warnings.push(course.name + " · " + (course.plan || "Plan unavailable") + " · No linked order");
    if (en.accessSource === "PILOT_GRANT" && !related.length) continue;
    let first = 0,
      settled = false,
      review = false;
    for (const order of related) {
      const attempts = payments.filter((x) => x.orderId === order.id);
      const plan = plans[order.orderType] || "Unknown plan";
      if (!attempts.length && ["FAILED", "EXPIRED"].includes(order.status))
        entries.push({
          ...base,
          plan,
          id: "order-" + order.id,
          reference: order.id,
          orderId: order.id,
          reason: order.failureReason,
          date: order.createdAt,
          amount: order.amountInPaise,
          status: order.status === "EXPIRED" ? "Expired" : "Failed",
        });
      const successful = attempts.filter((x) => ["SUCCESS", "REFUNDED"].includes(x.status));
      if (order.status === "PAID" && !successful.length) {
        review = true;
        entries.push({
          ...base,
          plan,
          id: "order-" + order.id,
          reference: order.id,
          orderId: order.id,
          date: order.createdAt,
          amount: order.amountInPaise,
          status: "Check payment",
        });
      }
      for (const pay of attempts) {
        const common = {
          ...base,
          id: pay.id,
          orderId: order.id,
          plan,
          method: typeof pay.paymentMethod === "string" ? pay.paymentMethod.toUpperCase() : undefined,
          date: pay.paidAt,
          reference: pay.gatewayPaymentId || pay.id,
          amount: pay.amountInPaise,
        };
        if (pay.status === "FAILED") {
          entries.push({ ...common, status: "Failed" });
          continue;
        }
        const key = pay.gatewayPaymentId ? pay.gateway + ":" + pay.gatewayPaymentId : pay.id;
        if (seen.has(key)) {
          warnings.push(course.name + " · Duplicate gateway reference excluded");
          review = true;
          continue;
        }
        seen.add(key);
        if (
          !successful.includes(pay) ||
          !positive(pay.amountInPaise) ||
          pay.amountInPaise !== order.amountInPaise ||
          order.status !== "PAID" ||
          !pay.id ||
          !pay.paidAt
        ) {
          review = true;
          entries.push({ ...common, status: "Check payment" });
          continue;
        }
        const adjustments = refunds.filter(
          (r) => r.paymentId === pay.id && r.enrollmentId === en.id && r.status === "COMPLETED",
        );
        const refund = adjustments.length
          ? adjustments.reduce((sum, r) => sum + r.amountInPaise, 0)
          : pay.status === "REFUNDED"
            ? pay.amountInPaise
            : 0;
        if (!Number.isSafeInteger(refund) || refund < 0 || refund > pay.amountInPaise) {
          review = true;
          entries.push({ ...common, status: "Check refund" });
          continue;
        }
        paid += pay.amountInPaise;
        refunded += refund;
        entries.push({
          ...common,
          refunded: refund,
          status: refund === pay.amountInPaise ? "Refunded" : refund ? "Part refunded" : "Paid",
          refundable:
            pay.status === "SUCCESS" &&
            pay.gateway === "CASHFREE" &&
            !!pay.gatewayPaymentId &&
            en.status === "ENROLLED" &&
            en.accessSource !== "PILOT_GRANT" &&
            successful.length === 1 &&
            !refunds.some((r) => r.paymentId === pay.id && r.status !== "FAILED"),
          receipt: pay.receiptNumber || pay.id,
          tax:
            Number.isSafeInteger(pay.gstInPaise) && pay.gstInPaise >= 0 && pay.gstInPaise <= pay.amountInPaise
              ? pay.gstInPaise
              : undefined,
        });
        if (order.orderType === "INSTALLMENT_1") {
          if (first) review = true;
          first = pay.amountInPaise;
        } else settled = true;
        if (refund) review = true;
      }
    }
    if (en.status === "PENDING_PAYMENT" && !first && !settled && !review) {
      const pending = related.find(
        (o) =>
          o.status === "AWAITING_PAYMENT" &&
          new Date(o.expiresAt).getTime() > Date.now() &&
          o.orderType !== "INSTALLMENT_2",
      );
      if (pending && positive(pending.amountInPaise)) {
        if (!pending.checkoutUrl || related.some((o) => o.status === "PAID")) {
          warnings.push(course.name + " · Checkout awaiting confirmation");
          continue;
        }
        const checkout = new URLSearchParams({
          courseId: en.courseId,
          studentId: student.id,
          enrolPlan: pending.orderType === "INSTALLMENT_1" ? "installments" : "full",
        });
        const url =
          (process.env.NEXT_PUBLIC_SITE_URL || "https://thinkova.ai").replace(/\/$/, "") +
          "/checkout?" +
          checkout;
        const preview =
          en.courseId && parent
            ? "Hi " +
              (parent.fullName || "there") +
              ", " +
              money(pending.amountInPaise) +
              " is pending for " +
              student.fullName +
              "’s " +
              course.name +
              " course. Complete checkout here: " +
              url
            : undefined;
        due += pending.amountInPaise;
        entries.push({
          ...base,
          id: "order-" + pending.id,
          reference: pending.id,
          orderId: pending.id,
          link: url,
          amount: pending.amountInPaise,
          plan: plans[pending.orderType] || "Pending",
          date: pending.expiresAt,
          status: "Pending",
          preview,
          last: history.find((h) => h.id === "order-" + pending.id)?.sentAt,
        });
      }
    }
    // Keep reminder eligibility consistent with the parent Cashfree instalment endpoint.
    if (
      !first ||
      review ||
      settled ||
      en.installment2Paid ||
      en.paymentPlan !== "INSTALLMENTS" ||
      en.status !== "ENROLLED" ||
      refunds.some((r) => r.enrollmentId === en.id && r.status !== "FAILED")
    )
      continue;
    const amount =
      en.installmentBalanceInPaise ??
      (en.catalogPrice ? Math.round(enrollmentPricing(en.catalogPrice).total * 100) - first : 0);
    if (!positive(amount)) {
      warnings.push(course.name + " · Check instalment balance");
      continue;
    }
    due += amount;
    const link =
      (process.env.NEXT_PUBLIC_SITE_URL || "https://thinkova.ai").replace(/\/$/, "") +
      "/parent/payments?enrollmentId=" +
      encodeURIComponent(en.id);
    const preview =
      "Hi " +
      (parent?.fullName?.split(" ")[0] || "there") +
      ", a gentle reminder that " +
      money(amount) +
      " is due" +
      (en.dueDate ? " on " + date(en.dueDate, true) : "") +
      " for " +
      student.fullName +
      "’s " +
      course.name +
      " course (part 2 of 2). Pay securely here: " +
      link;
    entries.push({
      ...base,
      id: "due-" + en.id,
      amount,
      plan: plans.INSTALLMENT_2!,
      method: "Payment link",
      status: "Due",
      date: en.dueDate,
      preview,
      link,
      last: history.find((h) => h.id === "due-" + en.id)?.sentAt || en.installmentReminderSentAt,
    });
  }
  return { entries, paid, due, refunded, warnings };
}
