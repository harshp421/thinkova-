import { browserUUID } from "./browser-uuid";

// Other tabs only need a distinct storage value to trigger a session refresh.
export function notifySessionChange() {
  try {
    localStorage.setItem("thinkova_session_change", browserUUID());
  } catch {
    // Blocked storage must not interrupt sign-in or sign-out.
  }
}
