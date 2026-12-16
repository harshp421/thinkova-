import { NextResponse } from "next/server";

export function authFailure(error: unknown) {
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  return NextResponse.json(
    { error: "Authentication service temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "10" } }
  );
}
