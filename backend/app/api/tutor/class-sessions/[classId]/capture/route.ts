import type { NextRequest } from "next/server";
import { listTutorCaptures, reportTutorCapture } from "@backend/lib/tutor-class-sessions";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ classId: string }> }) {
  return listTutorCaptures(req, (await params).classId);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ classId: string }> }) {
  return reportTutorCapture(req, (await params).classId);
}
