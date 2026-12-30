import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";

async function checkSpecimen(req: NextRequest, studentId: string | null) {
  const session = await getSessionFromRequest(req);
  if (session?.role !== "PARENT") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!studentId) return NextResponse.json({ error: "Select a learner." }, { status: 400 });

  const student = await dbManager.commerce.getStudentById(studentId);
  if (!student || student.parentUserId !== session.userId) {
    return NextResponse.json({ error: "Learner not found." }, { status: 404 });
  }

  return NextResponse.json({
    success: true,
    specimen: null,
    schoolName: student.schoolName ?? null,
    message: "No verified kit or lab station telemetry is available for this learner.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export function GET(req: NextRequest) {
  return checkSpecimen(req, req.nextUrl.searchParams.get("studentId"));
}

export async function POST(req: NextRequest) {
  const data = await req.json().catch(() => null);
  if (data?.action !== "run_diagnostics" || typeof data.studentId !== "string") {
    return NextResponse.json({ error: "Invalid device status request." }, { status: 400 });
  }
  return checkSpecimen(req, data.studentId);
}
