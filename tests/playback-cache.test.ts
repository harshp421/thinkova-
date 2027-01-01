import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { SESSION_COOKIE_NAME } from "@backend/lib/auth-session";
import {
  computeSafePlaybackUrlCacheTtl,
  getCachedPlaybackUrl,
  getPlaybackCacheConfig,
  HLS_DIRECT_MIN_REMAINING_SECONDS,
  invalidatePlaybackCache,
  isPlaybackCacheCircuitOpen,
  PLAYBACK_INVALIDATION_EPOCH_TTL_SECONDS,
  playbackSasMinRemainingSeconds,
  playbackUploadFingerprint,
  resetPlaybackCacheCircuitBreaker,
  setCachedPlaybackUrl,
} from "@backend/lib/playback-cache";
import { buildProtectedPlaybackUrl } from "@backend/lib/video-cdn";
import type { AzureBlobConfig } from "@backend/lib/video-storage";
import { videoUploadUrl } from "@backend/lib/video-uploads";
import {
  GET as getBlobVideo,
  HEAD as headBlobVideo,
} from "@backend/app/api/learning/videos/blob/[uploadId]/route";
import { createTestSession } from "./fixtures";

const TEST_AZURE: AzureBlobConfig = {
  accountName: "thinkovastorage",
  accountKey: Buffer.from("playback-cache-unit-test-key-0123456789ab").toString("base64"),
  containerName: "thinkova-videos",
  endpointSuffix: "core.windows.net",
  isPublicContainer: false,
};

type RedisEntry = { value: string; expiresAtMs: number; exSeconds: number };

function createMockUpstashRedis(nowFn: () => number) {
  const store = new Map<string, RedisEntry>();
  const commands: (string | number)[][] = [];
  let failMode: "none" | "http500" | "network" | "corrupt" | "abort" = "none";

  const handler = async (_input: RequestInfo | URL, init?: RequestInit) => {
    const args = JSON.parse(String(init?.body ?? "[]")) as (string | number)[];
    commands.push(args);
    if (failMode === "network") throw new Error("Redis connection refused");
    if (failMode === "abort") throw new DOMException("The operation was aborted.", "TimeoutError");
    if (failMode === "http500") return new Response("error", { status: 500 });
    if (failMode === "corrupt") return Response.json({ result: "{not-valid-json" });

    const [op, key, val, flag, ttl] = args;
    const now = nowFn();
    if (op === "GET") {
      const entry = store.get(String(key));
      if (!entry || entry.expiresAtMs <= now) {
        store.delete(String(key));
        return Response.json({ result: null });
      }
      return Response.json({ result: entry.value });
    }
    if (op === "SET" && flag === "EX") {
      const exSeconds = Number(ttl);
      store.set(String(key), {
        value: String(val),
        exSeconds,
        expiresAtMs: now + exSeconds * 1000,
      });
      return Response.json({ result: "OK" });
    }
    if (op === "DEL") {
      const deleted = store.delete(String(key)) ? 1 : 0;
      return Response.json({ result: deleted });
    }
    return Response.json({ error: "Unsupported command" }, { status: 400 });
  };

  return {
    store,
    commands,
    handler: handler as typeof fetch,
    setFailMode(mode: typeof failMode) {
      failMode = mode;
    },
  };
}

