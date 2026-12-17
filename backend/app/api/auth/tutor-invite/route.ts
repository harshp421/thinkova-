import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { DashboardError, readBody } from "@backend/admin/access";
import { activateInvitation } from "@backend/lib/tutor-registration";

export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  try {
    await activateInvitation(await readBody(req));
    return NextResponse.json({ success: true }, { status: 201, headers });
  } catch (e) {
    const problem =
      e instanceof DashboardError
        ? e
        : e instanceof z.ZodError
          ? new DashboardError(400, "Check the invitation, email and profile fields.")
          : e instanceof Error && "code" in e && e.code === 11000
            ? new DashboardError(409, "Account already exists.")
            : new DashboardError(503, "Activation unavailable. Please retry.");
    return NextResponse.json({ error: problem.message }, { status: problem.status, headers });
  }
}
