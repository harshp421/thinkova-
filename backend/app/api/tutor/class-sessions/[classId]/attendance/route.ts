import type { NextRequest } from "next/server";
import { tutorAttendance } from "@backend/lib/tutor-class-sessions";

export const runtime = "nodejs";

async function handle(req: NextRequest, context: { params: Promise<{ classId: string }> }) {
  return tutorAttendance(req, (await context.params).classId);
}

export const GET = handle;
export const PATCH = handle;
