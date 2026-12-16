import type { NextRequest } from "next/server";
import { updateTutorClass } from "@backend/lib/tutor-class-sessions";

export const runtime = "nodejs";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ classId: string }> }) {
  return updateTutorClass(req, (await params).classId);
}
