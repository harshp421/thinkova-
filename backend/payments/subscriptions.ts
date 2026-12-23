import { dbRouter } from "@backend/database/router/db-router";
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
export function lockLearnerSubscription(studentId: string) {
  return dbRouter.upsert("subscription_locks", { id: studentId, revision: crypto.randomUUID() }, "commerce");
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
