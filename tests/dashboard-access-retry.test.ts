import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../frontend/src/middleware";
import { portalDestination } from "../frontend/src/lib/auth-redirect";

const request = (path: string, withSession = true) => new NextRequest("http://127.0.0.1:3107" + path, {
  headers: withSession ? { cookie: "thinkova_session=opaque-test-session" } : undefined,
});
afterEach(() => vi.unstubAllGlobals());

it("keeps admin accounts out of tutor profile and preserves tutor deep links", async () => {
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(async () => Response.json({ role: "SUPER_ADMIN" }))
    .mockImplementationOnce(async () => Response.json({ role: "TUTOR" })));
  const admin = await middleware(request("/tutor#profile"));
  expect(admin.status).toBe(307);
  const location = admin.headers.get("location")!;
  expect(() => new URL(location)).not.toThrow();
  expect(location.endsWith("/admin#main")).toBe(true);
  expect((await middleware(request("/tutor#profile"))).headers.get("x-middleware-next")).toBe("1");
  expect(portalDestination("/admin", "/tutor#profile")).toBe("/admin");
  expect(portalDestination("/tutor", "/tutor#profile")).toBe("/tutor#profile");
});

it("does not amplify an overloaded production auth service", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const transport = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", transport);
    const response = await middleware(request("/learning"));
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(transport).toHaveBeenCalledOnce();
  } finally { vi.unstubAllEnvs(); }
});

it("waits for a valid session after a transient outage", async () => {
  const transport = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ role: "TUTOR" }));
  vi.stubGlobal("fetch", transport);
  expect((await middleware(request("/tutor"))).headers.get("x-middleware-next")).toBe("1");
  expect(transport).toHaveBeenCalledTimes(2);
});

it("fails closed on unavailable or malformed backend replies", async () => {
  const transport = vi.fn().mockRejectedValueOnce(new Error("Connection unavailable"))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", transport);
  const response = await middleware(request("/learning"));
  expect(response.status).toBe(503);
  expect(response.headers.get("x-middleware-next")).toBeNull();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});

it("keeps wrong roles, rejected sessions and missing sessions out of admin", async () => {
  const transport = vi.fn().mockResolvedValueOnce(Response.json({ role: "TUTOR" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", transport);
  expect((await middleware(request("/admin"))).headers.get("location")).toContain("admin_required");
  expect((await middleware(request("/admin"))).headers.get("location")).toContain("/login-admin");
  expect((await middleware(request("/admin", false))).headers.get("location")).toContain("/login-admin");
  expect(transport).toHaveBeenCalledTimes(2);
});
