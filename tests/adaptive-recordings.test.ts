import { it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { dbRouter } from "../backend/database/client";
import { createTestSession } from "./fixtures";
import { runNextRecording } from "../backend/recordings/source-worker";
import { sourceDigest, sourceDirectory } from "../backend/recordings/source-chunks";
import { GET as uploadStatus, POST as queueUpload } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { GET as library } from "../backend/app/api/tutor/recordings/route";
import { GET as playback } from "../backend/app/api/learning/videos/blob/[uploadId]/route";
import { tutorDashboardDb } from "../backend/database/tutor-dashboard";
import type { VideoUploadEntity } from "../backend/database/types";

const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!uri)("reports recording status and queues a failed job exactly once", async () => {
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri))
    throw Error("Disposable Mongo only");
  const driver = new MongoDatabaseDriver(uri.replace("class_test", "recording_status_" + randomUUID().slice(0, 8)));
  dbRouter.registerDriver("recording-status", driver);
  dbRouter.setDomainRoute("schools", "recording-status");
  dbRouter.setDomainRoute("commerce", "memory");
  try {
    const id = randomUUID();
    const admin = await createTestSession({
      userId: "recording-status-admin", role: "SUPER_ADMIN", username: "admin",
      fullName: "Fixture Admin", email: "recording-admin@example.test",
    });
    const rows = await driver.withDatabase(db => Promise.resolve(db.collection("video_uploads")));
    await rows.insertOne({
      id, ownerUserId: "recording-status-admin", status: "UPLOADING", sizeBytes: 32, chunkSize: 32,
      chunks: { "0": { bytes: 32, sha256: "a".repeat(64) } },
      job: { state: "failed", progress: 0, attempts: 3, phase: "assembling",
        error: "ENOENT: no such file or directory, open /private/staging/chunk" },
    });
    const context = { params: Promise.resolve({ uploadId: id }) };
    const request = (method: string, query = "") => new NextRequest(
      "http://localhost/api/tutor/videos/upload/" + id + query,
      { method, headers: { authorization: "Bearer " + admin } },
    );
    const failed = await uploadStatus(request("GET", "?status=1"), context);
    expect(failed.status).toBe(200);
    const failure = await failed.json();
    expect(failure).toMatchObject({ status: "failed", phase: "assembling", error: expect.stringContaining("staging volume") });
    expect(JSON.stringify(failure)).not.toContain("/private/staging");
    const retries = await Promise.all([queueUpload(request("POST"), context), queueUpload(request("POST"), context)]);
    for (const response of retries) {
      expect(response.status).toBe(202);
      const queued = await response.json();
      expect(queued.status).toBe("queued");
      expect(queued.error).toBeUndefined();
    }
    expect((await rows.findOne({ id }))?.job).toMatchObject({ state: "queued", attempts: 0 });

    await rows.updateOne({ id }, { $set: { "job.state": "running", "job.attempts": 1 } });
    const running = await queueUpload(request("POST"), context);
    expect(running.status).toBe(202);
    expect((await running.json()).status).toBe("running");
    expect((await rows.findOne({ id }))?.job.attempts).toBe(1);
    await rows.updateOne({ id }, { $set: { "job.state": "queued", "job.attempts": 2, "job.retryAt": new Date(0) } });
    await runNextRecording("encode", undefined, id);
    const workerFailure = await uploadStatus(request("GET", "?status=1"), context);
    expect(await workerFailure.json()).toMatchObject({ status: "failed", error: expect.stringContaining("staging volume") });
    await rows.updateOne({ id }, { $set: { status: "READY" } });
    const published = await queueUpload(request("POST"), context);
    expect(published.status).toBe(200);
    expect(await published.json()).toMatchObject({ status: "READY", progress: 100 });
  } finally {
    dbRouter.setDomainRoute("schools", "memory");
    await driver.disconnect();
  }
});

