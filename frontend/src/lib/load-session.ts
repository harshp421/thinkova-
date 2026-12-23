const transientStatuses = new Set([502, 503, 504]);
const roles = new Set(["PARENT", "TUTOR", "SUPER_ADMIN", "SCHOOL_ADMIN"]);

export async function loadSession(signal: AbortSignal) {
  async function request(timeout: number) {
    return fetch("/api/auth/me", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
  }

  let response: Response | undefined;
  try {
    response = await request(5000);
  } catch {
    signal.throwIfAborted();
  }
  if (!response || transientStatuses.has(response.status)) {
    if (response?.body) void response.body.cancel().catch(() => {});
    signal.throwIfAborted();
    response = await request(10000);
  }
  if (response.status === 401) return null;
  if (!response.ok) throw Error("Session service unavailable.");
  const data = await response.json();
  if (data?.authenticated !== true || typeof data.user?.id !== "string" ||
      !data.user.id || !roles.has(data.user.role) || !Array.isArray(data.students)) {
    throw Error("Invalid session service response.");
  }
  return data;
}
