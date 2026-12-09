import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { getMergedCourseCatalog, verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { createVideoUpload } from "@backend/lib/video-uploads";
import { stageRecording } from "@backend/recordings/review";
import { z } from "zod";
import {
  getAzureBlobConfig,
  validateVideoUploadInput,
} from "@backend/lib/video-storage";

export const runtime = "nodejs";

const uploadRequest = z.object({
  courseId: z.string().trim().min(1).max(100),
  weekNumber: z.number().int().min(1).max(16),
  batchId: z.string().trim().min(1).max(100).optional(),
  fileName: z.string().min(1).max(255),
  contentType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
  transfer: z.literal("backend").optional(),
});

/**
 * POST /api/tutor/videos/upload
 * Reserves a private staging ticket or stages a multipart recording for review.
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

    let fileEntry: File | undefined;
    let metadata: unknown;
    const direct = req.headers.get("content-type")?.includes("application/json");
    try {
      if (direct) {
        metadata = await req.json();
      } else {
        const formData = await req.formData();
        const entry = formData.get("file");
        if (!entry || typeof entry === "string") {
          return NextResponse.json({ error: "Missing required video 'file' field." }, { status: 400 });
        }
        fileEntry = entry;
        metadata = {
          courseId: formData.get("courseId"),
          weekNumber: Number(formData.get("weekNumber") || 1),
          batchId: formData.get("batchId") || undefined,
          fileName: entry.name,
          contentType: entry.type,
          sizeBytes: entry.size,
        };
      }
    } catch {
      return NextResponse.json(
        { error: "Expected valid upload JSON or multipart/form-data containing a video file." },
        { status: 400 }
      );
    }

    const parsed = uploadRequest.safeParse(metadata);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid course, week, batch or video metadata." }, { status: 400 });
    }
    const { courseId, weekNumber, batchId, fileName, contentType, sizeBytes } = parsed.data;

    const authCheck = await verifyTutorVideoAccess(session, batchId);
    if (!authCheck.allowed) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
    }
    const courses = await getMergedCourseCatalog();
    if (!courses.some((course) => course.id === courseId)) {
      return NextResponse.json({ error: "Course not found." }, { status: 404 });
    }

    const validation = validateVideoUploadInput({
      fileName,
      mimeType: contentType,
      sizeBytes,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    if (!getAzureBlobConfig() || getAzureBlobConfig()?.isPublicContainer) {
      return NextResponse.json({ error: "Private Azure storage is unavailable." }, { status: 503 });
    }
    const { upload } = await createVideoUpload({
      ownerUserId: session.userId, courseId, weekNumber, batchId, originalFileName: fileName,
      sizeBytes, ext: validation.ext, contentType: validation.contentType,
    }, false, true);
    if (fileEntry) await stageRecording(upload, fileEntry.stream(), req.signal);
    return NextResponse.json({
      success: true, videoId: upload.id, uploadId: upload.id, method: "PUT",
      uploadUrl: `/api/tutor/videos/upload/${upload.id}`, headers: { "Content-Type": upload.contentType },
      status: fileEntry ? "PENDING_REVIEW" : "UPLOADING", expiresAt: upload.expiresAt,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to upload video";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
