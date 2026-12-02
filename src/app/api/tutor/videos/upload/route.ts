import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth-session";
import { verifyTutorVideoAccess } from "@/lib/tutor-access";
import {
  getAzureBlobConfig,
  storeLessonVideoFile,
  validateVideoUploadInput,
} from "@/lib/video-storage";

export const runtime = "nodejs";

/**
 * POST /api/tutor/videos/upload
 * Accepts a video file via multipart/form-data from an authenticated TUTOR or SUPER_ADMIN,
 * uploads it to Azure Blob Storage (when configured) or persistent local/VM disk storage,
 * and returns a streamable videoUrl ready to be published to students.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Expected multipart/form-data upload containing a video file." },
        { status: 400 }
      );
    }

    const fileEntry = formData.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      return NextResponse.json({ error: "Missing required video 'file' field." }, { status: 400 });
    }

    const courseId = String(formData.get("courseId") || "").trim();
    const weekNumber = Number(formData.get("weekNumber") || 1);
    const batchIdRaw = formData.get("batchId");
    const batchId = batchIdRaw ? String(batchIdRaw).trim() : undefined;

    if (!courseId) {
      return NextResponse.json({ error: "Missing required 'courseId' field." }, { status: 400 });
    }
    if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > 16) {
      return NextResponse.json({ error: "Invalid 'weekNumber'. Expected 1 to 16." }, { status: 400 });
    }

    const authCheck = await verifyTutorVideoAccess(session, batchId);
    if (!authCheck.allowed) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
    }

    const validation = validateVideoUploadInput({
      fileName: fileEntry.name || "lesson.mp4",
      mimeType: fileEntry.type,
      sizeBytes: fileEntry.size,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const arrayBuffer = await fileEntry.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const stored = await storeLessonVideoFile({
      buffer,
      courseId,
      weekNumber,
      ext: validation.ext,
      contentType: validation.contentType,
    });

    return NextResponse.json({
      success: true,
      ...stored,
      azureConfigured: Boolean(getAzureBlobConfig()),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to upload video";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
