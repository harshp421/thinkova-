import { isSubscriptionPlan, type SubscriptionPlan } from "@shared/lib/subscription-pricing";
export type EnrollmentPlan = SubscriptionPlan;

export function readEnrollmentPlan(params: Pick<URLSearchParams, "get">): EnrollmentPlan | null {
  const value = params.get("enrolPlan") ?? params.get("plan");
  return isSubscriptionPlan(value) ? value : null;
}

export function enrollmentLink(courseId: string, enrolPlan: EnrollmentPlan, anchor: string) {
  return window.location.pathname + "?" + new URLSearchParams({ courseId, enrolPlan }) + "#" + anchor;
}
