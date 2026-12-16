import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager, dbRouter } from "../backend/database/client";
import { createTestSession } from "./fixtures";
import { SESSION_COOKIE_NAME } from "../backend/lib/auth-session";
import { config, proxy } from "../backend/middleware";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { OPTIONS as uploadOptions, PUT as uploadBytes } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { POST as acceptUpload } from "../backend/app/api/tutor/videos/upload/route";

const API = "https://api.thinkova.test";
const DASHBOARD = "https://tutor.thinkova.test";
const PATH = "/api/tutor/videos/upload";

function request(method: string, origin = DASHBOARD, token?: string, extra: Record<string, string> = {}) {
  return new NextRequest(`${API}${PATH}`, {
    method,
    headers: { Origin: origin, ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}

describe("Video API CORS with virtual authenticated sessions", () => {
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
    for (const path of [PATH, "/api/tutor/videos", "/api/tutor/assessments", "/tutor"]) {
      expect(unstable_doesMiddlewareMatch({ config, url: API + path })).toBe(true);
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

  it("accepts a virtual tutor session and reaches upload acceptance", async () => {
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
    expect(response.status).toBe(200);
    const ticket = await response.json();
    expect(ticket.uploadUrl).toBe("/api/tutor/videos/upload/" + ticket.uploadId);
    expect((await dbManager.schools.getVideoUpload(ticket.uploadId))?.ownerUserId).toBe("cors_tutor");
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
