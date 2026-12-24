import { dbRouter, type DatabaseRouter } from "@backend/database/router/db-router";
import type { EnrollmentEntity, OrderEntity } from "@backend/database/types";
import { subscriptionPeriodEnd, type SubscriptionPlan } from "@shared/lib/subscription-pricing";

export type LearnerSubscription = {
  id: string;
  plan: SubscriptionPlan;
  orderId: string;
  expiresAt: Date;
};

export function getLearnerSubscription(studentId: string) {
  return dbRouter.get<LearnerSubscription>("learner_subscriptions", studentId, "commerce");
}

// Call within the same commerce transaction as order confirmation or seat reservation.
export function lockLearnerSubscription(studentId: string, router = dbRouter) {
  return router.upsert("subscription_locks", { id: studentId, revision: crypto.randomUUID() }, "commerce");
}

type AppliedSubscriptionOrder = {
  id: string;
  studentId: string;
  plan: SubscriptionPlan;
  paidAt: Date;
  startsAt: Date;
  refundedAt?: Date;
};

// The refund caller and order confirmation hold the same learner lock in a commerce transaction.
export async function revokeRefundedSubscriptionPeriod(order: OrderEntity, router: DatabaseRouter) {
  const studentId = order.subscriptionStudentId;
  if (!studentId || !order.subscriptionPlan) return;
  const current = await router.get<LearnerSubscription>("learner_subscriptions", studentId, "commerce");
  if (!current) return;
  const periods = await router.find<AppliedSubscriptionOrder>("subscription_applied_orders", { studentId }, {
    sort: { paidAt: "asc", startsAt: "asc", id: "asc" },
  }, "commerce");
  const refunded = periods.find(period => period.id === order.id);
  if (refunded?.refundedAt || (!refunded && current.orderId !== order.id)) return;
  if (refunded) {
    await router.update<AppliedSubscriptionOrder>("subscription_applied_orders", refunded.id, { refundedAt: new Date() }, "commerce");
  }

  // A first ledger entry may have extended a legacy period from before the ledger existed.
  const first = periods[0];
  const legacyEnd = first && +new Date(first.startsAt) > +new Date(first.paidAt)
    ? new Date(first.startsAt) : new Date(0);
  let expiresAt = refunded ? legacyEnd : new Date(0);
  let latest = { orderId: current.orderId, plan: current.plan };
  for (const period of periods) {
    if (period.id === order.id || period.refundedAt) continue;
    const paidAt = new Date(period.paidAt);
    expiresAt = subscriptionPeriodEnd(expiresAt > paidAt ? expiresAt : paidAt, period.plan);
    latest = { orderId: period.id, plan: period.plan };
  }
  await router.update<LearnerSubscription>("learner_subscriptions", studentId, { ...latest, expiresAt }, "commerce");
  const terms = await router.find<EnrollmentEntity>("enrollments", { studentId, paymentPlan: "SUBSCRIPTION" }, undefined, "commerce");
  for (const term of terms) {
    await router.update<EnrollmentEntity>("enrollments", term.id, { subscriptionAccessUntil: expiresAt }, "commerce");
  }
}

export async function activateLearnerSubscription(order: OrderEntity, enrollment: EnrollmentEntity, paidAt: Date) {
  if (!order.subscriptionPlan || order.subscriptionStudentId !== enrollment.studentId)
    throw Error("Subscription order does not match learner.");
  await lockLearnerSubscription(enrollment.studentId);
  const applied = await dbRouter.get("subscription_applied_orders", order.id, "commerce");
  if (applied) return;
  const existing = await getLearnerSubscription(enrollment.studentId);
  const start = existing && +new Date(existing.expiresAt) > +paidAt ? new Date(existing.expiresAt) : paidAt;
  const expiresAt = subscriptionPeriodEnd(start, order.subscriptionPlan);
  await dbRouter.upsert("subscription_applied_orders", {
    id: order.id, studentId: enrollment.studentId, plan: order.subscriptionPlan, paidAt, startsAt: start, expiresAt,
  }, "commerce");
  await dbRouter.upsert<LearnerSubscription>("learner_subscriptions", {
    id: enrollment.studentId, plan: order.subscriptionPlan, orderId: order.id, expiresAt,
  }, "commerce");
  const terms = await dbRouter.find<EnrollmentEntity>("enrollments", {
    studentId: enrollment.studentId, paymentPlan: "SUBSCRIPTION", status: "ENROLLED",
  }, undefined, "commerce");
  for (const term of [...terms.filter(row => row.id !== enrollment.id), enrollment]) {
    if (term.paymentPlan === "SUBSCRIPTION")
      await dbRouter.update<EnrollmentEntity>("enrollments", term.id, { subscriptionAccessUntil: expiresAt }, "commerce");
  }
}