it.skipIf(!uri)(
  "encodes aligned HLS, verifies private block publication, tutor library, redirects and revocation",
  async () => {
    if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri))
      throw Error("Disposable Mongo only");
    const driver = new MongoDatabaseDriver(uri.replace("class_test", "adaptive_test_" + randomUUID().slice(0, 8)));
    dbRouter.registerDriver("adaptive", driver);
    dbRouter.setDomainRoute("schools", "adaptive");
    dbRouter.setDomainRoute("commerce", "memory");
    const root = await mkdtemp(path.join(tmpdir(), "adaptive-test-"));
    const id = randomUUID();
    const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
    const blobs = new Map<string, { bytes: Buffer; type: string }>();
    const blocks = new Map<string, Buffer>();
    try {
      vi.stubEnv("VIDEO_REVIEW_DIR", root);
      vi.stubEnv(
        "AZURE_STORAGE_CONNECTION_STRING",
        "AccountName=fixture;AccountKey=" +
          Buffer.alloc(32, 2).toString("base64") +
          ";EndpointSuffix=core.windows.net",
      );
      vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", "private");
      vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "");
      vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
        const u = new URL(input);
        if (u.hostname !== "fixture.blob.core.windows.net") throw Error("Unexpected host");
        const key = u.pathname.split("/").pop()!;
        const blob = blobs.get(key);
        if (init.method === "HEAD")
          return blob
            ? new Response(null, {
                headers: {
                  "content-type": blob.type,
                  "content-length": String(blob.bytes.length),
                  etag: '"ok"',
                },
              })
            : new Response(null, { status: 404 });
        if (init.method === "GET") return new Response(null, { status: 404 });
        if (u.searchParams.get("comp") === "block")
          blocks.set(u.searchParams.get("blockid")!, Buffer.from(init.body as Uint8Array));
        else {
          const data = Buffer.concat(
            [...String(init.body).matchAll(/<Latest>(.*?)<\/Latest>/g)].map((m) => blocks.get(m[1]!)!),
          );
          blobs.set(key, { bytes: data, type: new Headers(init.headers).get("x-ms-blob-content-type")! });
        }
        return new Response(null, { status: 201 });
      });
      const dir = sourceDirectory(id);
      await mkdir(dir);
      const source = path.join(dir, "0");
      await promisify(execFile)(
        ffmpeg,
        [
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=size=1280x720:rate=24",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=440",
          "-t",
          "9",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-filter_threads",
          "1",
          "-pix_fmt",
          "yuv444p",
          "-c:a",
          "aac",
          "-f",
          "mp4",
          source,
        ],
        { windowsHide: true },
      );
      const bytes = await readFile(source);
      const tutor = await createTestSession({
        userId: "owner",
        role: "TUTOR",
        username: "owner",
        fullName: "Tutor",
        email: "owner@example.test",
      });
      const request = (url: string) =>
        new NextRequest("http://localhost" + url, { headers: { authorization: "Bearer " + tutor } });
      const batchId = "batch",
        courseId = "course",
        tutorId = "teacher",
        classId = randomUUID();
      await driver.withDatabase(async (db) => {
        await db.collection("tutors").insertOne({ id: tutorId, userId: "owner", status: "ACTIVE" });
        await db.collection("batches").insertOne({ id: batchId, tutorId, batchCode: "TEST-001" });
        await db.collection("courses").insertOne({ id: courseId, title: "Course", status: "ACTIVE" });
        await db.collection("batch_course_assignments").insertOne({ batchId, courseId, status: "ACTIVE" });
        await tutorDashboardDb(db)
          .collection("class_sessions")
          .insertOne({
            id: classId,
            tutorId,
            courseId,
            batchId,
            title: "Recording test",
            startsAt: new Date(),
          });
        await db
          .collection("video_uploads")
          .insertOne({
            id,
            batchId,
            courseId,
            classId,
            tutorId,
            ownerUserId: "admin",
            uploadedByAdmin: true,
            status: "UPLOADING",
            storage: "azure_blob",
            contentType: "video/mp4",
            blobName: id + ".mp4",
            originalFileName: "test.mp4",
            title: "Recording test",
            weekNumber: 1,
            storageAccount: "fixture",
            containerName: "private",
            sizeBytes: bytes.length,
            chunkSize: bytes.length,
            chunks: { "0": { bytes: bytes.length, sha256: sourceDigest(bytes) } },
            job: { state: "queued", retryAt: new Date(), progress: 0 },
          });
      });
      const row = () =>
        driver.withDatabase((db) => db.collection<VideoUploadEntity>("video_uploads").findOne({ id }));
      await runNextRecording("encode", undefined, id);
      const staged = await row();
      expect(staged?.status, staged?.job?.error).toBe("STAGED");
      expect(staged?.renditions?.map((t) => t.height)).toEqual([240, 360, 720]);
      await runNextRecording("publish", undefined, id);
      const ready = await row();
      expect(ready?.status, ready?.job?.error).toBe("READY");
      expect(blobs.size).toBe(4);
      const list = () => library(request("/api/tutor/recordings")).then((r) => r.json());
      expect(await list()).toMatchObject({
        recordings: [{ id, title: "Recording test", batchCode: "TEST-001" }],
      });
      const get = (q: string) =>
        playback(request("/api/learning/videos/blob/" + id + "?stream=" + q), {
          params: Promise.resolve({ uploadId: id }),
        });
      expect((await (await get("master")).text()).match(/EXT-X-STREAM-INF/g)).toHaveLength(3);
      for (const track of ready!.renditions!) {
        const media = await get("media&height=" + track.height);
        expect(media.status).toBe(307);
        const url = new URL(media.headers.get("location")!);
        expect(url.searchParams.get("sp")).toBe("r");
        const data = blobs.get(url.pathname.split("/").pop()!)!.bytes;
        expect(track.ranges.map(([duration]) => duration)).toEqual([4, 4, expect.closeTo(1, 1)]);
        let offset = 0;
        for (const [, length] of track.ranges) {
          expect(data[offset]).toBe(0x47);
          offset += length;
        }
        expect(offset).toBe(data.length);
        const ts = path.join(root, track.height + ".ts");
        await writeFile(ts, data);
        await promisify(execFile)(
          ffmpeg,
          ["-loglevel", "error", "-xerror", "-i", ts, "-map", "0:v", "-map", "0:a", "-f", "null", "-"],
          { windowsHide: true },
        );
      }
      await driver.withDatabase((db) =>
        db.collection("batch_course_assignments").updateOne({ batchId }, { $set: { status: "INACTIVE" } }),
      );
      expect((await get("media&height=240")).status).toBe(404);
      expect(await list()).toEqual({ recordings: [], reviews: [] });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await driver.disconnect();
      await rm(root, { recursive: true, force: true });
    }
  },
  120000,
);
