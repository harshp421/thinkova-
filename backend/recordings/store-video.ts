import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, mkdir, stat, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { VideoUploadEntity } from "../database/types";
import { dbManager } from "../database/client";
import { generateBlobSas, getLocalVideoDir, resolveSafeLocalVideoPath } from "@backend/lib/video-storage";
import { requireAzureVideoStorage, verifyVideoUpload } from "@backend/lib/video-uploads";

export async function* limitedBody(body: ReadableStream<Uint8Array>, expected: number) {
  const reader = body.getReader();
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > expected) throw new Error("Video exceeds the declared size.");
      yield chunk.value;
    }
    if (received !== expected) throw new Error("Video transfer was incomplete.");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function storeVideoStream(upload: VideoUploadEntity, body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  if (upload.status === "READY") return upload;
  if (new Date(upload.expiresAt).getTime() <= Date.now()) throw new Error("Upload expired. Start a new upload.");
  const chunks = limitedBody(body, upload.sizeBytes);
  if (upload.storage === "local_disk") {
    if (process.env.NODE_ENV === "production") throw new Error("Local video storage is disabled.");
    const path = resolveSafeLocalVideoPath(upload.blobName);
    if (!path) throw new Error("Invalid video storage path.");
    await mkdir(getLocalVideoDir(), { recursive: true });
    const temp = path + "." + randomUUID() + ".part";
    const output = createWriteStream(temp, { flags: "wx" });
    const closed = new Promise<void>(resolve => output.once("close", resolve));
    try {
      await pipeline(chunks, output, { signal });
      // Atomic create-only publication. Concurrent retries cannot replace a completed file.
      try { await link(temp, path); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
      if ((await stat(path)).size !== upload.sizeBytes) throw new Error("Stored video size does not match.");
    } finally {
      await closed;
      await unlink(temp).catch(err => { if (err.code !== "ENOENT") throw err; });
    }
    const ready = { ...upload, status: "READY" as const, completedAt: new Date() };
    await dbManager.schools.upsertVideoUpload(ready);
    return ready;
  }

  const config = requireAzureVideoStorage();
  if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) {
    throw new Error("Video storage configuration changed. Start a new upload.");
  }
  const url = generateBlobSas(config, upload.blobName, "c", new Date(upload.expiresAt));
  const init = {
    method: "PUT", duplex: "half", redirect: "error", cache: "no-store", signal,
    headers: { "Content-Length": String(upload.sizeBytes), "Content-Type": upload.contentType,
      "x-ms-version": "2021-12-02", "x-ms-blob-type": "BlockBlob", "If-None-Match": "*" },
    body: chunks,
  } as const;
  // Node fetch supports streaming async iterables with duplex; the DOM type omits that body form.
  const response = await fetch(url, init as unknown as RequestInit);
  await response.body?.cancel();
  if (!response.ok && response.status !== 409 && response.status !== 412) throw new Error("Storage did not accept the video.");
  return verifyVideoUpload(upload);
}
