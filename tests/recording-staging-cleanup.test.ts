import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import type { VideoUploadEntity } from "../backend/database/types";
import { receiveSourceChunk, sourceDigest, sourceDirectory } from "../backend/recordings/source-chunks";
import { cleanExpiredRecordingStaging } from "../backend/recordings/staging-cleanup";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;

it.skipIf(!uri)("purges abandoned recording stages and preserves resumable uploads and published blobs", async () => {
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri!)) {
    throw new Error("Use the disposable loopback MongoDB fixture.");
  }
  const driver = new MongoDatabaseDriver(uri!.replace("thinkova_class_test", "thinkova_cleanup_test"));
  const staging = await mkdtemp(path.join(tmpdir(), "thinkova-cleanup-"));
  dbRouter.registerDriver("recording-cleanup-test", driver);
  dbRouter.setDomainRoute("schools", "recording-cleanup-test");
  vi.stubEnv("VIDEO_REVIEW_DIR", staging);
  vi.stubEnv("AZURE_STORAGE_CONNECTION_STRING", "AccountName=fixture;AccountKey=" + Buffer.alloc(32).toString("base64"));
  vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", "fixture-videos");
  vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
  const bytes = new Uint8Array([1, 2, 3]);
  const now = new Date();
  const past = new Date(now.getTime() - 2 * 60 * 60_000);
  const future = new Date(now.getTime() + 60_000);
  function upload(fields: Partial<VideoUploadEntity> = {}): VideoUploadEntity {
    const id = randomUUID();
    return {
      id, ownerUserId: "fixture", courseId: "robots", weekNumber: 1, originalFileName: "fixture.mp4",
      contentType: "video/mp4", sizeBytes: bytes.length, chunkSize: bytes.length, reviewRequired: true,
      blobName: `robots/week-1/${id}.mp4`, storage: "azure_blob", storageAccount: "fixture", containerName: "fixture-videos",
      status: "UPLOADING", createdAt: past, expiresAt: future, ...fields,
    };
  }
  const expired = upload({ expiresAt: new Date(now.getTime() - 1000) });
  const failed = upload({ status: "STAGED", job: { state: "failed", progress: 96, retryAt: past }, storedSizeBytes: 2 });
  const active = upload({ expiresAt: past, job: { state: "running", progress: 10, leaseUntil: future } });
  const resumable = upload();
  const ready = upload({ status: "READY", completedAt: past, storedSizeBytes: 2 });
  const late = upload();
  const rows = () => driver.withDatabase(async db => db.collection<VideoUploadEntity>("video_uploads"));
  let deleteAttempts = 0;
  const fetchAzure = vi.fn(async (url: string | URL, request: RequestInit) => {
    expect(new URL(url).pathname).toBe("/fixture-videos/" + failed.blobName);
    if (request.method === "HEAD") return new Response(null, { headers: { etag: '"orphan"' } });
    expect(request.method).toBe("DELETE");
    expect(new Headers(request.headers).get("If-Match")).toBe('"orphan"');
    return new Response(null, { status: ++deleteAttempts === 1 ? 503 : 202 });
  });
  vi.stubGlobal("fetch", fetchAzure);
  try {
    const collection = await rows();
    await collection.insertMany([expired, failed, active, resumable, ready, late]);
    for (const item of [expired, failed, active, resumable, ready]) {
      await mkdir(sourceDirectory(item.id));
      await writeFile(path.join(sourceDirectory(item.id), "0"), bytes);
      await writeFile(path.join(staging, item.id), bytes);
    }
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let reading!: () => void;
    const bodyRequested = new Promise<void>(resolve => { reading = resolve; });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { body = controller; },
      pull() { reading(); },
    }, { highWaterMark: 0 });
    const request = new Request("http://localhost", { method: "PUT", body: stream, duplex: "half" } as RequestInit);
    const lateResult = receiveSourceChunk(late, 0, sourceDigest(bytes), request).catch(error => error);
    await bodyRequested;
    await collection.updateOne({ id: late.id }, { $set: { expiresAt: past } });
    try {
      await cleanExpiredRecordingStaging(now);
    } finally {
      body.enqueue(bytes);
      body.close();
    }
    expect(await lateResult).toBeInstanceOf(Error);
    for (const item of [expired, failed, ready, late]) {
      await expect(stat(sourceDirectory(item.id))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(path.join(staging, item.id))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await collection.findOne({ id: item.id })).toMatchObject({
        status: item === ready ? "READY" : "EXPIRED", stagingCleanedAt: now,
      });
    }
    for (const item of [active, resumable]) expect((await stat(sourceDirectory(item.id))).isDirectory()).toBe(true);
    expect((await collection.findOne({ id: failed.id }))?.orphanBlobCheckedAt).toBeUndefined();
    await cleanExpiredRecordingStaging(now);
    expect((await collection.findOne({ id: failed.id }))?.orphanBlobCheckedAt).toEqual(now);
    await cleanExpiredRecordingStaging(now);
    expect(fetchAzure).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await driver.disconnect();
    await rm(staging, { recursive: true, force: true });
  }
});
