import { dbManager,dbRouter } from "@backend/database/client";
import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { createVideoUpload, videoUploadUrl } from "@backend/lib/video-uploads";
import { publishRecording } from "@backend/recordings/review";
import { checkSharedStagingVolume, usesSeparateRecordingWorker } from "@backend/recordings/staging-volume";
import {database} from "@backend/admin/access";
import {tutorDashboardDb} from "@backend/database/tutor-dashboard";
import { z } from "zod";
import {
  getAzureBlobConfig,
  MAX_RESUMABLE_VIDEO_BYTES,
  VIDEO_SOURCE_CHUNK_BYTES,
  validateVideoUploadInput,
} from "@backend/lib/video-storage";

export const runtime = "nodejs";

const uploadRequest = z.object({
  classId:z.string().uuid().optional(),
  courseId: z.string().trim().min(1).max(100),
  weekNumber: z.number().int().min(1).max(16),
  batchId: z.string().trim().min(1).max(100).optional(),
  fileName: z.string().min(1).max(255),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(1500).optional(),
  approvalRequired: z.boolean().optional(),
  replacesId: z.string().uuid().optional(),
  contentType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
  transfer: z.enum(["backend", "chunks"]).optional(),
  sourceIdentity: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

/**
 * POST /api/tutor/videos/upload
 * Reserves a private staging ticket or publishes a multipart recording.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    if (session.role !== "SUPER_ADMIN" && session.role !== "TUTOR") {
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
          classId: formData.get("classId")||undefined,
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
    const chunked = parsed.data.transfer === "chunks";
    if (chunked && !parsed.data.sourceIdentity) {
      return NextResponse.json({ error: "Source identity is required for resumable uploads." }, { status: 400 });
    }

    const authCheck = await verifyTutorVideoAccess(session, batchId);
    if (!authCheck.allowed) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
    }
    const course = await dbManager.schools.getCourseById(courseId);
    if (!course || course.status !== "ACTIVE") {
      return NextResponse.json({ error: "Course not found." }, { status: 404 });
    }
    const {classId}=parsed.data;
    const batch=batchId?await dbManager.schools.getBatch(batchId):null;
    const tutor=batch?.tutorId?await dbManager.schools.getTutor(batch.tutorId):null;
    const replacement = parsed.data.replacesId ? await dbManager.schools.getVideoUpload(parsed.data.replacesId) : null;
    if (parsed.data.replacesId && (!replacement || replacement.status !== "REJECTED" || replacement.supersededBy ||
      replacement.courseId !== courseId || replacement.batchId !== batchId || replacement.classId !== classId ||
      replacement.weekNumber !== weekNumber || replacement.tutorId !== tutor?.id))
      return NextResponse.json({ error: "The requested recording revision is unavailable." }, { status: 409 });
    if (session.role === "TUTOR" && (!replacement || !tutor || tutor.userId !== session.userId))
      return NextResponse.json({ error: "A requested recording correction is required." }, { status: 403 });
    if(batchId&&(!tutor||tutor.status!=="ACTIVE"||!(await dbRouter.find("batch_course_assignments",{batchId,courseId,status:"ACTIVE"},{limit:1},"schools")).length))
      return NextResponse.json({error:"Check the active course assignment."},{status:403});
    if(classId&&(!batchId||!tutor||!await database("schools").withDatabase(db=>tutorDashboardDb(db).collection("class_sessions").findOne({id:classId,batchId,courseId,weekNumber,tutorId:tutor.id,status:"COMPLETED"}))))
      return NextResponse.json({error:"Select a completed class for this course and batch."},{status:403});
    const validation = validateVideoUploadInput({
      fileName,
      mimeType: contentType,
      sizeBytes,
      maxBytes: chunked ? MAX_RESUMABLE_VIDEO_BYTES : undefined,
    });
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    if ((chunked || session.role === "TUTOR") && usesSeparateRecordingWorker()) {
      try {
        await checkSharedStagingVolume();
      } catch (error) {
        return NextResponse.json({ error: (error as Error).message }, { status: 503 });
      }
    }

    if (!getAzureBlobConfig() || getAzureBlobConfig()?.isPublicContainer) {
      return NextResponse.json({ error: "Private Azure storage is unavailable." }, { status: 503 });
    }
    const { upload } = await createVideoUpload({
      classId,uploadedByAdmin:session.role === "SUPER_ADMIN",ownerUserId: session.userId, courseId, weekNumber, batchId, originalFileName: fileName,
      title: parsed.data.title, description: parsed.data.description,
      approvalRequired: session.role === "TUTOR", replacesId: replacement?.id,
      sizeBytes, ext: chunked || validation.ext === ".mov" ? ".mp4" : validation.ext, contentType: validation.contentType,
      tutorId: tutor?.id, tutorName: tutor?.fullName || session.fullName, courseTitle: course.title,
      ...(chunked ? { chunkSize: VIDEO_SOURCE_CHUNK_BYTES, sourceIdentity: parsed.data.sourceIdentity } : {}),
    }, false, true);
    const status = fileEntry ? await publishRecording(upload, req.signal, fileEntry.stream()) : "UPLOADING";
    return NextResponse.json({
      success: true, videoId: upload.id, uploadId: upload.id, method: "PUT",
      uploadUrl: `/api/tutor/videos/upload/${upload.id}`, headers: { "Content-Type": upload.contentType },
      status, expiresAt: upload.expiresAt,
      ...(upload.chunkSize ? { chunkSize: upload.chunkSize } : {}),
      ...(fileEntry ? { ...(status === "READY" ? { videoUrl: videoUploadUrl(upload.id) } : {}), storage: upload.storage } : {}),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to upload video";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
