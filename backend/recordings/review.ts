import {publishTracks} from "./adaptive";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { dbRouter } from "../database/client";
import type { MongoDatabaseDriver } from "../database/drivers/mongo-driver";
import type { CourseVideoEntity, VideoUploadEntity } from "../database/types";
import { getAzureVideoProperties, getLocalVideoDir } from "../lib/video-storage";
import { azureRecordingUrl, requireAzureVideoStorage, videoUploadUrl } from "../lib/video-uploads";
import { limitedBody } from "./store-video";
import { smallerMp4 } from "./compress";
import { probeRecording } from "./probe";
import { transferRecordingBlocks } from "./azure-blocks";
import { publications } from "./library";
import { writeWorkflow } from "../database/admin-dashboard";
import { DashboardError } from "../admin/access";
import { recordingChecklist, type RecordingReview } from "@shared/lib/recording-review";

export function recordingDriver() {
  const db = dbRouter.getDriverForDomain("schools");
  if (db.dialect !== "mongodb" || !("withDatabase" in db)) throw new Error("Recording upload requires MongoDB.");
  return db as MongoDatabaseDriver;
}

export function stagingPath(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid recording ID.");
  return path.join(process.env.VIDEO_REVIEW_DIR || path.join(getLocalVideoDir(), "..", "review"), id);
}

async function stageRecording(upload: VideoUploadEntity, body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  if (upload.status !== "UPLOADING") return upload.status;
  if (new Date(upload.expiresAt).getTime() <= Date.now()) throw new Error("Upload ticket expired.");
  const target = stagingPath(upload.id);
  const temp = target + "." + randomUUID();
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  try {
    await pipeline(limitedBody(body, upload.sizeBytes), createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal });
    const normalizeToMp4 = upload.contentType === "video/mp4" || upload.contentType === "video/quicktime";
    const candidate = normalizeToMp4
      ? await smallerMp4(temp, temp + ".mp4", signal, upload.contentType)
      : temp;
    try { await link(candidate, target); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    const storedSizeBytes = (await stat(target)).size;
    const normalizedContentType = normalizeToMp4 ? "video/mp4" : upload.contentType;
    const updated = await recordingDriver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOneAndUpdate(
      { id: upload.id, status: "UPLOADING" },
      { $set: { status: "STAGED", storedSizeBytes, ...(normalizedContentType !== upload.contentType ? { contentType: normalizedContentType } : {}) } },
      { returnDocument: "after" },
    ));
    if (updated) return updated.status;
    const current = await recordingDriver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOne({ id: upload.id }));
    if (!current) throw new Error("Recording unavailable.");
    if (current.status === "REJECTED" || current.status === "READY") await unlink(target).catch(() => undefined);
    return current.status;
  } finally {
    await Promise.all([temp, temp + ".mp4"].map(file => unlink(file).catch(() => undefined)));
  }
}

