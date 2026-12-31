import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, chmod, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VideoUploadEntity } from "../backend/database/types";
import {
  assertStagedSourceChunks, queueSourceUpload, readVerifiedSourceChunk, receiveSourceChunk, sourceDigest, sourceDirectory,
} from "../backend/recordings/source-chunks";
import { checkSharedStagingVolume, createSourceDirectory } from "../backend/recordings/staging-volume";
import { recordingFailure } from "../backend/recordings/job-failure";
import * as review from "../backend/recordings/review";

let root: string;
const bytes = Buffer.from([1, 2, 3]);

function upload(): VideoUploadEntity {
  const id = randomUUID();
  return {
    id, status: "UPLOADING", sizeBytes: 3, chunkSize: 3, createdAt: new Date(),
    ownerUserId: "local-admin", courseId: "local-course", weekNumber: 1, blobName: id + ".mp4",
    storageAccount: "fixture", containerName: "fixture", originalFileName: "fixture.mp4", contentType: "video/mp4",
    expiresAt: new Date(Date.now() + 60_000), chunks: { 0: { bytes: 3, sha256: sourceDigest(bytes) } },
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "thinkova-staging-check-"));
  vi.stubEnv("VIDEO_REVIEW_DIR", root);
  vi.stubEnv("ENABLE_RECORDING_WORKER", "false");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("writes a chunk through API intake and reads the same bytes through the encoder's verification function", async () => {
  const item = upload();
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  const driver = {
    withDatabase: (callback: (db: { collection: () => { updateOne: typeof updateOne } }) => unknown) =>
      callback({ collection: () => ({ updateOne }) }),
  } as unknown as ReturnType<typeof review.recordingDriver>;
  vi.spyOn(review, "recordingDriver").mockReturnValue(driver);
  await receiveSourceChunk({ ...item, chunks: undefined }, 0, sourceDigest(bytes),
    new Request("http://localhost", { method: "PUT", body: Uint8Array.from(bytes) }));
  expect(updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ id: item.id }),
    { $set: { "chunks.0": { bytes: 3, sha256: sourceDigest(bytes) } } },
  );
  await expect(readVerifiedSourceChunk(item, sourceDirectory(item.id), 0)).resolves.toEqual(bytes);
});

it("requires an existing absolute staging directory for a separate worker", async () => {
  vi.stubEnv("VIDEO_REVIEW_DIR", "relative-staging");
  await expect(checkSharedStagingVolume()).rejects.toThrow("existing absolute path");
  await expect(createSourceDirectory(sourceDirectory(upload().id))).rejects.toThrow("existing absolute path");
  vi.stubEnv("VIDEO_REVIEW_DIR", path.join(root, "missing"));
  await expect(checkSharedStagingVolume()).rejects.toThrow("volume is unavailable");
  vi.stubEnv("VIDEO_REVIEW_DIR", " " + root + " ");
  await expect(checkSharedStagingVolume()).resolves.toBeUndefined();
  expect(path.dirname(sourceDirectory(upload().id))).toBe(root);
});

it("rejects a split staging volume before queuing or acknowledging a missing chunk", async () => {
  const item = upload();
  const apiDirectory = sourceDirectory(item.id);
  await createSourceDirectory(apiDirectory);
  await writeFile(path.join(apiDirectory, "0"), bytes);
  await expect(assertStagedSourceChunks(item)).resolves.toBeUndefined();
  await expect(readVerifiedSourceChunk(item, apiDirectory, 0)).resolves.toEqual(bytes);

  const otherRoot = await mkdtemp(path.join(root, "separate-volume-"));
  vi.stubEnv("VIDEO_REVIEW_DIR", otherRoot);
  await expect(checkSharedStagingVolume()).resolves.toBeUndefined();
  await expect(queueSourceUpload(item)).rejects.toThrow("chunk 0 is missing");
  await expect(receiveSourceChunk(item, 0, sourceDigest(bytes), new Request("http://localhost", { method: "PUT" })))
    .rejects.toThrow("chunk 0 is missing");
});

it("checks length before queuing and rejects same-size corruption when reading source bytes", async () => {
  const item = upload();
  const directory = sourceDirectory(item.id);
  await createSourceDirectory(directory);
  const target = path.join(directory, "0");
  await writeFile(target, Buffer.from([4, 5]));
  await expect(queueSourceUpload(item)).rejects.toThrow("failed length verification");
  await writeFile(target, Buffer.from([4, 5, 6]));
  await expect(readVerifiedSourceChunk(item, directory, 0)).rejects.toThrow("failed verification");

  const failed = (error: string) => recordingFailure({ status: "UPLOADING", job: { state: "failed", progress: 0, error } });
  expect(failed("Staged source chunk 0 failed verification.")).toContain("did not match");
  expect(failed("Staged source chunk 0 is missing from the recording staging volume.")).toContain("share the same staging volume");
  expect(failed("Staged source chunk 0 cannot be read (permission denied).")).toContain("worker permissions");
});

it.skipIf(process.platform === "win32")("gives a shared service group access to new staging directories under a setgid root", async () => {
  await chmod(root, 0o2770);
  const directory = sourceDirectory(upload().id);
  await expect(createSourceDirectory(directory)).resolves.toBe(true);
  expect((await stat(directory)).mode & 0o7777).toBe(0o2770);
});
