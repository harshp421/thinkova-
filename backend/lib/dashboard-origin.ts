import type { NextRequest } from "next/server";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseOrigin(value: string | undefined | null): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * A Next.js rewrite changes the destination origin, while the browser retains
 * its original frontend Origin header. Only trust the configured frontend and
 * its exact loopback aliases in development, using the same scheme and port.
 */
export function isDashboardOrigin(req: NextRequest): boolean {
  const supplied = parseOrigin(req.headers.get("origin"));
  if (!supplied) return false;
  if (supplied.origin === req.nextUrl.origin) return true;
  const dashboard = parseOrigin(process.env.DASHBOARD_ORIGIN);
  if (dashboard && supplied.origin === dashboard.origin) return true;
  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") return false;
  const local = dashboard || parseOrigin("http://localhost:3107");
  return !!local && loopbackHosts.has(local.hostname) && loopbackHosts.has(supplied.hostname) &&
    supplied.protocol === local.protocol && supplied.port === local.port;
}
