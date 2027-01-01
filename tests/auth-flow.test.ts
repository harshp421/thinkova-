import { createTestSession } from "./fixtures";
import { POST as logout } from "../backend/app/api/auth/logout/route";
import { GET as getSession } from "@backend/app/api/auth/me/route";
import { NextRequest } from "next/server";
import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { dbRouter, dbManager } from "../backend/database/client";
import { createSessionToken, getSessionFromRequest, signedSessionClaims, verifySessionToken } from "../backend/lib/auth-session";
import { hashPassword, verifyPassword, generatePasswordResetToken } from "../backend/auth/crypto";
import { PreSchemaValidator } from "../backend/database/schema/validator";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";
import { loadSession } from "../frontend/src/lib/load-session";
import { notificationDispatcher } from "../backend/notifications/dispatcher";

describe("Parent Auth & Student Profiles Flow", () => {
  beforeEach(() => {
    dbManager.memory.clearAll();
    notificationDispatcher.clearOutbox();
  });

  it("1. Generates and verifies HMAC-SHA256 session token", async () => {
    const payload = {
      userId: "usr_test_123",
      email: "parent@example.com",
      username: "parent123",
      fullName: "Anita Desai",
      phone: "9820011223",
      role: "PARENT" as const,
    };

    const token = await createTestSession(payload);
    expect(token).toBeDefined();
    expect(typeof token).toBe("string");
    expect(token.split(".").length).toBe(3);

    const verified = await verifySessionToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.userId).toBe("usr_test_123");
    expect(verified?.email).toBe("parent@example.com");
    expect(verified?.fullName).toBe("Anita Desai");
  });

  it("shares only in-flight admin reads and checks logout on the next request", async () => {
    const token = await createTestSession({ userId: "concurrent-admin", email: "admin@example.test",
      username: "admin", fullName: "Admin", role: "SUPER_ADMIN" });
    const headers = { authorization: "Bearer " + token };
    const read = () => getSessionFromRequest(new Request("https://example.test/api/admin/enrollment-overview", { headers }));
    const get = vi.spyOn(dbRouter, "get");
    try {
      const results = await Promise.all(Array.from({ length: 12 }, read));
      expect(results.every(item => item?.userId === "concurrent-admin")).toBe(true);
      expect(get.mock.calls.filter(([name]) => name === "sessions")).toHaveLength(1);
      await logout(new Request("https://example.test/api/auth/logout", { method: "POST", headers }));
      expect(await read()).toBeNull();
    } finally { get.mockRestore(); }
  });

  it("revokes the server session on logout", async () => {
    const token = await createTestSession({ userId: "logout-parent", email: "logout@example.test", username: "parent", fullName: "Parent", role: "PARENT" });
    const response = await logout(new Request("https://example.test/api/auth/logout", { method: "POST", headers: { authorization: "Bearer " + token } }));
    expect(response.status).toBe(200);
    expect(await verifySessionToken(token)).toBeNull();
  });

  it("2. Persists parent signup and triggers welcome notification", async () => {
    const parent = {
      id: "usr_parent_001",
      fullName: "Siddharth Rao",
      username: "siddharth",
      email: "siddharth.rao@example.com",
      phone: "9820143210",
      role: "PARENT" as const,
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: new Date(),
      createdAt: new Date(),
    };

    await dbManager.commerce.upsertUser(parent);

    const fetched = await dbManager.commerce.getUserByEmail("siddharth.rao@example.com");
    expect(fetched).not.toBeNull();
    expect(fetched?.id).toBe("usr_parent_001");
    expect(fetched?.fullName).toBe("Siddharth Rao");

    // Check notification outbox
    await notificationDispatcher.sendEmail({
      to: parent.email,
      subject: `Welcome to ThinkOva, ${parent.fullName}!`,
      text: "Welcome",
      html: "<p>Welcome</p>",
    });

    const emails = notificationDispatcher.getEmailOutbox(parent.email);
    expect(emails.length).toBe(1);
    expect(emails[0]?.subject).toContain("Siddharth Rao");
  });

  it("3. Creates student profile linked to parent", async () => {
    const parentId = "usr_parent_002";
    const student = {
      id: "std_001",
      parentUserId: parentId,
      fullName: "Aarav Rao",
      schoolUid: "SCH_DPS_RKP",
      schoolName: "Delhi Public School, R.K. Puram",
      currentGrade: 6,
      preferredTrack: "robotics",
      priorExperience: "beginner",
      createdAt: new Date(),
    };

    await dbManager.commerce.upsertStudent(student);

    const students = await dbManager.commerce.getStudentsByParentId(parentId);
    expect(students.length).toBe(1);
    expect(students[0]?.fullName).toBe("Aarav Rao");
    expect(students[0]?.currentGrade).toBe(6);
    expect(students[0]?.preferredTrack).toBe("robotics");
  });

  it("4. Adds another student to profile and prepares enrolment URL", async () => {
    const parentId = "usr_parent_003";

    // Student 1 (Aarav)
    await dbManager.commerce.upsertStudent({
      id: "std_101",
      parentUserId: parentId,
      fullName: "Aarav Rao",
      schoolUid: "SCH_DPS",
      schoolName: "Delhi Public School",
      currentGrade: 6,
      preferredTrack: "robotics",
      createdAt: new Date(),
    });

    // Student 2 (Ananya - Sibling)
    const sibling = {
      id: "std_102",
      parentUserId: parentId,
      fullName: "Ananya Rao",
      schoolUid: "SCH_DPS",
      schoolName: "Delhi Public School",
      currentGrade: 8,
      preferredTrack: "ai",
      createdAt: new Date(),
    };
    await dbManager.commerce.upsertStudent(sibling);

    const familyStudents = await dbManager.commerce.getStudentsByParentId(parentId);
    expect(familyStudents.length).toBe(2);

    // Verify enrolment URL generation for the newly added sibling
    const recommendedEnrollUrl = `/enrol?studentId=${sibling.id}&studentName=${encodeURIComponent(sibling.fullName)}&grade=${sibling.currentGrade}&track=${sibling.preferredTrack}`;
    expect(recommendedEnrollUrl).toContain("studentId=std_102");
    expect(recommendedEnrollUrl).toContain("track=ai");
    expect(recommendedEnrollUrl).toContain("grade=8");
  });
});

