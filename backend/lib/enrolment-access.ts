import { indiaDay, type Pause } from "@shared/lib/admin-learners";
type Access = { pause?: Pause; paymentPlan?: string; subscriptionAccessUntil?: Date };
export function hasSubscriptionAccess(enrollment: Access, now = Date.now()) {
  return enrollment.paymentPlan !== "SUBSCRIPTION" ||
    (!!enrollment.subscriptionAccessUntil && +new Date(enrollment.subscriptionAccessUntil) > now);
}
export function paused(e: Access) {
  return !!e.pause && e.pause.from <= indiaDay();
}
export function allowsLive(e: Access) {
  return hasSubscriptionAccess(e) && (!paused(e) || !e.pause?.holdLive);
}
export function allowsReplay(e: Access) {
  return hasSubscriptionAccess(e) && (!paused(e) || !!e.pause?.keepRecordings);
}
export const activeSeat = () => ({ $or: [{ pause: null }, { "pause.from": { $gt: indiaDay() } }] });

export const activePaidSeat = () => ({ $and: [
  activeSeat(),
  { $or: [{ paymentPlan: { $ne: "SUBSCRIPTION" } }, { subscriptionAccessUntil: { $gt: new Date() } }] },
] });
