import { randomUUID } from "node:crypto";
import { readdir, unlink, rmdir } from "node:fs/promises";
import path from "node:path";
import { DashboardError } from "../admin/access";
import { writeWorkflow } from "../database/admin-dashboard";
import type { VideoUploadEntity } from "../database/types";
import { generateBlobSas, getAzureVideoProperties } from "../lib/video-storage";
import { azureRecordingUrl, recordingUuid, requireAzureVideoStorage, videoUploadUrl } from "../lib/video-uploads";
import { invalidatePlaybackCache } from "../lib/playback-cache";
import { trackBlob } from "./adaptive";
import { publications } from "./library";
import { recordingDriver, stagingPath } from "./review";
import { sourceDirectory } from "./source-chunks";

function verifyLocation(upload: VideoUploadEntity, url: string) {
  const config = requireAzureVideoStorage();
  if (!recordingUuid.test(upload.id) || upload.storage !== "azure_blob" ||
    upload.storageAccount !== config.accountName || upload.containerName !== config.containerName ||
    !new RegExp("^[-a-z0-9_]+/week-\\d+/" + upload.id + "\\.(mp4|mov|webm|m4v)$").test(upload.blobName)) {
    throw new DashboardError(409, "Recording storage location could not be verified.");
  }
  const protectedUrl = videoUploadUrl(upload.id);
  const azureUrl = azureRecordingUrl(config, upload.blobName);
  if ((upload.videoUrl && upload.videoUrl !== protectedUrl) || (upload.blobUrl && upload.blobUrl !== azureUrl) ||
    (url !== protectedUrl && url !== azureUrl)) {
    throw new DashboardError(400, "Recording UUID and URL do not match.");
  }
  return config;
}

export async function deleteRecording(id: string, url: string, actor: string) {
  const mongo = recordingDriver();
  await mongo.transaction(() => mongo.withDatabase(async (db, session) => {
    const rows = db.collection<VideoUploadEntity>("video_uploads");
    const upload = await rows.findOne({ id }, { session });
    if (!upload) throw new DashboardError(404, "Recording unavailable.");
    verifyLocation(upload, url);
    if (upload.status === "DELETED" || upload.status === "DELETING") return;
    // Legacy synchronous transfers do not hold a worker lease and cannot safely be interrupted.
    if (!upload.chunkSize && ["UPLOADING", "STAGED", "APPROVED"].includes(upload.status))
      throw new DashboardError(409, "Wait until the synchronous transfer finishes before deleting.");
    const now = new Date();
    const lease = upload.job?.state === "running" ? upload.job.leaseUntil : undefined;
    const notBefore = lease ? new Date(Math.max(+now, +new Date(lease) + 15000)) : now;
    const result = await rows.updateOne({ id, status: upload.status }, {
      $set: { status: "DELETING", unpublishedAt: now, unpublishedBy: actor,
        deletion: { requestedBy: actor, requestedAt: now, notBefore } },
      $unset: { "job.token": "", "job.leaseUntil": "" },
    }, { session });
    if (!result.modifiedCount) throw new DashboardError(409, "Recording changed. Retry deletion.");
    await publications(db).updateOne({ _id: id }, { $set: { unpublishedAt: now } }, { session });
    await db.collection("course_videos").deleteMany({ courseId: upload.courseId, videoUrl: videoUploadUrl(id) }, { session });
    await db.collection("courses").updateOne({ id: upload.courseId, "weeklyPlan.videoUrl": videoUploadUrl(id) },
      { $unset: { "weeklyPlan.$[entry].videoUrl": "" } },
      { session, arrayFilters: [{ "entry.videoUrl": videoUploadUrl(id) }] });
    await writeWorkflow(db, { id: randomUUID(), action: "RECORDING_DELETE_REQUESTED", actorUserId: actor, targetId: id, occurredAt: now }, { session });
  }));
  await invalidatePlaybackCache(id);
  return finishRecordingDeletion(id);
}