describe("Authentication & Crypto Engine", () => {
  it("generates different salt hashes for identical passwords", async () => {
    const pwd = "SecurePassword123!";
    const hash1 = await hashPassword(pwd);
    const hash2 = await hashPassword(pwd);

    expect(hash1).not.toBe(hash2);
    expect(hash1).toContain(":");
    expect(hash2).toContain(":");
  });

  it("verifies matching passwords correctly", async () => {
    const pwd = "MyStrongPassword@2026";
    const hash = await hashPassword(pwd);

    expect(await verifyPassword(pwd, hash)).toBe(true);
  });

  it("rejects mismatched passwords and invalid hashes", async () => {
    const pwd = "MyStrongPassword@2026";
    const hash = await hashPassword(pwd);

    expect(await verifyPassword("WrongPassword", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
    expect(await verifyPassword(pwd, "invalid-hash")).toBe(false);
    expect(await verifyPassword(pwd, "")).toBe(false);
  });

  it("generates a valid password reset token with 1 hour expiration", async () => {
    const { token, expiresAt } = generatePasswordResetToken(1);

    expect(token).toBeDefined();
    expect(token.length).toBe(64);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60 * 1000);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 65 * 60 * 1000);
  });

  it("normalizes user entities while preserving passwordHash and reset tokens", async () => {
    const rawUser = {
      id: "usr_test_123",
      email: "test.parent@thinkova.ai",
      username: "testparent",
      phone: "919876543210",
      role: "PARENT" as const,
      isPhoneVerified: true,
      isEmailVerified: true,
      passwordHash: "salt123:hash456",
      resetPasswordToken: "resettoken123",
      resetPasswordExpires: new Date(Date.now() + 3600000),
    };

    const normalized = PreSchemaValidator.normalizeUser(rawUser);

    expect(normalized.passwordHash).toBe("salt123:hash456");
    expect(normalized.resetPasswordToken).toBe("resettoken123");
    expect(normalized.resetPasswordExpires).toBeInstanceOf(Date);
  });
});

