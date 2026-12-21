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
    if (problem.status === 503) {
      // Report the database failure category without logging invite codes, passwords or connection strings.
      console.error("[Tutor invitation activation] Storage unavailable", {
        name: e instanceof Error ? e.name : "UnknownError",
        code: e instanceof Error && "code" in e ? e.code : undefined,
        reason: e instanceof DashboardError ? e.message : undefined,
      });
      if (process.env.NODE_ENV === "development" && e instanceof Error && "code" in e && e.code === 13) {
        return NextResponse.json({ error: "Tutor activation requires the commerce MongoDB account to have access to the schools and admin databases." }, { status: 503, headers });
      }
    }
    return NextResponse.json({ error: problem.message }, { status: problem.status, headers });
  }
}
