import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VideoUploadEntity } from "../database/types";
import { stagingPath, recordingDriver } from "./review";
import { limitedBody } from "./store-video";

export function sourceDirectory(id: string) {
  return stagingPath(id) + ".source";
}
export const sourceDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const chunkCount = (upload: VideoUploadEntity) => Math.ceil(upload.sizeBytes / upload.chunkSize!);

export async function receiveSourceChunk(upload: VideoUploadEntity, index: number, sha256: string, req: Request) {
  if (!Number.isInteger(index) || index < 0 || index >= chunkCount(upload) || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid chunk index or SHA-256 checksum.");
  }
  const length = Math.min(upload.chunkSize!, upload.sizeBytes - index * upload.chunkSize!);
  if (req.headers.has("content-length") && Number(req.headers.get("content-length")) !== length) throw new Error("Unexpected chunk length.");
  const confirmed = upload.chunks?.[index];
  if (confirmed) {
    if (confirmed.sha256 !== sha256 || confirmed.bytes !== length) throw new Error("Chunk differs from the stored source.");
    await req.body?.cancel();
    return;
  }
  if (upload.status !== "UPLOADING" || upload.job || Date.now() >= new Date(upload.expiresAt).getTime() || !req.body) {
    throw new Error("This upload no longer accepts source chunks.");
  }
  // Create the directory before reading the body so a late chunk cannot recreate a swept directory.
  const directory = sourceDirectory(upload.id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const part of limitedBody(req.body, length)) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  req.signal.throwIfAborted();
  if (sourceDigest(bytes) !== sha256) throw new Error("Chunk checksum mismatch.");
  if (Date.now() >= new Date(upload.expiresAt).getTime()) throw new Error("Upload ticket expired.");
  const target = path.join(directory, String(index));
  const temporary = target + "." + randomUUID();
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    try { await link(temporary, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await readFile(target);
      if (existing.byteLength !== length || sourceDigest(existing) !== sha256) throw new Error("Chunk differs from the stored source.");
    }
    const accepted = await recordingDriver().withDatabase(async db => {
      const collection = db.collection<VideoUploadEntity>("video_uploads");
      const result = await collection.updateOne(
        { id: upload.id, status: "UPLOADING", job: { $exists: false }, expiresAt: { $gt: new Date() } },
        { $set: { [`chunks.${index}`]: { bytes: length, sha256 } } },
      );
      if (result.matchedCount) return true;
      // A duplicate may finish after the original request queued the job.
      return Boolean(await collection.findOne({
        id: upload.id, status: { $in: ["UPLOADING", "STAGED", "READY"] },
        [`chunks.${index}.sha256`]: sha256,
      }, { projection: { _id: 1 } }));
    });
    if (!accepted) throw new Error("This upload no longer accepts source chunks.");
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function queueSourceUpload(upload: VideoUploadEntity) {
  if (!upload.job && Date.now() >= new Date(upload.expiresAt).getTime()) throw new Error("Upload ticket expired.");
  if (Object.keys(upload.chunks ?? {}).length !== chunkCount(upload)) throw new Error("Source chunks are still missing.");
  return recordingDriver().withDatabase(async db => {
    const rows = db.collection<VideoUploadEntity>("video_uploads");
    const now = new Date();
    const queued = await rows.findOneAndUpdate(
      { id: upload.id, status: { $in: ["UPLOADING", "STAGED"] }, $or: [
        { job: { $exists: false }, expiresAt: { $gt: now } }, { "job.state": "failed" },
      ] },
      { $set: { "job.state": "queued", "job.retryAt": now, "job.updatedAt": now, "job.attempts": 0,
        "job.progress": upload.job?.progress ?? 0 },
        $unset: { "job.error": "" } },
      { returnDocument: "after" },
    );
    if (queued) return queued;
    // A retry can race another request, a worker claim, completion, or deletion.
    const current = await rows.findOne({ id: upload.id });
    if (current && (["READY", "PENDING_REVIEW", "REJECTED"].includes(current.status) ||
      (["UPLOADING", "STAGED"].includes(current.status) &&
        (current.job?.state === "queued" || current.job?.state === "running")))) return current;
    throw new Error("The recording is no longer available to process. Reload the recording status.");
  });
}
