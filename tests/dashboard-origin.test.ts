import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";

const req = (origin: string) => new NextRequest("http://127.0.0.1:4000/api/admin/batches", {
  method: "POST", headers: { origin },
});

afterEach(() => vi.unstubAllEnvs());

describe("dashboard through the frontend proxy", () => {
  it("allows the configured localhost frontend and the equivalent loopback addresses", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    vi.stubEnv("NODE_ENV", "development");
    for (const origin of ["http://localhost:3107", "http://127.0.0.1:3107", "http://[::1]:3107"])
      expect(isDashboardOrigin(req(origin))).toBe(true);
    for (const origin of ["http://localhost:9999", "https://127.0.0.1:3107", "http://127.0.0.1.evil.test:3107", "null"])
      expect(isDashboardOrigin(req(origin))).toBe(false);
  });

  it("requires an exact configured frontend (or its HTTPS apex/www counterpart) or destination origin in production", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "https://www.thinkova.ai");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isDashboardOrigin(req("https://www.thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(req("https://thinkova.ai"))).toBe(true);
    const destination = req("https://www.thinkova.ai").nextUrl.origin;
    expect(isDashboardOrigin(req(destination))).toBe(true);
    expect(isDashboardOrigin(req("http://thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(req("http://127.0.0.1:3107"))).toBe(false);
    expect(isDashboardOrigin(req("https://evil.thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(req("https://thinkova.ai.evil.test"))).toBe(false);
  });

  it("falls back to NEXT_PUBLIC_SITE_URL apex/www HTTPS origins even when DASHBOARD_ORIGIN is loopback in production", () => {
    vi.stubEnv("DASHBOARD_ORIGIN", "http://localhost:3107");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://www.thinkova.ai");
    vi.stubEnv("API_CORS_ALLOWED_ORIGINS", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isDashboardOrigin(req("https://thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(req("https://www.thinkova.ai"))).toBe(true);
    expect(isDashboardOrigin(req("http://thinkova.ai"))).toBe(false);
    expect(isDashboardOrigin(req("https://evil.thinkova.ai"))).toBe(false);
  });
});
