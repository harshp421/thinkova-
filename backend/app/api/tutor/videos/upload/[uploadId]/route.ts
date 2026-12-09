import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { verifyVideoUpload, videoUploadUrl } from "@backend/lib/video-uploads";
import { stageRecording, stagedPreview } from "@backend/recordings/review";
import { storeVideoStream } from "@backend/recordings/store-video";
import { applyVideoCors, checkVideoApiCors } from "@backend/lib/video-api-cors";

export const runtime = "nodejs";

type Context = { params: Promise<{ uploadId: string }> };

async function handle(req: NextRequest, { params }: Context) {
  const session = await getSessionFromRequest(req);
  if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { uploadId } = await params;
  const upload = await dbManager.schools.getVideoUpload(uploadId);
  if (!upload || (upload.ownerUserId !== session.userId && session.role !== "SUPER_ADMIN")) {
    return NextResponse.json({ error: "Upload unavailable" }, { status: 404 });
  }
  const access = await verifyTutorVideoAccess(session, upload.batchId);
  if (!access.allowed) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    if (req.method === "GET") {
      if (upload.reviewRequired && ["PENDING_REVIEW", "APPROVED"].includes(upload.status)) return stagedPreview(upload);
      if (upload.status === "READY" && upload.storage === "azure_blob") {
        return new NextResponse(null, {
          status: 307,
          headers: { Location: videoUploadUrl(upload.id), "Cache-Control": "private, no-store" },
        });
      }
      return NextResponse.json({ error: "Recording unavailable." }, { status: 404 });
    }
    if (req.method === "PUT" && (!req.body || req.headers.get("content-type") !== upload.contentType ||
      (req.headers.has("content-length") && Number(req.headers.get("content-length")) !== upload.sizeBytes))) {
      return NextResponse.json({ error: "File length or content type differs from the upload request." }, { status: 400 });
    }
    if (upload.reviewRequired) {
      const status = req.method === "PUT" ? await stageRecording(upload, req.body!, req.signal) : upload.status;
      if (status === "UPLOADING") return NextResponse.json({ error: "Transfer incomplete." }, { status: 409 });
      return NextResponse.json({ success: true, uploadId, videoId: uploadId, status });
    }
    if (req.method === "POST" && upload.storage === "local_disk" && upload.status !== "READY") {
      return NextResponse.json({ error: "Video transfer is incomplete." }, { status: 409 });
    }
    const ready = req.method === "PUT" ? await storeVideoStream(upload, req.body!, req.signal) : await verifyVideoUpload(upload);
    return NextResponse.json({
      success: true,
      uploadId, videoId: uploadId,
      status: ready.status,
      videoUrl: ready.storage === "local_disk" ? `/api/learning/videos/stream/${ready.blobName}` : videoUploadUrl(uploadId),
      storage: ready.storage ?? "azure_blob",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Video verification failed" }, { status: 409 });
  }
}

async function uploadRequest(req: NextRequest, context: Context) {
  const cors = checkVideoApiCors(req);
  if (cors.response) return cors.response;
  return applyVideoCors(await handle(req, context), cors.origin);
}

export const GET = uploadRequest;
export const POST = uploadRequest;
export const PUT = uploadRequest;
export function OPTIONS(req: NextRequest) {
  return checkVideoApiCors(req).response;
}
