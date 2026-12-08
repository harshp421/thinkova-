import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth-session";
import { getMergedCourseCatalog, verifyTutorVideoAccess } from "@/lib/tutor-access";
import { createVideoUpload, verifyVideoUpload, videoUploadUrl } from "@/lib/video-uploads";
import { uploadToAzureBlob } from "@/lib/video-storage";
import { z } from "zod";
import {
  getAzureBlobConfig,
  storeLessonVideoFile,
  validateVideoUploadInput,
} from "@/lib/video-storage";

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
 * Accepts JSON metadata for direct Azure uploads, or multipart/form-data for existing callers.
 * Direct uploads become publishable after the completion endpoint verifies Azure properties.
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

    const azureConfig = getAzureBlobConfig();
    const backendTransfer = direct && parsed.data.transfer === "backend";
    const local = backendTransfer && !azureConfig && process.env.NODE_ENV !== "production";
    if (direct || azureConfig) {
      if ((!azureConfig && !local) || azureConfig?.isPublicContainer) {
        return NextResponse.json({ error: "Configure a private Azure Blob container to accept video uploads." }, { status: 503 });
      }
      const ticket = await createVideoUpload({
        ownerUserId: session.userId,
        courseId, weekNumber, batchId,
        originalFileName: fileName,
        sizeBytes,
        ext: validation.ext,
        contentType: validation.contentType,
      }, local);
      if (backendTransfer) {
        return NextResponse.json({
          success: true, videoId: ticket.upload.id, uploadId: ticket.upload.id,
          uploadUrl: `/api/tutor/videos/upload/${ticket.upload.id}`, method: "PUT",
          headers: { "Content-Type": validation.contentType }, expiresAt: ticket.upload.expiresAt,
        }, { headers: { "Cache-Control": "private, no-store" } });
      }
      if (fileEntry && azureConfig) {
        await uploadToAzureBlob(azureConfig, ticket.upload.blobName, Buffer.from(await fileEntry.arrayBuffer()), validation.contentType);
        await verifyVideoUpload(ticket.upload);
      }
      return NextResponse.json({
        success: true,
        uploadId: ticket.upload.id,
        uploadUrl: fileEntry ? undefined : ticket.uploadUrl,
        method: "PUT",
        headers: { "x-ms-blob-type": "BlockBlob", "Content-Type": validation.contentType },
        expiresAt: ticket.upload.expiresAt,
        videoUrl: videoUploadUrl(ticket.upload.id),
        storage: "azure_blob",
        filename: ticket.upload.blobName,
        contentType: validation.contentType,
        sizeBytes,
        azureConfigured: true,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({ error: "Azure Blob Storage must be configured for production uploads." }, { status: 503 });
    }
    const arrayBuffer = await fileEntry!.arrayBuffer();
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
