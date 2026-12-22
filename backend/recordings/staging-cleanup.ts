import {trackBlob} from "./adaptive";
import path from "node:path";
import { readdir, rmdir, unlink } from "node:fs/promises";
import type { VideoUploadEntity } from "../database/types";
import { generateBlobSas, getAzureVideoProperties } from "../lib/video-storage";
import { requireAzureVideoStorage } from "../lib/video-uploads";
import { recordingDriver, stagingPath } from "./review";
import { sourceDirectory } from "./source-chunks";

async function removeFile(file: string) {
  await unlink(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
}

export async function cleanExpiredRecordingStaging(now = new Date()) {
  const collection = await recordingDriver().withDatabase(async db => db.collection<VideoUploadEntity>("video_uploads"));
  const cutoff = new Date(now.getTime() - 60 * 60_000);
  const eligible = {
    reviewRequired: true, stagingCleanedAt: { $exists: false },
    $or: [
      { status: "EXPIRED" as const },
      { status: "UPLOADING" as const, job: { $exists: false }, chunkSize: { $exists: true }, expiresAt: { $lte: now } },
      { status: "UPLOADING" as const, job: { $exists: false }, chunkSize: { $exists: false }, expiresAt: { $lt: cutoff } },
      { status: { $in: ["UPLOADING", "STAGED"] as const }, "job.state": "failed" as const, "job.retryAt": { $lt: cutoff } },
      { status: { $in: ["READY", "UNPUBLISHED"] as const }, chunkSize: { $exists: true }, completedAt: { $lt: cutoff } },
      { status: { $in: ["PENDING_REVIEW", "REJECTED"] as const }, approvalRequired: true, uploadedAt: { $lt: cutoff } },
    ],
  };
  const stale = await collection.find(eligible).limit(20).toArray();
  for (const recording of stale) {
    const settled = ["READY", "UNPUBLISHED", "PENDING_REVIEW", "REJECTED"].includes(recording.status);
    if (!settled && recording.status !== "EXPIRED") {
      const result = await collection.updateOne(
        { $and: [{ id: recording.id, status: recording.status }, eligible] },
        { $set: { status: "EXPIRED" } },
      );
      if (!result.matchedCount) continue;
    }
    try {
      const staged = stagingPath(recording.id);
      const directory = sourceDirectory(recording.id);
      const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      for (const file of files) await removeFile(path.join(directory, file));
      await rmdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      const siblings = await readdir(path.dirname(staged)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      for (const name of siblings) {
        if (name === recording.id || new RegExp(`^${recording.id}\\.[a-f0-9-]{36}(?:\\.mp4)?$`).test(name)) {
          await removeFile(path.join(path.dirname(staged), name));
        }
      }
      await collection.updateOne(
        { id: recording.id, status: { $in: ["EXPIRED", "READY", "UNPUBLISHED", "PENDING_REVIEW", "REJECTED"] } },
        { $set: { stagingCleanedAt: now } },
      );
    } catch {
      console.warn("Could not clean expired recording staging.");
    }
  }

  // A block commit can succeed before a failed publication reaches MongoDB.
  const abandonedBlobs = await collection.find({
    reviewRequired: true, status: "EXPIRED", storage: "azure_blob", chunkSize: { $exists: true },
    storedSizeBytes: { $exists: true }, orphanBlobCheckedAt: { $exists: false },
  }).limit(20).toArray();
  for (const recording of abandonedBlobs) {
    try {
      for(const track of recording.renditions||[])await removeAbandonedBlob({...recording,blobName:trackBlob(recording.blobName,track.height)});
      await removeAbandonedBlob(recording);
      await collection.updateOne(
        { id: recording.id, status: "EXPIRED" }, { $set: { orphanBlobCheckedAt: now } },
      );
    } catch {
      console.warn("Could not check abandoned recording blob.");
    }
  }
}

async function removeAbandonedBlob(recording: VideoUploadEntity) {
  const config = requireAzureVideoStorage();
  if (config.accountName !== recording.storageAccount || config.containerName !== recording.containerName ||
    !recording.blobName.split("/").pop()?.startsWith(recording.id + ".")) {
    throw new Error("Abandoned recording does not match its storage location.");
  }
  const properties = await getAzureVideoProperties(config, recording.blobName);
  if (!properties) return; // Azure expires any uncommitted blocks on this path.
  if (!properties.etag) throw new Error("Missing abandoned recording ETag.");
  const response = await fetch(generateBlobSas(config, recording.blobName, "d"), {
    method: "DELETE", headers: { "If-Match": properties.etag }, redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  await response.body?.cancel();
  if (!response.ok && response.status !== 404) throw new Error("Abandoned recording deletion failed.");
}
