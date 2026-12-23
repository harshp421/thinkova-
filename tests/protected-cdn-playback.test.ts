import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEnv, promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager, dbRouter } from "../backend/database/client";
import { SESSION_COOKIE_NAME } from "../backend/lib/auth-session";
import {
  buildProtectedPlaybackUrl,
  getVideoCdnConfig,
  validateCdnPlaybackEndpoint,
} from "../backend/lib/video-cdn";
import { generateBlobSas, type AzureBlobConfig } from "../backend/lib/video-storage";
import { createVideoUpload, videoUploadUrl } from "../backend/lib/video-uploads";
import {
  GET as getBlobVideo,
  HEAD as headBlobVideo,
} from "../backend/app/api/learning/videos/blob/[uploadId]/route";
import { ensureFastStartMp4, smallerMp4 } from "../backend/recordings/compress";
import { inspectPlaybackFormat, isMp4FastStart } from "../backend/recordings/probe";
import { createTestSession } from "./fixtures";

const runExec = promisify(execFile);

const TEST_AZURE_CONFIG: AzureBlobConfig = {
  accountName: "thinkovastorage",
  accountKey: Buffer.from("protected-cdn-playback-test-key-0123456789").toString("base64"),
  containerName: "thinkova-videos",
  endpointSuffix: "core.windows.net",
  isPublicContainer: false,
};

function verifyAzureSasAgainstCanonical(
  config: AzureBlobConfig,
  blobName: string,
  searchParams: URLSearchParams
): boolean {
  const sp = searchParams.get("sp") ?? "";
  const st = searchParams.get("st") ?? "";
  const se = searchParams.get("se") ?? "";
  const spr = searchParams.get("spr") ?? "";
  const sv = searchParams.get("sv") ?? "";
  const sr = searchParams.get("sr") ?? "";
  const rscc = searchParams.get("rscc") ?? "";
  const rscd = searchParams.get("rscd") ?? "";
  const rsct = searchParams.get("rsct") ?? "";
  const sig = searchParams.get("sig") ?? "";

  if (!sp || !se || !sig || sv !== "2021-12-02" || sr !== "b" || spr !== "https") {
    return false;
  }

  const normalizedBlob = blobName.replace(/^\/+/, "");
  const canonicalizedResource = `/blob/${config.accountName}/${config.containerName}/${normalizedBlob}`;
  const stringToSign = [
    sp,
    st,
    se,
    canonicalizedResource,
    "",
    "",
    spr,
    sv,
    sr,
    "",
    "",
    rscc,
    rscd,
    "",
    "",
    rsct,
  ].join("\n");

  const expectedSig = crypto
    .createHmac("sha256", Buffer.from(config.accountKey, "base64"))
    .update(stringToSign, "utf-8")
    .digest("base64");

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createRealisticCdnEdgeFetch(params: {
  config: AzureBlobConfig;
  blobName: string;
  payload: Uint8Array;
  expectedOrigin: string;
  expectedPath: string;
  mode?:
    | "valid"
    | "anon_409_public_access_disabled"
    | "anon_409_other_error"
    | "public_post_warm"
    | "public_cache_header"
    | "ignore_range"
    | "stale_expired";
}): typeof fetch {
  const mode = params.mode ?? "valid";
  let cacheWarmed = false;

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin !== params.expectedOrigin || url.pathname !== params.expectedPath) {
      return new Response("Not Found", { status: 404 });
    }

    const qs = url.searchParams;
    const hasSas = qs.has("sig") || qs.has("sp") || qs.has("se");
    if (!hasSas) {
      if (mode === "public_post_warm" && cacheWarmed) {
        return new Response(params.payload.slice(0), {
          status: 200,
          headers: {
            "Content-Type": "video/mp4",
            "Accept-Ranges": "bytes",
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
      if (mode === "anon_409_public_access_disabled") {
        return new Response(
          '<?xml version="1.0" encoding="utf-8"?><Error><Code>PublicAccessNotPermitted</Code><Message>Public access is not permitted on this storage account.</Message></Error>',
          { status: 409, headers: { "Content-Type": "application/xml" } }
        );
      }
      if (mode === "anon_409_other_error") {
        return new Response("<Error><Code>LeaseLost</Code></Error>", {
          status: 409,
          headers: { "Content-Type": "application/xml" },
        });
      }
      return new Response("AuthenticationFailed", {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    if (!verifyAzureSasAgainstCanonical(params.config, params.blobName, qs)) {
      return new Response("SignatureFailed", { status: 403 });
    }

    const sp = qs.get("sp") ?? "";
    if (!sp.includes("r")) {
      return new Response("AuthorizationPermissionMismatch", { status: 403 });
    }

    const expiryMs = Date.parse(qs.get("se") ?? "");
    if (!Number.isFinite(expiryMs) || (expiryMs <= Date.now() && mode !== "stale_expired")) {
      return new Response("SasExpired", { status: 403 });
    }

    cacheWarmed = true;

    const cacheControl =
      mode === "public_cache_header"
        ? "public, max-age=3600"
        : qs.get("rscc") || "private, no-store";
    const contentType = qs.get("rsct") || "application/octet-stream";

    const headersObj: Record<string, string> = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
    };
    if (qs.get("rscd")) headersObj["Content-Disposition"] = qs.get("rscd")!;

    const rangeHeader = new Headers(init?.headers).get("range");
    if (rangeHeader && mode !== "ignore_range") {
      const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${params.payload.byteLength}` },
        });
      }
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), params.payload.byteLength - 1) : params.payload.byteLength - 1;
      if (start > end || start >= params.payload.byteLength) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${params.payload.byteLength}` },
        });
      }
      const slice = params.payload.slice(start, end + 1);
      return new Response(slice, {
        status: 206,
        headers: {
          ...headersObj,
          "Content-Range": `bytes ${start}-${end}/${params.payload.byteLength}`,
          "Content-Length": String(slice.byteLength),
        },
      });
    }

    return new Response(params.payload.slice(0), {
      status: 200,
      headers: {
        ...headersObj,
        "Content-Length": String(params.payload.byteLength),
      },
    });
  }) as typeof fetch;
}