export async function publishRecording(upload: VideoUploadEntity, signal: AbortSignal, body?: ReadableStream<Uint8Array>, token?: string) {
  const { id } = upload;
  if (upload.status === "READY" || (upload.approvalRequired && upload.status === "PENDING_REVIEW")) return upload.status;
  const mongo = recordingDriver();
  if (upload.status === "UPLOADING" && body) {
    await stageRecording(upload, body, signal);
    const current = await mongo.withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOne({ id }));
    if (!current) throw new Error("Recording unavailable.");
    upload = current;
  }
  if (upload.status === "READY" || (upload.approvalRequired && upload.status === "PENDING_REVIEW")) return upload.status;
  // Previously staged files can be resumed by the owner without an approval action.
  const publishable: VideoUploadEntity["status"][] = ["STAGED", "PENDING_REVIEW", "APPROVED"];
  if (!publishable.includes(upload.status)) throw new Error("Recording is unavailable or the upload is incomplete.");
  const file = stagingPath(id);
  const config = requireAzureVideoStorage();
  if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) throw new Error("Recording storage configuration changed.");
  const sizeBytes = upload.storedSizeBytes ?? upload.sizeBytes;
  let properties = await getAzureVideoProperties(config, upload.blobName);
  if (!properties) {
    try {
      let lastAzureProgress = upload.job?.progress ?? 96;
      const onTransferProgress = token
        ? (fraction: number) => {
            const next = Math.min(99, Math.max(96, 96 + Math.floor(fraction * 3)));
            if (next <= lastAzureProgress) return;
            lastAzureProgress = next;
            void mongo.withDatabase(db =>
              db.collection<VideoUploadEntity>("video_uploads").updateOne(
                { id, "job.token": token, "job.state": "running", "job.leaseUntil": { $gt: new Date() } },
                { $max: { "job.progress": next } }
              )
            ).catch(() => undefined);
          }
        : undefined;
      await transferRecordingBlocks(config, upload.blobName, file, sizeBytes, upload.contentType, signal, onTransferProgress, token ? 3 : 1);
      properties = await getAzureVideoProperties(config, upload.blobName);
    } catch (error) {
      signal.throwIfAborted();
      const fileError = (error as NodeJS.ErrnoException | undefined)?.code;
      if (token && (["ENOENT", "EACCES", "EPERM", "ENOSPC", "EROFS"].includes(fileError ?? "") ||
        (error instanceof Error && error.message === "Staged file size mismatch."))) throw error;
      // A retry may race a successful commit or lose the commit response.
      properties = await getAzureVideoProperties(config, upload.blobName);
      if (!properties) throw new Error("Azure transfer was interrupted. Resume with the same recording ID.");
    }
  }
  if (!properties?.etag || properties.sizeBytes !== sizeBytes || properties.contentType !== upload.contentType) throw new Error("Azure verification failed.");
  const etag = properties.etag;
  const videoUrl = videoUploadUrl(id);
  const blobUrl = azureRecordingUrl(config, upload.blobName);
  // The private blob location is durable even if the worker stops before publication.
  await mongo.withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").updateOne(
    { id, status: { $in: publishable }, ...(token ? { "job.token": token, "job.leaseUntil": { $gt: new Date() } } : {}) },
    { $set: { blobUrl, videoUrl, etag }, $min: { uploadedAt: new Date() } },
  ));
  await publishTracks(config,upload,file+".source",signal);
  const metadata = await probeRecording(file, upload.contentType, signal);
  const verified = { ...upload, etag, videoUrl, blobUrl, ...(metadata ? { metadata } : {}) };
  if (upload.approvalRequired) {
    const staged = await mongo.withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").updateOne(
      { id, status: "STAGED", ...(token ? { "job.token": token, "job.leaseUntil": { $gt: new Date() } } : {}) },
      { $set: { status: "PENDING_REVIEW", etag, videoUrl, blobUrl, ...(metadata ? { metadata } : {}),
        ...(token ? { "job.state": "done" as const, "job.progress": 100 } : {}) } },
    ));
    if (!staged.modifiedCount) {
      const latest = await mongo.withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOne({ id }));
      if (latest?.status !== "PENDING_REVIEW") throw new Error("Recording stage changed. Reload the recording.");
    }
    await unlink(file).catch(err => { if (err.code !== "ENOENT") throw err; });
    return "PENDING_REVIEW";
  }
  await finalizeRecording(verified, token);
  await unlink(file).catch(err => { if (err.code !== "ENOENT") throw err; });
  return "READY";
}

