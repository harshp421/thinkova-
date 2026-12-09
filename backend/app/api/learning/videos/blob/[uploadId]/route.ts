import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { generateBlobSas } from "@backend/lib/video-storage";
import { requireAzureVideoStorage, videoUploadUrl } from "@backend/lib/video-uploads";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ uploadId: string }> }) {
  const session = await getSessionFromRequest(req);
  if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  const { uploadId } = await params;
  const upload = await dbManager.schools.getVideoUpload(uploadId);
  if (!upload || upload.status !== "READY") {
    return NextResponse.json({ error: "Video unavailable" }, { status: 404 });
  }
  let allowed = session.role === "SUPER_ADMIN";
  if (session.role === "TUTOR" && session.userId === upload.ownerUserId) {
    allowed = (await verifyTutorVideoAccess(session, upload.batchId)).allowed;
  }
  if (session.role === "PARENT") {
    const students = await dbManager.commerce.getStudentsByParentId(session.userId);
    for (const student of students) {
      const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(student.id);
      for (const enrollment of enrollments) {
        if (enrollment.status !== "ENROLLED" || enrollment.courseId !== upload.courseId) continue;
        if (upload.batchId && upload.batchId !== enrollment.cohortBatchId) continue;
        const published = await dbManager.schools.getCourseVideoByWeek(upload.courseId, upload.weekNumber, enrollment.cohortBatchId);
        if (published?.videoUrl === videoUploadUrl(uploadId)) allowed = true;
      }
    }
  }
  if (!allowed) return NextResponse.json({ error: "Video unavailable" }, { status: 404 });
  try {
    const config = requireAzureVideoStorage();
    if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) {
      return NextResponse.json({ error: "Video storage configuration has changed" }, { status: 503 });
    }
    const response = NextResponse.redirect(generateBlobSas(config, upload.blobName), 307);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch {
    return NextResponse.json({ error: "Video storage is unavailable" }, { status: 503 });
  }
}
