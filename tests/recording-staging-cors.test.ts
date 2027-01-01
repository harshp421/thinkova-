import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, chmod, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { VideoUploadEntity } from "../backend/database/types";
import {
  assertStagedSourceChunks, queueSourceUpload, readVerifiedSourceChunk, receiveSourceChunk, sourceDigest, sourceDirectory,
} from "../backend/recordings/source-chunks";
import { checkSharedStagingVolume, createSourceDirectory } from "../backend/recordings/staging-volume";
import { recordingFailure } from "../backend/recordings/job-failure";
import * as review from "../backend/recordings/review";
import { dbManager, dbRouter } from "../backend/database/client";
import { createTestSession } from "./fixtures";
import { SESSION_COOKIE_NAME } from "../backend/lib/auth-session";
import { config, proxy } from "../backend/middleware";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { OPTIONS as uploadOptions, PUT as uploadBytes } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { POST as acceptUpload } from "../backend/app/api/tutor/videos/upload/route";

describe("Recording source staging volume & chunk verification", () => {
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
});

describe("Video API CORS with virtual authenticated sessions", () => {
  const API = "https://api.thinkova.test";
  const DASHBOARD = "https://tutor.thinkova.test";
  const PATH = "/api/tutor/videos/upload";

  function request(method: string, origin = DASHBOARD, token?: string, extra: Record<string, string> = {}) {
    return new NextRequest(`${API}${PATH}`, {
      method,
      headers: { Origin: origin, ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  }

  beforeEach(() => {
    dbRouter.setDomainRoute("commerce", "memory");
    dbRouter.setDomainRoute("schools", "memory");
    dbManager.memory.clearAll();
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", `${DASHBOARD}, https://second.thinkova.test`);
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", "thinkovavideos");
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", Buffer.from("virtual-storage-key").toString("base64"));
    vi.stubEnv("AZURE_STORAGE_CONNECTION_STRING", "");
    vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    dbManager.memory.clearAll();
  });

  async function tutorSession() {
    await dbManager.schools.upsertTutor({
      id: "cors_tutor", userId: "cors_tutor", email: "cors-tutor@example.test", fullName: "Virtual Tutor", phone: "9999999999",
      backgroundVerified: true, status: "ACTIVE", createdAt: new Date(),
    });
    await dbRouter.upsert("batches", { id: "cors-batch", tutorId: "cors_tutor" }, "schools");
    await dbRouter.upsert("courses", { id: "robotics-starter", title: "Robotics Starter", status: "ACTIVE" }, "schools");
    await dbRouter.upsert("batch_course_assignments", { id: "cors-recording-assignment", batchId: "cors-batch",
      courseId: "robotics-starter", status: "ACTIVE" }, "schools");
    return createTestSession({ userId: "cors_tutor", email: "cors-tutor@example.test", username: "cors-tutor", fullName: "Virtual Tutor", role: "TUTOR" });
  }

  it("streams upload items outside proxy buffering and enforces CORS and auth in the handler", async () => {
    const id = "b40b72e4-b43c-4536-9a29-44b63142dc2c";
    const url = API + PATH + "/" + id;
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    for (const p of [PATH, "/api/tutor/videos", "/api/tutor/assessments", "/tutor"]) {
      expect(unstable_doesMiddlewareMatch({ config, url: API + p })).toBe(true);
    }
    const preflight = new NextRequest(url, { method: "OPTIONS", headers: { Origin: DASHBOARD, "Access-Control-Request-Method": "PUT" } });
    expect(uploadOptions(preflight)?.status).toBe(204);
    const context = { params: Promise.resolve({ uploadId: id }) };
    expect((await uploadBytes(new NextRequest(url, { method: "PUT", headers: { Origin: DASHBOARD } }), context)).status).toBe(401);
    expect((await uploadBytes(new NextRequest(url, { method: "PUT", headers: { Origin: "https://unknown.test" } }), context)).status).toBe(403);
  });

  it("allows a credential-free preflight for an explicitly allowed dashboard", async () => {
    const response = await proxy(request("OPTIONS", DASHBOARD, undefined, {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "Content-Type, Authorization",
    }));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(DASHBOARD);
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
    expect(response.headers.get("Vary")).toContain("Access-Control-Request-Headers");
  });

  it("rejects untrusted origins before preflight or authenticated requests", async () => {
    const token = await tutorSession();
    for (const origin of ["https://untrusted.test", "https://tutor.thinkova.test.evil.test", "null"]) {
      for (const method of ["POST", "OPTIONS"]) {
        const response = await proxy(request(method, origin, token, { "Access-Control-Request-Method": "POST" }));
        expect(response.status).toBe(403);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
      }
    }
  });

  it("rejects unsupported preflight methods and headers", async () => {
    const wrongMethod = await proxy(request("OPTIONS", DASHBOARD, undefined, { "Access-Control-Request-Method": "DELETE" }));
    expect(wrongMethod.status).toBe(403);
    const wrongHeader = await proxy(request("OPTIONS", DASHBOARD, undefined, {
      "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-untrusted-header",
    }));
    expect(wrongHeader.status).toBe(403);
    expect(wrongHeader.headers.get("Access-Control-Allow-Methods")).toBeNull();
  });

  it("preserves 401 and 403 responses with readable CORS headers", async () => {
    const anonymous = await proxy(request("POST"));
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("Access-Control-Allow-Origin")).toBe(DASHBOARD);
    const token = await createTestSession({ userId: "cors_parent", email: "cors-parent@example.test", username: "parent", fullName: "Virtual Parent", role: "PARENT" });
    const parent = await proxy(request("POST", DASHBOARD, token));
    expect(parent.status).toBe(403);
    expect(parent.headers.get("Access-Control-Allow-Origin")).toBe(DASHBOARD);
  });

  it("denies virtual tutor uploads even with an allowed origin", async () => {
    const token = await tutorSession();
    const req = new NextRequest(`${API}${PATH}`, {
      method: "POST",
      headers: { Origin: DASHBOARD, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: "robotics-starter", batchId: "cors-batch", weekNumber: 1, fileName: "class.mp4", contentType: "video/mp4", sizeBytes: 1024 }),
    });
    const gate = await proxy(req);
    expect(gate.headers.get("x-middleware-next")).toBe("1");
    expect(gate.headers.get("Access-Control-Allow-Origin")).toBe(DASHBOARD);
    const response = await acceptUpload(req);
    expect(response.status).toBe(403);
  });

  it("accepts same-origin cookies and rejects a revoked virtual session", async () => {
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", "");
    const token = await tutorSession();
    const req = request("POST", API, undefined, { Cookie: `${SESSION_COOKIE_NAME}=${token}` });
    expect((await proxy(req)).headers.get("x-middleware-next")).toBe("1");
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
    await dbRouter.delete("sessions", payload.sessionId, "commerce");
    expect((await proxy(req)).status).toBe(401);
  });

  it("keeps the additional-origin policy closed when configuration is empty or invalid", async () => {
    for (const value of ["", "*", "https://tutor.thinkova.test/path", "javascript:alert(1)"]) {
      vi.stubEnv("API_CORS_ALLOWED_ORIGINS", value);
      expect((await proxy(request("POST"))).status).toBe(403);
    }
    expect((await proxy(request("OPTIONS", API, undefined, { "Access-Control-Request-Method": "POST" }))).status).toBe(204);
  });

  it("permits playback preflights and leaves unrelated API authentication in force", async () => {
    const playback = await proxy(new NextRequest(`${API}/api/learning/videos/blob/virtual-upload`, {
      method: "OPTIONS", headers: { Origin: DASHBOARD, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "range, authorization" },
    }));
    expect(playback.status).toBe(204);
    expect(playback.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, OPTIONS");
    const profile = await proxy(new NextRequest(`${API}/api/profile`, { method: "OPTIONS", headers: { Origin: DASHBOARD, "Access-Control-Request-Method": "POST" } }));
    expect(profile.status).toBe(401);
    expect(profile.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