async function finalizeRecording(upload: VideoUploadEntity, token?: string, review?: RecordingReview) {
  const mongo = recordingDriver();
  const { id, etag, blobUrl, metadata } = upload;
  const videoUrl = videoUploadUrl(id);
  if (!etag || !blobUrl) throw new DashboardError(409, "The verified Azure recording is unavailable.");
  if (upload.approvalRequired && (!review || !recordingChecklist.every(item => review.checks.includes(item.key))))
    throw new DashboardError(422, "Complete all five review checks before publishing.");
  await mongo.transaction(() => mongo.withDatabase(async (db, session) => {
    const now = new Date();
    if (upload.tutorId) {
      const tutor = await db.collection("tutors").findOne({ id: upload.tutorId, ...(upload.uploadedByAdmin?{}:{userId:upload.ownerUserId}), status: "ACTIVE" }, { session });
      const batches = await db.collection("batches").find({ tutorId: upload.tutorId,
        ...(upload.batchId ? { id: upload.batchId } : {}) }, { session }).project({ id: 1 }).toArray();
      const assignment = await db.collection("batch_course_assignments").findOne({
        batchId: { $in: batches.map(batch => batch.id) }, courseId: upload.courseId, status: "ACTIVE",
      }, { session });
      const course = await db.collection("courses").findOne({ id: upload.courseId, status: "ACTIVE" }, { session });
      if (!tutor || !assignment || !course) throw new Error("The tutor course assignment is no longer active.");
    }
    const uploads = db.collection<VideoUploadEntity>("video_uploads");
    const updated = await uploads.updateOne({ id,
      ...(review ? { status: "PENDING_REVIEW", etag, approvalRequired: true } : { status: { $in: ["STAGED", "PENDING_REVIEW", "APPROVED"] }, approvalRequired: { $ne: true } }),
      ...(token ? { "job.token": token, "job.leaseUntil": { $gt: now } } : {}) },
      { $set: { status: "READY", etag, videoUrl, blobUrl, completedAt: now, ...(metadata ? { metadata } : {}),
        ...(review ? { review: { ...review, reviewedAt: now }, reviewedAt: now, reviewedBy: review.reviewer } : {}),
        ...(token ? { "job.state": "done" as const, "job.progress": 100 } : {}) } }, { session });
    if (!updated.modifiedCount) {
      if (token) throw new Error("Recording worker lease expired.");
      if (review && !await uploads.findOne({ id, status: "READY", approvalRequired: true }, { session })) throw new DashboardError(409, "Recording review changed. Reload the recording.");
      return;
    }
    if (upload.replacesId) {
      const replaced = await uploads.updateOne({ id: upload.replacesId, status: "REJECTED", supersededBy: { $exists: false } },
        { $set: { supersededBy: id } }, { session });
      if (!replaced.modifiedCount) throw new DashboardError(409, "Another correction already replaced this recording.");
    }
    if (review) {
      await writeWorkflow(db, { id: randomUUID(), action: "RECORDING_APPROVED", targetId: id,
        actorUserId: review.reviewer!, occurredAt: now }, { session });
    }
    const { courseId, batchId, weekNumber } = upload;
    const videoId = batchId ? `vid_${courseId}_${batchId}_w${weekNumber}` : `vid_${courseId}_w${weekNumber}`;
    await db.collection<CourseVideoEntity & { _id: string }>("course_videos").updateOne(
      { id: videoId },
      {
        $set: {
          id: videoId,
          courseId,
          ...(batchId ? { batchId } : {}),
          weekNumber,
          title: upload.title || upload.originalFileName,
          ...(upload.description ? { notes: upload.description } : {}),
          videoUrl,
          updatedAt: now,
        },
        $setOnInsert: { _id: videoId, createdAt: now },
      },
      { upsert: true, session },
    );
    await publications(db).updateOne({ _id: id }, { $setOnInsert: {
      ...(upload.classId?{classId:upload.classId}:{}), uploadedBy:upload.ownerUserId,
      tutorId: upload.tutorId || upload.ownerUserId, tutorName: upload.tutorName || "ThinkOva tutor",
      courseId, courseTitle: upload.courseTitle || courseId, ...(batchId ? { batchId } : {}),
      weekNumber, title: upload.title || upload.originalFileName, ...(upload.description ? { description: upload.description } : {}), videoUrl,
      ...(metadata ? { metadata } : {}), publishedAt: now,
    } }, { upsert: true, session });
  }));
}

export async function decideRecording(id: string, actor: string, action: "approve" | "changes", checks: RecordingReview["checks"], note: string) {
  const mongo = recordingDriver();
  const upload = await mongo.withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOne({ id, approvalRequired: true }));
  if (!upload) throw new DashboardError(404, "Recording review unavailable.");
  if (action === "approve" && upload.status === "READY") return { success: true, status: "READY" };
  if (action === "changes" && upload.status === "REJECTED") return { success: true, status: "REJECTED" };
  if (upload.status !== "PENDING_REVIEW") throw new DashboardError(409, "Recording is still processing or has already been reviewed.");
  if (action === "approve") {
    if (!recordingChecklist.every(item => checks.includes(item.key))) throw new DashboardError(422, "Complete all five review checks before publishing.");
    const config = requireAzureVideoStorage();
    if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) throw new DashboardError(409, "Recording storage changed.");
    const properties = await getAzureVideoProperties(config, upload.blobName);
    if (!properties || properties.etag !== upload.etag || properties.sizeBytes !== (upload.storedSizeBytes ?? upload.sizeBytes)
      || properties.contentType !== upload.contentType || !upload.metadata) throw new DashboardError(409, "The verified Azure recording changed or is unavailable.");
    await finalizeRecording(upload, undefined, { checks, note, reviewer: actor });
    return { success: true, status: "READY" };
  }
  if (!note.trim()) throw new DashboardError(422, "Explain what the tutor needs to change.");
  await mongo.transaction(() => mongo.withDatabase(async (db, session) => {
    const now = new Date();
    const changed = await db.collection<VideoUploadEntity>("video_uploads").updateOne({ id, status: "PENDING_REVIEW", approvalRequired: true },
      { $set: { status: "REJECTED", review: { checks, note, reviewer: actor, reviewedAt: now }, reviewedAt: now, reviewedBy: actor } }, { session });
    if (!changed.modifiedCount) throw new DashboardError(409, "Recording review changed. Reload the recording.");
    await writeWorkflow(db, { id: randomUUID(), action: "RECORDING_CHANGES_REQUESTED", targetId: id,
      actorUserId: actor, occurredAt: now }, { session });
  }));
  return { success: true, status: "REJECTED" };
}

export function stagedPreview(upload: VideoUploadEntity) {
  return new NextResponse(Readable.toWeb(createReadStream(stagingPath(upload.id))) as ReadableStream, {
    headers: {
      "Content-Type": upload.contentType,
      "Content-Length": String(upload.storedSizeBytes ?? upload.sizeBytes),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
