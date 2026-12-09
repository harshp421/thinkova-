import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { dbRouter } from "../database/client";
import type { MongoDatabaseDriver } from "../database/drivers/mongo-driver";
import type { VideoUploadEntity } from "../database/types";
import { generateBlobSas, getAzureVideoProperties, getLocalVideoDir } from "../lib/video-storage";
import { requireAzureVideoStorage, videoUploadUrl } from "../lib/video-uploads";
import { limitedBody } from "./store-video";
import { smallerMp4 } from "./compress";

function driver() {
  const db = dbRouter.getDriverForDomain("schools");
  if (db.dialect !== "mongodb" || !("withDatabase" in db)) throw new Error("Recording review requires MongoDB.");
  return db as MongoDatabaseDriver;
}

export function stagingPath(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid recording ID.");
  return path.join(process.env.VIDEO_REVIEW_DIR || path.join(getLocalVideoDir(), "..", "review"), id);
}

export async function stageRecording(upload: VideoUploadEntity, body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  if (upload.status !== "UPLOADING") return upload.status;
  if (new Date(upload.expiresAt).getTime() <= Date.now()) throw new Error("Upload ticket expired.");
  const target = stagingPath(upload.id);
  const temp = target + "." + randomUUID();
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  try {
    await pipeline(limitedBody(body, upload.sizeBytes), createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal });
    const candidate = upload.contentType === "video/mp4" ? await smallerMp4(temp, temp + ".mp4", signal) : temp;
    try { await link(candidate, target); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
    const storedSizeBytes = (await stat(target)).size;
    const updated = await driver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOneAndUpdate(
      { id: upload.id, status: "UPLOADING" }, { $set: { status: "PENDING_REVIEW", storedSizeBytes } }, { returnDocument: "after" },
    ));
    if (updated) return updated.status;
    const current = await driver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads").findOne({ id: upload.id }));
    if (!current) throw new Error("Recording unavailable.");
    if (current.status === "REJECTED" || current.status === "READY") await unlink(target).catch(() => undefined);
    return current.status;
  } finally {
    await Promise.all([temp, temp + ".mp4"].map(file => unlink(file).catch(() => undefined)));
  }
}

export function reviewQueue() {
  return driver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads")
    .find({ reviewRequired: true, status: { $in: ["PENDING_REVIEW", "APPROVED"] } })
    .project({ _id: 0, id: 1, originalFileName: 1, courseId: 1, batchId: 1, weekNumber: 1, status: 1 })
    .sort({ createdAt: 1 }).limit(100).toArray());
}

export async function decideRecording(id: string, reviewer: string, approve: boolean) {
  const file = stagingPath(id);
  const next = approve ? "APPROVED" : "REJECTED";
  const mongo = driver();
  const upload = await mongo.withDatabase(async db => {
    const rows = db.collection<VideoUploadEntity>("video_uploads");
    return await rows.findOneAndUpdate({ id, reviewRequired: true, status: "PENDING_REVIEW" },
      { $set: { status: next, reviewedBy: reviewer, reviewedAt: new Date() } }, { returnDocument: "after" })
      ?? await rows.findOne({ id, reviewRequired: true });
  });
  if (!upload) throw new Error("Recording unavailable.");
  if (approve && upload.status === "READY") return "READY";
  if (upload.status !== next) throw new Error("Recording already has a different review decision.");
  if (!approve) {
    await unlink(file).catch(err => { if (err.code !== "ENOENT") throw err; });
    return next;
  }
  const config = requireAzureVideoStorage();
  if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) throw new Error("Recording storage configuration changed.");
  const sizeBytes = upload.storedSizeBytes ?? upload.sizeBytes;
  let properties = await getAzureVideoProperties(config, upload.blobName);
  if (!properties) {
    if ((await stat(file)).size !== sizeBytes) throw new Error("Staged file size mismatch.");
    const url = generateBlobSas(config, upload.blobName, "c", new Date(Date.now() + 30 * 60000));
    const body = createReadStream(file);
    try {
      const response = await fetch(url, { method: "PUT", duplex: "half", redirect: "error", body,
        headers: { "Content-Length": String(sizeBytes), "Content-Type": upload.contentType,
          "x-ms-blob-type": "BlockBlob", "If-None-Match": "*" } } as unknown as RequestInit);
      await response.body?.cancel();
      if (!response.ok && response.status !== 412 && response.status !== 409) throw new Error("Azure transfer failed. Retry the approved recording.");
    } finally { body.destroy(); }
    properties = await getAzureVideoProperties(config, upload.blobName);
  }
  if (!properties?.etag || properties.sizeBytes !== sizeBytes || properties.contentType !== upload.contentType) throw new Error("Azure verification failed.");
  const etag = properties.etag;
  await mongo.transaction(() => mongo.withDatabase(async (db, session) => {
    const now = new Date();
    const updated = await db.collection<VideoUploadEntity>("video_uploads").updateOne({ id, status: "APPROVED" },
      { $set: { status: "READY", etag, completedAt: now } }, { session });
    if (!updated.modifiedCount) return;
    const { courseId, batchId, weekNumber } = upload;
    const videoId = batchId ? `vid_${courseId}_${batchId}_w${weekNumber}` : `vid_${courseId}_w${weekNumber}`;
    await db.collection("course_videos").updateOne({ id: videoId }, { $set: { id: videoId, courseId, batchId, weekNumber,
      title: upload.originalFileName, videoUrl: videoUploadUrl(id), updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true, session });
  }));
  await unlink(file).catch(err => { if (err.code !== "ENOENT") throw err; });
  return "READY";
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
