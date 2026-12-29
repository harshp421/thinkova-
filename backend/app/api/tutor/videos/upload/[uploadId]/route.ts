import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { verifyVideoUpload, videoUploadUrl } from "@backend/lib/video-uploads";
import { publishRecording, stagedPreview } from "@backend/recordings/review";
import { storeVideoStream } from "@backend/recordings/store-video";
import { recordingFailure } from "@backend/recordings/job-failure";
import { queueSourceUpload, receiveSourceChunk } from "@backend/recordings/source-chunks";
import { applyVideoCors, checkVideoApiCors } from "@backend/lib/video-api-cors";

export const runtime = "nodejs";

type Context = { params: Promise<{ uploadId: string }> };

async function handle(req: NextRequest, { params }: Context) {
  const session = await getSessionFromRequest(req);
  if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (!["SUPER_ADMIN", "TUTOR"].includes(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { uploadId } = await params;
  const upload = await dbManager.schools.getVideoUpload(uploadId);
  if (!upload) {
    return NextResponse.json({ error: "Upload unavailable" }, { status: 404 });
  }
  if (session.role === "TUTOR" && (!upload.approvalRequired || !upload.replacesId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (session.role === "TUTOR" && upload.ownerUserId !== session.userId)
    return NextResponse.json({ error: "Upload unavailable" }, { status: 404 });
  const access = await verifyTutorVideoAccess(session, upload.batchId);
  if (!access.allowed) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    if (upload.status === "EXPIRED" || upload.status === "DELETED" || upload.status === "DELETING") return NextResponse.json({ error: "Upload ticket expired or deleted." }, { status: 410 });
    if (upload.status === "UNPUBLISHED") return NextResponse.json({ error: "Recording unavailable." }, { status: 404 });
    if (upload.approvalRequired && ["PENDING_REVIEW", "REJECTED"].includes(upload.status)) {
      if (req.method === "GET" && !req.nextUrl.searchParams.has("status") && session.role === "SUPER_ADMIN")
        return new NextResponse(null, { status: 307, headers: { Location: videoUploadUrl(upload.id), "Cache-Control": "private, no-store" } });
      if (req.method === "PUT") return NextResponse.json({ error: "Recording is closed for uploads." }, { status: 409 });
      return NextResponse.json({ success: true, videoId: upload.id, status: upload.status, progress: 100,
        chunkSize: upload.chunkSize, chunks: upload.chunks || {}, sourceIdentity: upload.sourceIdentity },
      { headers: { "Cache-Control": "private, no-store" } });
    }
    if (upload.chunkSize && (req.method !== "GET" || req.nextUrl.searchParams.has("status"))) {
      if (!upload.job && upload.status !== "READY" && Date.now() >= new Date(upload.expiresAt).getTime()) {
        return NextResponse.json({ error: "Upload ticket expired." }, { status: 410 });
      }
      if (req.method === "PUT") {
        const chunk = req.nextUrl.searchParams.get("chunk");
        await receiveSourceChunk(upload, chunk !== null && /^\d+$/.test(chunk) ? Number(chunk) : NaN,
          req.headers.get("x-chunk-sha256") ?? "", req);
        return NextResponse.json({ success: true });
      }
      const current = req.method === "POST" && upload.status !== "READY" ? await queueSourceUpload(upload) : upload;
      const finished = ["READY", "PENDING_REVIEW", "REJECTED"].includes(current.status);
      const status = finished ? current.status : current.job?.state ?? "UPLOADING";
      return NextResponse.json({
        success: true, videoId: current.id, status, progress: finished ? 100 : current.job?.progress ?? 0,
        phase: current.job?.phase,
        chunkSize: current.chunkSize, chunks: current.chunks ?? {}, sourceIdentity: current.sourceIdentity,
        error: recordingFailure(current),
        videoUrl: status === "READY" ? videoUploadUrl(current.id) : undefined,
      }, { status: req.method === "POST" && !finished ? 202 : 200, headers: { "Cache-Control": "private, no-store" } });
    }
    if (req.method === "GET") {
      if (upload.reviewRequired && ["STAGED", "PENDING_REVIEW", "APPROVED"].includes(upload.status)) return stagedPreview(upload);
      if (upload.status === "READY" && upload.storage === "azure_blob") {
        return new NextResponse(null, {
          status: 307,
          headers: { Location: videoUploadUrl(upload.id), "Cache-Control": "private, no-store" },
        });
      }
      return NextResponse.json({ error: "Recording unavailable." }, { status: 404 });
    }
    const requestContentType = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (req.method === "PUT" && (!req.body || requestContentType !== upload.contentType ||
      (req.headers.has("content-length") && Number(req.headers.get("content-length")) !== upload.sizeBytes))) {
      return NextResponse.json({ error: "File length or content type differs from the upload request." }, { status: 400 });
    }
    if (upload.reviewRequired) {
      const status = await publishRecording(upload, req.signal, req.method === "PUT" ? req.body! : undefined);
      return NextResponse.json({ success: true, uploadId, videoId: uploadId, status,
        videoUrl: videoUploadUrl(uploadId), storage: upload.storage });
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
    const current = upload.reviewRequired ? await dbManager.schools.getVideoUpload(uploadId).catch(() => null) : null;
    const resumable = current && ["STAGED", "PENDING_REVIEW", "APPROVED", "READY"].includes(current.status);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Video verification failed", resumable: Boolean(resumable) }, { status: 409 });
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
