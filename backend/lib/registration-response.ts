import { NextResponse } from "next/server";

const codes: Record<number, string> = {
  400: "BAD_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND",
  409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE", 415: "UNSUPPORTED_MEDIA_TYPE",
  422: "VALIDATION_ERROR", 429: "RATE_LIMITED", 503: "SERVICE_UNAVAILABLE",
};

// Keep existing top-level fields for older clients during the rollout.
export function registrationResponse(data: Record<string, unknown>, init: ResponseInit = {}) {
  const status = init.status ?? 200;
  const ok = status >= 200 && status < 300;
  const error = ok ? null : data.error ?? data.message ?? "Request failed.";
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return NextResponse.json({
    ...data, ok, success: ok, status: ok ? "success" : "error",
    code: data.code ?? (ok ? "OK" : codes[status] ?? "SERVER_ERROR"),
    error, message: data.message ?? error, issues: data.issues ?? {},
  }, { ...init, headers });
}
