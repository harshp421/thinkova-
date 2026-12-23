import { indiaDay, type Pause } from "@shared/lib/admin-learners";
type Access = { pause?: Pause };
export function paused(e: Access) {
  return !!e.pause && e.pause.from <= indiaDay();
}
export function allowsLive(e: Access) {
  return !paused(e) || !e.pause?.holdLive;
}
export function allowsReplay(e: Access) {
  return !paused(e) || !!e.pause?.keepRecordings;
}
export const activeSeat = () => ({ $or: [{ pause: null }, { "pause.from": { $gt: indiaDay() } }] });