describe("Class-recording playback Redis cache TTLs & security invariants", () => {
  let mockRedis: ReturnType<typeof createMockUpstashRedis>;

  beforeEach(() => {
    resetPlaybackCacheCircuitBreaker();
    mockRedis = createMockUpstashRedis(() => Date.now());
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    dbManager.memory.clearAll();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.local.test");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "local-test-token");
    vi.stubEnv("RATE_LIMIT_NAMESPACE", "thinkova_test");
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", TEST_AZURE.accountName);
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", TEST_AZURE.accountKey);
    vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", TEST_AZURE.containerName);
    vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
    vi.stubGlobal("fetch", mockRedis.handler);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetPlaybackCacheCircuitBreaker();
    dbManager.memory.clearAll();
  });

  async function seedPlayableRecording() {
    const uploadId = crypto.randomUUID();
    const blobName = `robotics-starter/week-1/${uploadId}.mp4`;
    await dbManager.schools.upsertTutor({
      id: "tut_cache",
      userId: "tut_cache",
      fullName: "Cache Tutor",
      email: "tutor.cache@thinkova.ai",
      phone: "9999900011",
      backgroundVerified: true,
      status: "ACTIVE",
      createdAt: new Date(),
    });
    await dbRouter.upsert("schools", { id: "sch_cache", schoolUid: "SCH_CACHE", status: "ACTIVE" }, "schools");
    await dbManager.schools.upsertBatch({
      id: "batch_cache",
      schoolId: "sch_cache",
      tutorId: "tut_cache",
      batchCode: "BATCH-CACHE-1",
      gradeLevels: [6],
      dayOfWeek: "Saturday",
      startTime: "10:00",
      endTime: "11:00",
      maxCapacity: 25,
      confirmedStudentsCount: 1,
      startDate: new Date(),
      level5Date: new Date(),
      demoDayDate: new Date(),
      status: "RUNNING",
      createdAt: new Date(),
    });
    await dbRouter.upsert("courses", { id: "robotics-starter", title: "Robotics", status: "ACTIVE" }, "schools");
    await dbRouter.upsert(
      "batch_course_assignments",
      { id: "bca_cache", batchId: "batch_cache", courseId: "robotics-starter", status: "ACTIVE" },
      "schools",
    );
    await dbManager.schools.upsertVideoUpload({
      id: uploadId,
      ownerUserId: "tut_cache",
      courseId: "robotics-starter",
      batchId: "batch_cache",
      weekNumber: 1,
      storage: "azure_blob",
      blobName,
      storageAccount: TEST_AZURE.accountName,
      containerName: TEST_AZURE.containerName,
      originalFileName: "c3-lesson.mp4",
      contentType: "video/mp4",
      sizeBytes: 4096,
      status: "READY",
      renditions: [{ height: 240, bandwidth: 320000, size: 2256, file: "test.ts", ranges: [[4, 1880], [1, 376]] }],
      etag: '"etag-v1"',
      blobUrl: `https://${TEST_AZURE.accountName}.blob.core.windows.net/${TEST_AZURE.containerName}/${blobName}`,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 60_000),
      completedAt: new Date(),
    });
    await dbManager.schools.upsertCourseVideo({
      id: "vid_robotics-starter_batch_cache_w1",
      courseId: "robotics-starter",
      batchId: "batch_cache",
      weekNumber: 1,
      title: "Week 1 Recording",
      videoUrl: videoUploadUrl(uploadId),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await dbManager.commerce.upsertStudent({
      id: "stu_cache_1",
      parentUserId: "par_cache",
      fullName: "Enrolled Learner",
      schoolUid: "SCH-CACHE",
      currentGrade: 6,
      createdAt: new Date(),
    });
    await dbManager.commerce.upsertEnrollment({
      id: "enr_cache_1",
      studentId: "stu_cache_1",
      cohortBatchId: "batch_cache",
      courseId: "robotics-starter",
      schoolUid: "SCH-CACHE",
      paymentPlan: "FULL",
      status: "ENROLLED",
      currentLevel: 1,
      enrolledAt: new Date(),
    });
    const tutorToken = await createTestSession({
      userId: "tut_cache",
      email: "tutor.cache@thinkova.ai",
      username: "tut_cache",
      fullName: "Cache Tutor",
      role: "TUTOR",
    });
    const parentToken = await createTestSession({
      userId: "par_cache",
      email: "parent.cache@example.test",
      username: "par_cache",
      fullName: "Cache Parent",
      role: "PARENT",
    });
    const otherParentToken = await createTestSession({
      userId: "par_other_cache",
      email: "other.cache@example.test",
      username: "par_other_cache",
      fullName: "Other Parent",
      role: "PARENT",
    });
    const adminToken = await createTestSession({
      userId: "adm_cache",
      email: "admin.cache@thinkova.ai",
      username: "adm_cache",
      fullName: "Cache Admin",
      role: "SUPER_ADMIN",
    });
    return { uploadId, tutorToken, parentToken, otherParentToken, adminToken };
  }

  it("enforces bounded TTL defaults, clamping, HLS 250s renewal margin, and disable switches", () => {
    expect(getPlaybackCacheConfig()).toMatchObject({
      enabled: true,
      namespace: "thinkova_test",
      urlTtlSeconds: 300,
      playlistTtlSeconds: 120,
      timeoutMs: 1500,
      cooldownMs: 15_000,
    });

    vi.stubEnv("VIDEO_PLAYBACK_URL_CACHE_TTL_SECONDS", "99999");
    vi.stubEnv("VIDEO_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS", "2");
    vi.stubEnv("VIDEO_PLAYBACK_REDIS_TIMEOUT_MS", "50");
    vi.stubEnv("VIDEO_PLAYBACK_REDIS_COOLDOWN_MS", "999999");
    expect(getPlaybackCacheConfig()).toMatchObject({
      urlTtlSeconds: 600,
      playlistTtlSeconds: 15,
      timeoutMs: 200,
      cooldownMs: 60_000,
    });

    vi.stubEnv("VIDEO_PLAYBACK_URL_CACHE_TTL_SECONDS", "0");
    vi.stubEnv("VIDEO_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS", "-5");
    expect(getPlaybackCacheConfig()).toMatchObject({
      urlTtlSeconds: 0,
      playlistTtlSeconds: 120,
    });

    vi.stubEnv("VIDEO_PLAYBACK_CACHE_ENABLED", "false");
    expect(getPlaybackCacheConfig().enabled).toBe(false);
    vi.stubEnv("VIDEO_PLAYBACK_CACHE_ENABLED", "true");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://insecure.local");
    expect(getPlaybackCacheConfig().enabled).toBe(false);

    // Standard SAS safety margins
    expect(playbackSasMinRemainingSeconds(1800)).toBe(60);
    expect(playbackSasMinRemainingSeconds(60)).toBe(30);
    expect(computeSafePlaybackUrlCacheTtl(300, 1800)).toBe(300);
    expect(computeSafePlaybackUrlCacheTtl(300, 60)).toBe(30);
    expect(computeSafePlaybackUrlCacheTtl(0, 1800)).toBe(0);

    // HLS direct-media renewal margin (>= 250s remaining so 240s client renewal window is met)
    expect(HLS_DIRECT_MIN_REMAINING_SECONDS).toBe(250);
    expect(computeSafePlaybackUrlCacheTtl(300, 300, HLS_DIRECT_MIN_REMAINING_SECONDS)).toBe(50);
    expect(computeSafePlaybackUrlCacheTtl(300, 240, HLS_DIRECT_MIN_REMAINING_SECONDS)).toBe(0);
    expect(computeSafePlaybackUrlCacheTtl(300, 180, HLS_DIRECT_MIN_REMAINING_SECONDS)).toBe(0);
  });

  it("guarantees immediate tutor & parent entitlement revocation and session revocation with warm Redis caches", async () => {
    const { uploadId, tutorToken, parentToken, otherParentToken } = await seedPlayableRecording();
    const ctx = { params: Promise.resolve({ uploadId }) };

    // Warm Redis url cache via authorized parent and tutor requests.
    const parentFirst = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(parentFirst.status).toBe(307);
    expect(parentFirst.headers.get("cache-control")).toBe("private, no-store");
    expect(parentFirst.headers.get("referrer-policy")).toBe("no-referrer");

    const tutorFirst = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Authorization: `Bearer ${tutorToken}` },
      }),
      ctx,
    );
    expect(tutorFirst.status).toBe(307);
    // Warm URL cache hit reuses the signed URL for authorized viewers.
    expect(tutorFirst.headers.get("location")).toBe(parentFirst.headers.get("location"));

    // Confirm no metadata or auth keys are ever cached in Redis.
    expect([...mockRedis.store.keys()].some((k) => k.includes(":playback:meta:") || k.includes(":playback:auth:"))).toBe(false);

    // 1. Tutor assignment revoked -> IMMEDIATE 404 even while Redis URL cache is warm.
    await dbRouter.upsert(
      "batch_course_assignments",
      { id: "bca_cache", batchId: "batch_cache", courseId: "robotics-starter", status: "INACTIVE" },
      "schools",
    );
    const tutorRevoked = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Authorization: `Bearer ${tutorToken}` },
      }),
      ctx,
    );
    expect(tutorRevoked.status).toBe(404);

    // 2. Parent enrollment paused (keepRecordings: false) -> IMMEDIATE 404.
    const existingEnr = (await dbManager.commerce.getEnrollmentsByStudentId("stu_cache_1"))[0]!;
    await dbManager.commerce.upsertEnrollment({
      ...existingEnr,
      pause: { id: "pause_cache_1", from: "2000-01-01", resumeOn: "2099-01-01", holdLive: true, keepRecordings: false },
    });
    const pausedRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(pausedRes.status).toBe(404);

    // 3. Parent subscription expired -> IMMEDIATE 404.
    await dbManager.commerce.upsertEnrollment({
      ...existingEnr,
      pause: undefined,
      paymentPlan: "SUBSCRIPTION",
      subscriptionAccessUntil: new Date(Date.now() - 60_000),
    });
    const expiredSubRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(expiredSubRes.status).toBe(404);

    // 4. Parent enrollment refunded -> IMMEDIATE 404.
    await dbManager.commerce.upsertEnrollment({
      ...existingEnr,
      pause: undefined,
      paymentPlan: "FULL",
      status: "REFUNDED",
    });
    const refundedRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(refundedRes.status).toBe(404);

    // Restore enrollment, then verify cross-user & revoked-session isolation.
    await dbManager.commerce.upsertEnrollment({ ...existingEnr, pause: undefined, paymentPlan: "FULL", status: "ENROLLED" });
    expect(
      (
        await getBlobVideo(
          new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
            headers: { Cookie: `${SESSION_COOKIE_NAME}=${otherParentToken}` },
          }),
          ctx,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await getBlobVideo(
          new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`),
          ctx,
        )
      ).status,
    ).toBe(401);

    const sessionId = JSON.parse(Buffer.from(parentToken.split(".")[1]!, "base64url").toString()).sessionId;
    await dbRouter.delete("sessions", sessionId, "commerce");
    expect(
      (
        await getBlobVideo(
          new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
            headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
          }),
          ctx,
        )
      ).status,
    ).toBe(401);
  });

  it("prevents unpublish/delete stale resurrection even during Redis outages and rotates invalidation epoch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T10:00:00.000Z"));
    const { uploadId, adminToken } = await seedPlayableRecording();
    const ctx = { params: Promise.resolve({ uploadId }) };

    const warm1 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    expect(warm1.status).toBe(307);

    // 1. Even if Redis is completely unreachable when unpublished in DB, playback is IMMEDIATELY 404 (no stale meta).
    mockRedis.setFailMode("network");
    const saved = (await dbManager.schools.getVideoUpload(uploadId))!;
    await dbManager.schools.upsertVideoUpload({ ...saved, status: "UNPUBLISHED", unpublishedAt: new Date() });
    await invalidatePlaybackCache(uploadId);
    const unpubDuringOutage = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    expect(unpubDuringOutage.status).toBe(404);

    // 2. DELETING / DELETED status is immediately 404 too.
    mockRedis.setFailMode("none");
    resetPlaybackCacheCircuitBreaker();
    await dbManager.schools.upsertVideoUpload({ ...saved, status: "DELETING", unpublishedAt: new Date() });
    expect(
      (
        await getBlobVideo(
          new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
            headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
          }),
          ctx,
        )
      ).status,
    ).toBe(404);

    // 3. Re-publishing with the same etag after invalidatePlaybackCache rotates the version epoch,
    //    orphaning the old cached URL so a fresh SAS is minted.
    await dbManager.schools.upsertVideoUpload({ ...saved, status: "READY", unpublishedAt: undefined });
    await invalidatePlaybackCache(uploadId);
    const verEntry = [...mockRedis.store.entries()].find(([k]) => k.includes(`:playback:ver:v1:${uploadId}`));
    expect(verEntry?.[1].exSeconds).toBe(PLAYBACK_INVALIDATION_EPOCH_TTL_SECONDS);

    vi.advanceTimersByTime(5_000);
    const afterRotate = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    expect(afterRotate.status).toBe(307);
    expect(afterRotate.headers.get("location")).not.toBe(warm1.headers.get("location"));
  });

  it("enforces HLS direct-media renewal margin, near-expiry rejection, and end-to-end TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T10:00:00.000Z"));
    const { uploadId, parentToken } = await seedPlayableRecording();
    const ctx = { params: Promise.resolve({ uploadId }) };

    // 1. VIDEO_DIRECT_HLS_MEDIA=true with 300s HLS SAS caps Redis EX at 50s (leaving >= 250s for 240s renewal).
    vi.stubEnv("VIDEO_DIRECT_HLS_MEDIA", "true");
    const hls1 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=playlist&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(hls1.status).toBe(200);
    const hlsBody1 = await hls1.text();
    const hlsUrl1 = hlsBody1.split("\n").find((l) => l.startsWith("https://"))!;
    const hlsUrlEntry = [...mockRedis.store.entries()].find(([k]) => k.includes(":playback:url:v2:"));
    expect(hlsUrlEntry?.[1].exSeconds).toBe(50);

    // Within 50s -> reuses cached URL (still has >= 260s left).
    vi.advanceTimersByTime(40_000);
    const hls2 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=playlist&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect((await hls2.text()).split("\n").find((l) => l.startsWith("https://"))).toBe(hlsUrl1);

    // Past 50s -> Redis entry expired -> fresh SAS minted!
    vi.advanceTimersByTime(15_000);
    const hls3 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=playlist&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    const hlsUrl3 = (await hls3.text()).split("\n").find((l) => l.startsWith("https://"))!;
    expect(hlsUrl3).not.toBe(hlsUrl1);
    expect(Date.parse(new URL(hlsUrl3).searchParams.get("se")!) - Date.now()).toBeGreaterThanOrEqual(298_000);

    // 2. When VIDEO_PLAYBACK_SAS_TTL_SECONDS=180 (<= 250s renewal margin), HLS direct URL cache is bypassed.
    mockRedis.store.clear();
    vi.stubEnv("VIDEO_PLAYBACK_SAS_TTL_SECONDS", "180");
    const shortHls = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=playlist&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(shortHls.status).toBe(200);
    expect([...mockRedis.store.keys()].some((k) => k.includes(":playback:url:v2:"))).toBe(false);

    // 3. Direct getCachedPlaybackUrl refuses near-expiry entry even if still in Redis.
    vi.stubEnv("VIDEO_DIRECT_HLS_MEDIA", undefined);
    vi.stubEnv("VIDEO_PLAYBACK_SAS_TTL_SECONDS", undefined);
    const baseNow = Date.now();
    const blobName = `robotics-starter/week-1/${uploadId}.mp4`;
    const target = buildProtectedPlaybackUrl(TEST_AZURE, blobName, "video/mp4", new Date(baseNow), 120);
    const urlParams = {
      uploadId,
      uploadFingerprint: "fp-test",
      invalidationVersion: "0",
      accountName: TEST_AZURE.accountName,
      containerName: TEST_AZURE.containerName,
      endpointSuffix: TEST_AZURE.endpointSuffix,
      blobName,
      contentType: "video/mp4",
      stripContainer: false,
      cacheControl: "private, no-store",
      sasTtlSeconds: 120,
    };
    await setCachedPlaybackUrl(urlParams, target, baseNow);
    expect((await getCachedPlaybackUrl(urlParams, baseNow + 10_000))?.url).toBe(target.url);
    expect(await getCachedPlaybackUrl(urlParams, baseNow + 75_000)).toBeNull();
  });

  it("isolates cache keys across roles, trimmed studentId, CDN/endpoint/renditions, HEAD/media/playlist, and disabled cache", async () => {
    const { uploadId, parentToken, adminToken } = await seedPlayableRecording();
    const ctx = { params: Promise.resolve({ uploadId }) };

    // 1. Trimmed studentId for PARENT normalizes cleanly; arbitrary staff ?studentId is ignored (no key spray!).
    const parentMaster = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=master&studentId=%20stu_cache_1%20`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(parentMaster.status).toBe(200);
    expect(await parentMaster.text()).toContain("stream=playlist&height=240&studentId=stu_cache_1");

    const adminMaster1 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=master&studentId=spray-a`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    const adminMaster2 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=master&studentId=spray-b`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    const adminBody1 = await adminMaster1.text();
    expect(adminBody1).not.toContain("spray-a");
    expect(await adminMaster2.text()).toBe(adminBody1);
    const m3u8Keys = [...mockRedis.store.keys()].filter((k) => k.includes(":playback:m3u8:v2:"));
    // Only 2 master keys total: one for PARENT (stu_cache_1) and one shared staff key (no studentId)!
    expect(m3u8Keys).toHaveLength(2);

    // 2. Relative playlist, HEAD, stream=info, and stream=media all work with private no-store headers.
    const relPl = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=playlist&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(relPl.status).toBe(200);
    const relText = await relPl.text();
    expect(relText).toContain("stream=media&height=240&studentId=stu_cache_1");
    expect(relText).not.toContain("sig=");

    const infoRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=info&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(infoRes.status).toBe(200);
    expect(await infoRes.json()).toEqual({ adaptive: true, expiresIn: 1800 });

    const headRes = await headBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=media&height=240&studentId=stu_cache_1`, {
        method: "HEAD",
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(headRes.status).toBe(307);
    expect(headRes.headers.get("cache-control")).toBe("private, no-store");
    expect(headRes.headers.get("location")).toContain(".hls-240.ts");

    // 3. Changing CDN endpoint or endpointSuffix misses the old URL cache cleanly.
    vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai");
    const cdnRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?stream=media&height=240&studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(new URL(cdnRes.headers.get("location")!).origin).toBe("https://media.thinkova.ai");
    vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", undefined);

    // 4. Fingerprint distinguishes etag, storageAccount, containerName, and exact rendition range tuples.
    const saved = (await dbManager.schools.getVideoUpload(uploadId))!;
    const baseFp = playbackUploadFingerprint(saved);
    expect(playbackUploadFingerprint({ ...saved, etag: '"etag-v2"' })).not.toBe(baseFp);
    expect(playbackUploadFingerprint({ ...saved, containerName: "other-container" })).not.toBe(baseFp);
    expect(
      playbackUploadFingerprint({
        ...saved,
        renditions: [{ height: 240, bandwidth: 320000, size: 2256, file: "test.ts", ranges: [[4, 1800], [1, 456]] }],
      }),
    ).not.toBe(baseFp);

    // 5. PENDING_REVIEW admin preview never writes to Redis; VIDEO_PLAYBACK_CACHE_ENABLED=false makes zero Redis calls.
    mockRedis.store.clear();
    mockRedis.commands.length = 0;
    await dbManager.schools.upsertVideoUpload({ ...saved, status: "PENDING_REVIEW", approvalRequired: true });
    const previewRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    expect(previewRes.status).toBe(307);
    expect(mockRedis.store.size).toBe(0);
    expect(mockRedis.commands).toHaveLength(0);

    await dbManager.schools.upsertVideoUpload({ ...saved, status: "READY", approvalRequired: false });
    vi.stubEnv("VIDEO_PLAYBACK_CACHE_ENABLED", "false");
    const disabledRes = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      ctx,
    );
    expect(disabledRes.status).toBe(307);
    expect(mockRedis.commands).toHaveLength(0);
  });

  it("short-circuits Redis outages with a cooldown circuit breaker and recovers automatically", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T10:00:00.000Z"));
    vi.stubEnv("VIDEO_PLAYBACK_REDIS_COOLDOWN_MS", "5000");
    const { uploadId, parentToken } = await seedPlayableRecording();
    const ctx = { params: Promise.resolve({ uploadId }) };

    // Simulate a Redis timeout/abort outage.
    mockRedis.setFailMode("abort");
    const r1 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(r1.status).toBe(307);
    expect(r1.headers.get("location")).toContain("sig=");
    expect(isPlaybackCacheCircuitOpen()).toBe(true);
    // Only ONE Redis attempt was made (version GET tripped the circuit breaker; url GET/SET were skipped!).
    expect(mockRedis.commands).toHaveLength(1);

    // Subsequent requests during cooldown incur ZERO Redis calls.
    const r2 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(r2.status).toBe(307);
    expect(mockRedis.commands).toHaveLength(1);

    // After cooldown elapses and Redis recovers, caching resumes automatically.
    mockRedis.setFailMode("none");
    vi.advanceTimersByTime(5_100);
    expect(isPlaybackCacheCircuitOpen()).toBe(false);
    const r3 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(r3.status).toBe(307);
    expect(mockRedis.commands.length).toBeGreaterThan(1);
    expect([...mockRedis.store.keys()].some((k) => k.includes(":playback:url:v2:"))).toBe(true);

    // Corrupt Redis JSON also fails open cleanly without breaking playback.
    mockRedis.setFailMode("corrupt");
    const r4 = await getBlobVideo(
      new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cache_1`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      }),
      ctx,
    );
    expect(r4.status).toBe(307);
    expect(r4.headers.get("location")).toContain("sig=");
  });
});
