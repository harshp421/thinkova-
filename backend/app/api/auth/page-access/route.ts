import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  return NextResponse.json(session ? { role: session.role } : {}, {
    status: session ? 200 : 401,
    headers: { "Cache-Control": "private, no-store" },
  });
}
