import { requireStudentAccess } from "@backend/lib/student-access";
import { studentCertificate } from "@backend/lib/student-certificate";
import { NextRequest, NextResponse } from "next/server";

const headers = { "Cache-Control": "private, no-store" };

async function status(req: NextRequest, studentId: string, courseId?: string, action = "verify") {
  const denied = await requireStudentAccess(req, studentId);
  if (denied) return denied;
  const summary = await studentCertificate(studentId, courseId);
  if (!summary) return NextResponse.json({ error: "Course unavailable." }, { status: 404, headers });
  const certificate = summary.certificate;
  if (action === "claim" && !certificate.isUnlocked) {
    return NextResponse.json({ error: "Thinkova has not issued this certificate." }, { status: 409, headers });
  }
  return NextResponse.json({
    success: true, studentId, courseId: summary.courseId, certificate, summary, badges: summary.badges, skills: summary.skills,
    isEligible: summary.totalLevels > 0 && summary.levelsDone >= summary.totalLevels,
    verificationCode: certificate.certificateCode,
    downloadUrl: certificate.isUnlocked ? "/api/learning/certificates/download?" + new URLSearchParams({ studentId, courseId: summary.courseId }) : null,
  }, { headers });
}

export async function GET(req: NextRequest) {
  try {
    return await status(req, req.nextUrl.searchParams.get("studentId") || "", req.nextUrl.searchParams.get("courseId") || undefined);
  } catch {
    return NextResponse.json({ error: "Certificate information is temporarily unavailable." }, { status: 503, headers });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = body?.action ?? "verify";
    if (action !== "verify" && action !== "claim") {
      return NextResponse.json({ error: "Unsupported certificate action." }, { status: 400, headers });
    }
    return await status(req, String(body?.studentId || "").trim(), typeof body?.courseId === "string" ? body.courseId.trim() : undefined, action);
  } catch (error) {
    return NextResponse.json({ error: error instanceof SyntaxError ? "Invalid request." : "Certificate information is temporarily unavailable." },
      { status: error instanceof SyntaxError ? 400 : 503, headers });
  }
}