export async function finishRecordingDeletion(id: string) {
  const mongo = recordingDriver();
  const rows = await mongo.withDatabase(db => Promise.resolve(db.collection<VideoUploadEntity>("video_uploads")));
  const now = new Date(), token = randomUUID();
  const upload = await rows.findOneAndUpdate({
    id, status: "DELETING", "deletion.notBefore": { $lte: now },
    $or: [{ "deletion.leaseUntil": { $exists: false } }, { "deletion.leaseUntil": { $lte: now } }],
  }, { $set: { "deletion.token": token, "deletion.leaseUntil": new Date(+now + 5 * 60_000) } }, { returnDocument: "after" });
  if (!upload) {
    const current = await rows.findOne({ id }, { projection: { status: 1 } });
    return { id, status: current?.status === "DELETED" ? "DELETED" : "DELETING" };
  }
  try {
    const config = verifyLocation(upload, videoUploadUrl(id));
    const names = [upload.blobName, ...(upload.renditions || []).map(track => {
      if (!Number.isInteger(track.height) || track.height < 2 || track.height > 720) throw Error("Invalid rendition height.");
      return trackBlob(upload.blobName, track.height);
    })];
    const primary = await getAzureVideoProperties(config, upload.blobName);
    if (primary && upload.etag && upload.etag !== primary.etag) throw Error("Azure recording ETag changed.");
    // Once the primary identity is verified, the rendition blobs can be removed concurrently.
    const removed = await Promise.allSettled([...new Set(names)].map(async name => {
      const properties = name === upload.blobName ? primary : await getAzureVideoProperties(config, name);
      if (!properties) return;
      if (!properties.etag) throw Error("Azure blob ETag unavailable.");
      const response = await fetch(generateBlobSas(config, name, "d"), {
        method: "DELETE", headers: { "If-Match": properties.etag, "x-ms-delete-snapshots": "include" }, redirect: "error", signal: AbortSignal.timeout(15000),
      });
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) throw Error("Azure recording deletion failed.");
      if (await getAzureVideoProperties(config, name)) throw Error("Azure recording deletion was not verified.");
    }));
    const failed = removed.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
    const staged = stagingPath(id), directory = sourceDirectory(id);
    const remove = (file: string) => unlink(file).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; });
    const files = await readdir(directory).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return []; throw err; });
    for (const file of files) await remove(path.join(directory, file));
    await rmdir(directory).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; });
    await remove(staged);
    await mongo.transaction(() => mongo.withDatabase(async (db, session) => {
      const result = await db.collection<VideoUploadEntity>("video_uploads").updateOne({ id, status: "DELETING", "deletion.token": token },
        { $set: { status: "DELETED", "deletion.completedAt": new Date() },
          $unset: { blobUrl: "", videoUrl: "", renditions: "", chunks: "", job: "", "deletion.error": "", "deletion.token": "", "deletion.leaseUntil": "" } }, { session });
      if (!result.modifiedCount) throw Error("Recording deletion lease changed.");
      await publications(db).deleteOne({ _id: id }, { session });
      await writeWorkflow(db, { id: randomUUID(), action: "RECORDING_DELETED", actorUserId: upload.deletion!.requestedBy,
        targetId: id, occurredAt: new Date() }, { session });
    }));
    await invalidatePlaybackCache(id);
    return { id, status: "DELETED" };
  } catch {
    await rows.updateOne({ id, status: "DELETING", "deletion.token": token }, {
      $set: { "deletion.error": "Deletion incomplete. Azure or local storage could not be verified.", "deletion.notBefore": new Date(Date.now() + 30000) },
      $unset: { "deletion.token": "", "deletion.leaseUntil": "" },
    });
    return { id, status: "DELETING" };
  }
}

export async function processRecordingDeletions() {
  const now = new Date();
  const candidates = await recordingDriver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads")
    .find({ status: "DELETING", "deletion.notBefore": { $lte: now },
      $or: [{ "deletion.leaseUntil": { $exists: false } }, { "deletion.leaseUntil": { $lte: now } }],
    }, { projection: { id: 1 } }).sort({ "deletion.notBefore": 1 }).limit(5).toArray());
  for (const candidate of candidates) await finishRecordingDeletion(candidate.id);
}