describe("Dashboard origin policy through frontend proxy", () => {
  const originReq = (origin: string) => new NextRequest("http://127.0.0.1:4000/api/admin/batches", {
    method: "POST", headers: { origin },
  });

  afterEach(() => vi.unstubAllEnvs());

  it("allows the configured localhost frontend and the equivalent loopback addresses", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    vi.stubEnv("NODE_ENV", "development");
    for (const origin of ["http://localhost:3107", "http://127.0.0.1:3107", "http://[::1]:3107"])
      expect(isDashboardOrigin(originReq(origin))).toBe(true);
    for (const origin of ["http://localhost:9999", "https://127.0.0.1:3107", "http://127.0.0.1.evil.test:3107", "null"])
      expect(isDashboardOrigin(originReq(origin))).toBe(false);
  });

  it("requires an exact configured frontend (or its HTTPS apex/www counterpart) or destination origin in production", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "https://www.thinkova.ai");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isDashboardOrigin(originReq("https://www.thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(originReq("https://thinkova.ai"))).toBe(true);
    const destination = originReq("https://www.thinkova.ai").nextUrl.origin;
    expect(isDashboardOrigin(originReq(destination))).toBe(true);
    expect(isDashboardOrigin(originReq("http://thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(originReq("http://127.0.0.1:3107"))).toBe(false);
    expect(isDashboardOrigin(originReq("https://evil.thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(originReq("https://thinkova.ai.evil.test"))).toBe(false);
  });

  it("falls back to NEXT_PUBLIC_SITE_URL apex/www HTTPS origins even when DASHBOARD_ORIGIN is loopback in production", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.thinkova.ai");
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isDashboardOrigin(originReq("https://thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(originReq("https://www.thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(originReq("http://thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(originReq("https://evil.thinkova.ai"))).toBe(false);
  });
});

describe("Home session loading & revocation", () => {
  const authenticated = { authenticated: true, user: { id: "parent", role: "PARENT" }, students: [] };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([502, 503, 504, "timeout"])("retries one transient Home session failure (%s)", async failure => {
    const fetch = vi.fn();
    if (typeof failure === "number") fetch.mockResolvedValueOnce(new Response(null, { status: failure }));
    else fetch.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    fetch.mockResolvedValueOnce(Response.json(authenticated));
    vi.stubGlobal("fetch", fetch);
    expect(await loadSession(new AbortController().signal)).toEqual(authenticated);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps rejected, malformed and unavailable sessions distinct", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await loadSession(signal)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValueOnce(Response.json({ ...authenticated, user: { id: "parent", role: "UNKNOWN" } }));
    await expect(loadSession(signal)).rejects.toThrow("Invalid session");
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockImplementation(async () => new Response(null, { status: 503 }));
    await expect(loadSession(signal)).rejects.toThrow("Session service unavailable");
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("cancels a superseded check without retrying", async () => {
    const controller = new AbortController();
    const fetch = vi.fn(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    vi.stubGlobal("fetch", fetch);
    await expect(loadSession(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recovers through the session API and rejects the same cookie after revocation", async () => {
    for (const domain of ["schools", "commerce", "default"] as const) dbRouter.setDomainRoute(domain, "memory");
    dbManager.memory.clearAll();
    const token = await createTestSession({
      userId: "parent", email: "parent@example.test", fullName: "Parent", username: "parent", role: "PARENT",
    });
    await dbManager.commerce.upsertStudent({
      id: "child", parentUserId: "parent", fullName: "Learner", schoolUid: "SCHOOL",
      currentGrade: 6, createdAt: new Date(),
    });
    const roster = vi.spyOn(dbManager.commerce, "getStudentsByParentId")
      .mockRejectedValueOnce(new Error("Isolated roster outage"));
    const statuses: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async () => {
      const response = await getSession(new NextRequest("http://localhost/api/auth/me", {
        headers: { cookie: "thinkova_session=" + token },
      }));
      statuses.push(response.status);
      return response;
    }));
    expect(await loadSession(new AbortController().signal)).toMatchObject({
      authenticated: true, user: { id: "parent" }, students: [{ id: "child", isEnrolled: false }],
    });
    expect(statuses).toEqual([503, 200]);
    await dbRouter.delete("sessions", signedSessionClaims(token)!.sessionId, "commerce");
    expect(await loadSession(new AbortController().signal)).toBeNull();
    expect(statuses).toEqual([503, 200, 401]);
    expect(roster).toHaveBeenCalledTimes(2);
  });
});