describe("Protected CDN Playback, Auth, Format & Range Seeking", () => {
  let tempDir = "";

  beforeEach(() => {
    dbRouter.setDomainRoute("schools", "memory");
    dbRouter.setDomainRoute("commerce", "memory");
    dbManager.memory.clearAll();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  describe("1. CDN Configuration & 30-min Create-Only Upload SAS Isolation", () => {
    it("rejects insecure CDN URLs, invalid TTLs, and public cache-control directives", () => {
      for (const badEndpoint of [
        "http://cdn.thinkova.ai",
        "https://user:pass@cdn.thinkova.ai",
        "https://cdn.thinkova.ai?token=1",
        "https://cdn.thinkova.ai#frag",
        "https://cdn.thinkova.ai/media/../secret",
        "not-a-url",
      ]) {
        vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", badEndpoint);
        expect(() => getVideoCdnConfig()).toThrow();
      }
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai/");

      for (const badTtl of ["0", "59", "7201", "abc", "-10"]) {
        vi.stubEnv("VIDEO_PLAYBACK_SAS_TTL_SECONDS", badTtl);
        expect(() => getVideoCdnConfig()).toThrow();
      }
      vi.stubEnv("VIDEO_PLAYBACK_SAS_TTL_SECONDS", "900");

      for (const badCache of ["public, max-age=3600", "private, s-maxage=600", "max-age=60"]) {
        vi.stubEnv("VIDEO_PLAYBACK_CACHE_CONTROL", badCache);
        expect(() => getVideoCdnConfig()).toThrow();
      }
    });

    it("signs short-lived read-only CDN playback SAS while keeping 30-min create-only UUID upload SAS on direct Blob", async () => {
      vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", TEST_AZURE_CONFIG.accountName);
      vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", TEST_AZURE_CONFIG.accountKey);
      vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", TEST_AZURE_CONFIG.containerName);
      vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://thinkova-cdn.z01.azurefd.net/edge/");
      vi.stubEnv("AZURE_VIDEO_CDN_STRIP_CONTAINER", "true");
      vi.stubEnv("VIDEO_PLAYBACK_SAS_TTL_SECONDS", "900");

      const now = new Date();
      const ticket = await createVideoUpload({
        ownerUserId: "tutor_cdn_1",
        courseId: "robotics-starter",
        batchId: "batch_cdn_1",
        weekNumber: 2,
        originalFileName: "lab.mp4",
        contentType: "video/mp4",
        sizeBytes: 2048,
        ext: ".mp4",
      });

      expect(ticket.upload.id).toMatch(/^[a-f0-9-]{36}$/);
      expect(ticket.upload.blobName).toBe(`robotics-starter/week-2/${ticket.upload.id}.mp4`);

      const uploadSas = new URL(ticket.uploadUrl!);
      expect(uploadSas.hostname).toBe("thinkovastorage.blob.core.windows.net");
      expect(uploadSas.pathname).toBe(`/thinkova-videos/robotics-starter/week-2/${ticket.upload.id}.mp4`);
      expect(uploadSas.searchParams.get("sp")).toBe("c");
      expect(uploadSas.searchParams.get("spr")).toBe("https");
      const uploadTtlMs = Date.parse(uploadSas.searchParams.get("se")!) - now.getTime();
      expect(uploadTtlMs).toBeGreaterThan(28 * 60_000);
      expect(uploadTtlMs).toBeLessThanOrEqual(30 * 60_000 + 2_000);

      const playback = buildProtectedPlaybackUrl(
        TEST_AZURE_CONFIG,
        ticket.upload.blobName,
        "video/mp4",
        now
      );
      expect(playback.viaCdn).toBe(true);
      const playbackUrl = new URL(playback.url);
      expect(playbackUrl.origin).toBe("https://thinkova-cdn.z01.azurefd.net");
      expect(playbackUrl.pathname).toBe(`/edge/robotics-starter/week-2/${ticket.upload.id}.mp4`);
      expect(playbackUrl.searchParams.get("sp")).toBe("r");
      expect(playbackUrl.searchParams.get("spr")).toBe("https");
      expect(playbackUrl.searchParams.get("rscc")).toBe("private, no-store");
      expect(playbackUrl.searchParams.get("rsct")).toBe("video/mp4");
      expect(playbackUrl.searchParams.get("rscd")).toBe("inline");

      const playbackTtlMs = Date.parse(playbackUrl.searchParams.get("se")!) - now.getTime();
      expect(playbackTtlMs).toBeGreaterThan(14 * 60_000);
      expect(playbackTtlMs).toBeLessThanOrEqual(15 * 60_000 + 2_000);

      // Even with stripContainer=true, Azure validates the signature against /blob/<account>/<container>/<blob>.
      expect(
        verifyAzureSasAgainstCanonical(TEST_AZURE_CONFIG, ticket.upload.blobName, playbackUrl.searchParams)
      ).toBe(true);
    });
  });

  describe("2. Viewer Authorization & Cache Headers on /api/learning/videos/blob/[uploadId]", () => {
    it("enforces strict RBAC, studentId scoping, revocation, and private no-store redirect headers on GET & HEAD", async () => {
      vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", TEST_AZURE_CONFIG.accountName);
      vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", TEST_AZURE_CONFIG.accountKey);
      vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", TEST_AZURE_CONFIG.containerName);
      vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai");

      await dbManager.schools.upsertTutor({
        id: "tut_cdn",
        userId: "tut_cdn",
        fullName: "CDN Tutor",
        email: "tutor.cdn@thinkova.ai",
        phone: "9999900001",
        backgroundVerified: true,
        status: "ACTIVE",
        createdAt: new Date(),
      });
      await dbManager.schools.upsertBatch({
        id: "batch_cdn",
        schoolId: "sch_cdn",
        tutorId: "tut_cdn",
        batchCode: "BATCH-CDN-1",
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
        { id: "bca_cdn", batchId: "batch_cdn", courseId: "robotics-starter", status: "ACTIVE" },
        "schools"
      );

      const uploadId = crypto.randomUUID();
      const blobName = `robotics-starter/week-1/${uploadId}.mp4`;
      await dbManager.schools.upsertVideoUpload({
        id: uploadId,
        ownerUserId: "tut_cdn",
        courseId: "robotics-starter",
        batchId: "batch_cdn",
        weekNumber: 1,
        storage: "azure_blob",
        blobName,
        storageAccount: TEST_AZURE_CONFIG.accountName,
        containerName: TEST_AZURE_CONFIG.containerName,
        originalFileName: "lesson.mp4",
        contentType: "video/mp4",
        sizeBytes: 4096,
        status: "READY",
        renditions:[{height:240,bandwidth:320000,size:2256,file:"test.ts",ranges:[[4,1880],[1,376]]}],
        etag: '"etag-cdn-1"',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 60_000),
        completedAt: new Date(),
      });
      await dbManager.schools.upsertCourseVideo({
        id: "vid_robotics-starter_batch_cdn_w1",
        courseId: "robotics-starter",
        batchId: "batch_cdn",
        weekNumber: 1,
        title: "Week 1 Recording",
        videoUrl: videoUploadUrl(uploadId),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const tutorToken = await createTestSession({
        userId: "tut_cdn",
        email: "tutor.cdn@thinkova.ai",
        username: "tut_cdn",
        fullName: "CDN Tutor",
        role: "TUTOR",
      });
      const adminToken = await createTestSession({
        userId: "adm_cdn",
        email: "admin.cdn@thinkova.ai",
        username: "adm_cdn",
        fullName: "CDN Admin",
        role: "SUPER_ADMIN",
      });
      const parentToken = await createTestSession({
        userId: "par_cdn",
        email: "parent.cdn@example.test",
        username: "par_cdn",
        fullName: "CDN Parent",
        role: "PARENT",
      });
      const otherParentToken = await createTestSession({
        userId: "par_other",
        email: "other.cdn@example.test",
        username: "par_other",
        fullName: "Other Parent",
        role: "PARENT",
      });

      await dbManager.commerce.upsertStudent({
        id: "stu_cdn_1",
        parentUserId: "par_cdn",
        fullName: "Enrolled Learner",
        schoolUid: "SCH-1",
        currentGrade: 6,
        createdAt: new Date(),
      });
      await dbManager.commerce.upsertEnrollment({
        id: "enr_cdn_1",
        studentId: "stu_cdn_1",
        cohortBatchId: "batch_cdn",
        courseId: "robotics-starter",
        schoolUid: "SCH-1",
        paymentPlan: "FULL",
        status: "ENROLLED",
        currentLevel: 1,
        enrolledAt: new Date(),
      });

      const ctx = { params: Promise.resolve({ uploadId }) };

      // Unauthenticated -> 401 + no-store
      const unauthRes = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`),
        ctx
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");

      // Invalid UUID -> 404 + no-store
      const badUuidRes = await getBlobVideo(
        new NextRequest("http://localhost:3000/api/learning/videos/blob/not-a-uuid", {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
        }),
        { params: Promise.resolve({ uploadId: "not-a-uuid" }) }
      );
      expect(badUuidRes.status).toBe(404);
      expect(badUuidRes.headers.get("cache-control")).toBe("private, no-store");

      // Other parent (even passing enrolled child's studentId) -> 404
      const wrongParentRes = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cdn_1`, {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${otherParentToken}` },
        }),
        ctx
      );
      expect(wrongParentRes.status).toBe(404);

      // Enrolled parent passing wrong studentId -> 404
      const wrongStudentRes = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_nonexistent`, {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
        }),
        ctx
      );
      expect(wrongStudentRes.status).toBe(404);

      // Enrolled parent with valid studentId -> 307 to CDN + security headers (GET & HEAD)
      for (const handler of [getBlobVideo, headBlobVideo]) {
        const okRes = await handler(
          new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}?studentId=stu_cdn_1`, {
            method: handler === headBlobVideo ? "HEAD" : "GET",
            headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
          }),
          ctx
        );
        expect(okRes.status).toBe(307);
        expect(okRes.headers.get("cache-control")).toBe("private, no-store");
        expect(okRes.headers.get("pragma")).toBe("no-cache");
        expect(okRes.headers.get("referrer-policy")).toBe("no-referrer");
        expect(okRes.headers.get("vary")).toContain("Cookie");
        const location = new URL(okRes.headers.get("location")!);
        expect(location.origin).toBe("https://media.thinkova.ai");
        expect(location.searchParams.get("sp")).toBe("r");
        expect(location.searchParams.get("rscc")).toBe("private, no-store");
      }

      const view=(query:string,id:string=uploadId)=>getBlobVideo(new NextRequest("http://localhost"+videoUploadUrl(id)+"?"+query,{headers:{Cookie:SESSION_COOKIE_NAME+"="+parentToken}}),{params:Promise.resolve({uploadId:id})});
      expect((await view("stream=info","-".repeat(36))).status).toBe(404);
      const master=await view("stream=master&studentId=stu_cdn_1");
      expect(master.headers.get("cache-control")).toBe("private, no-store");
      expect(await master.text()).toContain("stream=playlist&height=240&studentId=stu_cdn_1");
      const playlist=await (await view("stream=playlist&height=240")).text();
      expect(playlist).toContain("#EXT-X-BYTERANGE:376@1880");
      expect(playlist).not.toContain("sig=");
      expect((await view("stream=media&height=360")).status).toBe(404);
      expect((await view("stream=media&height=240&studentId=wrong")).status).toBe(404);
      const media=await view("stream=media&height=240");
      expect(media.status).toBe(307);
      const signed=new URL(media.headers.get("location")!);
      expect(signed.pathname).toContain(uploadId+".mp4.hls-240.ts");
      expect(signed.searchParams.get("sp")).toBe("r");
      expect(Math.abs(Date.parse(signed.searchParams.get("se")!)-Date.now()-1800000)).toBeLessThan(5000);
      // Assigned tutor -> 307; then deactivate assignment -> 404
      const tutorOk = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
          headers: { Authorization: `Bearer ${tutorToken}` },
        }),
        ctx
      );
      expect(tutorOk.status).toBe(307);

      await dbRouter.upsert(
        "batch_course_assignments",
        { id: "bca_cdn", batchId: "batch_cdn", courseId: "robotics-starter", status: "INACTIVE" },
        "schools"
      );
      const tutorRevoked = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
          headers: { Authorization: `Bearer ${tutorToken}` },
        }),
        ctx
      );
      expect(tutorRevoked.status).toBe(404);

      // SUPER_ADMIN -> 307; then UNPUBLISHED -> 404
      const adminOk = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        ctx
      );
      expect(adminOk.status).toBe(307);

      const savedUpload = await dbManager.schools.getVideoUpload(uploadId);
      await dbManager.schools.upsertVideoUpload({ ...savedUpload!, status: "UNPUBLISHED" });
      const unpublishedRes = await getBlobVideo(
        new NextRequest(`http://localhost:3000/api/learning/videos/blob/${uploadId}`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        ctx
      );
      expect(unpublishedRes.status).toBe(404);
    });
  });

  describe("3. CDN Edge Validation (Auth, Expiry, Range Seeking, Cache Isolation)", () => {
    const blobName = "robotics-starter/week-1/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.mp4";
    const payload = new Uint8Array(512).map((_, idx) => idx % 251);

    it("passes all 7 CDN edge checks when signature, expiry, 206 byte ranges, and private no-store cache headers are enforced", async () => {
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai");
      vi.stubEnv("AZURE_VIDEO_CDN_STRIP_CONTAINER", "false");

      const report = await validateCdnPlaybackEndpoint({
        config: TEST_AZURE_CONFIG,
        blobName,
        contentType: "video/mp4",
        fetchImpl: createRealisticCdnEdgeFetch({
          config: TEST_AZURE_CONFIG,
          blobName,
          payload,
          expectedOrigin: "https://media.thinkova.ai",
          expectedPath: `/${TEST_AZURE_CONFIG.containerName}/${blobName}`,
          mode: "valid",
        }),
      });

      expect(report.viaCdn).toBe(true);
      expect(report.endpoint).toBe(`https://media.thinkova.ai/${TEST_AZURE_CONFIG.containerName}/${blobName}`);
      expect(report.ok).toBe(true);
      expect(report.checks.map((c) => c.name)).toEqual([
        "url_and_sas_policy",
        "anonymous_denied",
        "tampered_signature_denied",
        "create_only_sas_denied",
        "expired_sas_denied",
        "range_seeking_and_cache_headers",
        "post_warm_anonymous_denied",
      ]);
      expect(report.checks.every((c) => c.ok)).toBe(true);
    });

    it.each([
      ["public_post_warm", "post_warm_anonymous_denied"],
      ["public_cache_header", "range_seeking_and_cache_headers"],
      ["ignore_range", "range_seeking_and_cache_headers"],
      ["stale_expired", "expired_sas_denied"],
    ] as const)("detects misconfigured CDN edge behavior (%s -> %s fails)", async (mode, failedCheckName) => {
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai");
      const report = await validateCdnPlaybackEndpoint({
        config: TEST_AZURE_CONFIG,
        blobName,
        contentType: "video/mp4",
        fetchImpl: createRealisticCdnEdgeFetch({
          config: TEST_AZURE_CONFIG,
          blobName,
          payload,
          expectedOrigin: "https://media.thinkova.ai",
          expectedPath: `/${TEST_AZURE_CONFIG.containerName}/${blobName}`,
          mode,
        }),
      });

      expect(report.ok).toBe(false);
      const check = report.checks.find((c) => c.name === failedCheckName);
      expect(check?.ok).toBe(false);
    });

    it("accepts Azure 409 PublicAccessNotPermitted as anonymous denial and rejects unrelated 409 responses", async () => {
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", "https://media.thinkova.ai");

      const disabledReport = await validateCdnPlaybackEndpoint({
        config: TEST_AZURE_CONFIG,
        blobName,
        contentType: "video/mp4",
        fetchImpl: createRealisticCdnEdgeFetch({
          config: TEST_AZURE_CONFIG,
          blobName,
          payload,
          expectedOrigin: "https://media.thinkova.ai",
          expectedPath: `/${TEST_AZURE_CONFIG.containerName}/${blobName}`,
          mode: "anon_409_public_access_disabled",
        }),
      });
      expect(disabledReport.ok).toBe(true);
      expect(disabledReport.checks.find((c) => c.name === "anonymous_denied")).toMatchObject({ ok: true, status: 409 });
      expect(disabledReport.checks.find((c) => c.name === "post_warm_anonymous_denied")).toMatchObject({ ok: true, status: 409 });

      const other409Report = await validateCdnPlaybackEndpoint({
        config: TEST_AZURE_CONFIG,
        blobName,
        contentType: "video/mp4",
        fetchImpl: createRealisticCdnEdgeFetch({
          config: TEST_AZURE_CONFIG,
          blobName,
          payload,
          expectedOrigin: "https://media.thinkova.ai",
          expectedPath: `/${TEST_AZURE_CONFIG.containerName}/${blobName}`,
          mode: "anon_409_other_error",
        }),
      });
      expect(other409Report.ok).toBe(false);
      expect(other409Report.checks.find((c) => c.name === "anonymous_denied")?.ok).toBe(false);
    });
  });

  describe("4. Real FFmpeg & FFprobe Playback Format & Faststart Verification", () => {
    async function ensureMediaBinaries() {
      if (!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH) {
        const rawEnv = await fs.readFile(path.resolve("backend/.env"), "utf8").catch(() => "");
        if (rawEnv) {
          const parsed = parseEnv(rawEnv);
          if (parsed.FFMPEG_PATH && !process.env.FFMPEG_PATH) vi.stubEnv("FFMPEG_PATH", parsed.FFMPEG_PATH);
          if (parsed.FFPROBE_PATH && !process.env.FFPROBE_PATH) vi.stubEnv("FFPROBE_PATH", parsed.FFPROBE_PATH);
        }
      }
      return {
        ffmpeg: process.env.FFMPEG_PATH || "ffmpeg",
        ffprobe: process.env.FFPROBE_PATH || "ffprobe",
      };
    }

    it.skipIf(process.env.THINKOVA_STRESS !== "1")("saturates the encoder and verifies concurrent simulated CDN seeks", async () => {
      const { ffmpeg } = await ensureMediaBinaries();
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "thinkova-encode-load-"));
      const input = path.join(tempDir, "source.mp4");
      await runExec(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=440", "-t", "12", "-c:v", "libx264", "-threads", "2",
        "-preset", "ultrafast", "-crf", "15", "-c:a", "aac", input], { windowsHide: true });
      const signal = new AbortController().signal;
      const encode = (index: number) => smallerMp4(input, path.join(tempDir, index + ".mp4"), signal);
      const start = performance.now();
      const burst = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => encode(index)));
      const files: string[] = [];
      const rejected: number[] = [];
      for (const [index, result] of burst.entries()) {
        if (result.status === "fulfilled") files.push(result.value);
        else {
          expect(result.reason.message).toContain("encoder queue is full");
          rejected.push(index);
        }
      }
      expect(rejected).toHaveLength(3);
      const burstMs = Math.round(performance.now() - start);
      files.push(...await Promise.all(rejected.map(encode)));
      const totalMs = Math.round(performance.now() - start);
      for (const file of files) {
        const media = await inspectPlaybackFormat(file, "video/mp4", signal);
        expect(media?.isBrowserPlayable).toBe(true);
        expect(media?.metadata).toMatchObject({ width: 1920, height: 1080, hasAudio: true, fastStart: true });
        expect(media?.metadata.durationSeconds).toBeCloseTo(12, 0);
      }
      const payload = await fs.readFile(files[0]!);
      const origin = "https://media.example.test";
      vi.stubEnv("AZURE_VIDEO_CDN_ENDPOINT", origin);
      vi.stubEnv("AZURE_VIDEO_CDN_STRIP_CONTAINER", "false");
      const blobName = "stress/week-1/" + crypto.randomUUID() + ".mp4";
      const edge = createRealisticCdnEdgeFetch({ config: TEST_AZURE_CONFIG, blobName, payload,
        expectedOrigin: origin, expectedPath: "/" + TEST_AZURE_CONFIG.containerName + "/" + blobName });
      const seekStart = performance.now();
      for (let round = 0; round < 25; round++) {
        await Promise.all(Array.from({ length: 20 }, async (_, index) => {
          const offset = ((round * 20 + index) * 65536) % (payload.length - 65536);
          const signed = buildProtectedPlaybackUrl(TEST_AZURE_CONFIG, blobName, "video/mp4");
          const reply = await edge(signed.url, { headers: { Range: "bytes=" + offset + "-" + (offset + 65535) } });
          expect(reply.status).toBe(206);
          expect(reply.headers.get("cache-control")).toBe("private, no-store");
          expect(Buffer.from(await reply.arrayBuffer()).equals(payload.subarray(offset, offset + 65536))).toBe(true);
        }));
      }
      console.log({ burstMs, totalMs, retried: rejected.length, inputBytes: (await fs.stat(input)).size,
        storedBytes: payload.length, simulatedSeeks: 500, seekMs: Math.round(performance.now() - seekStart) });
    }, 240000);

    it("detects non-faststart MP4s and produces faststart browser-playable H.264/yuv420p/AAC MP4s", async () => {
      const { ffmpeg } = await ensureMediaBinaries();
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "thinkova-cdn-ffmpeg-"));
      const controller = new AbortController();

      // 1) Non-faststart MP4 (high CRF so lossless faststart remux branch is also exercised)
      const nonFastStartInput = path.join(tempDir, "no-faststart.mp4");
      await runExec(ffmpeg, [
        "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=440",
        "-t", "1",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "38",
        "-c:a", "aac", "-b:a", "64k",
        nonFastStartInput,
      ]);

      expect(await isMp4FastStart(nonFastStartInput)).toBe(false);
      const preInspection = await inspectPlaybackFormat(nonFastStartInput, "video/mp4", controller.signal);
      expect(preInspection?.isBrowserPlayable).toBe(false);
      expect(preInspection?.needsFastStartRemux).toBe(true);
      expect(preInspection?.metadata).toMatchObject({
        videoCodec: "h264",
        audioCodec: "aac",
        pixelFormat: "yuv420p",
        fastStart: false,
      });

      const directRemux = path.join(tempDir, "direct-remux.mp4");
      await ensureFastStartMp4(nonFastStartInput, directRemux, controller.signal);
      expect(await isMp4FastStart(directRemux)).toBe(true);

      const normalizedNonFastStart = await smallerMp4(
        nonFastStartInput,
        path.join(tempDir, "normalized-faststart.mp4"),
        controller.signal
      );
      const postFastStart = await inspectPlaybackFormat(normalizedNonFastStart, "video/mp4", controller.signal);
      expect(postFastStart?.isBrowserPlayable).toBe(true);
      expect(postFastStart?.metadata.fastStart).toBe(true);
      expect(postFastStart?.metadata.videoCodec).toBe("h264");
      expect(postFastStart?.metadata.pixelFormat).toBe("yuv420p");

      // 2) Non-browser-playable yuv444p tiny MP4 must NOT fall back to unplayable input
      const yuv444Input = path.join(tempDir, "yuv444p.mp4");
      await runExec(ffmpeg, [
        "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=24",
        "-f", "lavfi", "-i", "sine=frequency=440",
        "-t", "1",
        "-c:v", "libx264", "-pix_fmt", "yuv444p", "-crf", "45",
        "-c:a", "aac", "-b:a", "48k", "-movflags", "+faststart",
        yuv444Input,
      ]);
      const yuv444Inspection = await inspectPlaybackFormat(yuv444Input, "video/mp4", controller.signal);
      expect(yuv444Inspection?.isBrowserPlayable).toBe(false);
      expect(yuv444Inspection?.needsFastStartRemux).toBe(false);

      const normalizedYuv444 = await smallerMp4(
        yuv444Input,
        path.join(tempDir, "normalized-yuv420p.mp4"),
        controller.signal
      );
      expect(normalizedYuv444).not.toBe(yuv444Input);
      const yuv420Result = await inspectPlaybackFormat(normalizedYuv444, "video/mp4", controller.signal);
      expect(yuv420Result?.isBrowserPlayable).toBe(true);
      expect(yuv420Result?.metadata).toMatchObject({
        videoCodec: "h264",
        pixelFormat: "yuv420p",
        audioCodec: "aac",
        fastStart: true,
      });

      // 3) Already browser-playable faststart MP4 preserves size <= inputSize
      const cleanInput = path.join(tempDir, "clean-faststart.mp4");
      await runExec(ffmpeg, [
        "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=440",
        "-t", "1",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "36",
        "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart",
        cleanInput,
      ]);
      const cleanSize = (await fs.stat(cleanInput)).size;
      const normalizedClean = await smallerMp4(
        cleanInput,
        path.join(tempDir, "normalized-clean.mp4"),
        controller.signal
      );
      expect((await fs.stat(normalizedClean)).size).toBeLessThanOrEqual(cleanSize);
      const cleanResult = await inspectPlaybackFormat(normalizedClean, "video/mp4", controller.signal);
      expect(cleanResult?.isBrowserPlayable).toBe(true);
      expect(cleanResult?.metadata.fastStart).toBe(true);
    }, 60_000);
  });
});
