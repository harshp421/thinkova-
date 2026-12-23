import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { loadSession } from "../frontend/src/lib/load-session";
import { GET as getSession } from "@backend/app/api/auth/me/route";
import { dbManager, dbRouter } from "@backend/database/client";
import { signedSessionClaims } from "@backend/lib/auth-session";
import { createTestSession } from "./fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const authenticated = { authenticated: true, user: { id: "parent", role: "PARENT" }, students: [] };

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
