import type { NextRequest } from "next/server";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ipHost = /^(\d{1,3}\.){3}\d{1,3}$|^\[.*\]$/;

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

function addWithWwwVariant(allowed: Set<string>, url: URL) {
  allowed.add(url.origin);
  if (url.protocol !== "https:" || loopbackHosts.has(url.hostname) || ipHost.test(url.hostname)) return;
  const host = url.hostname.toLowerCase();
  const port = url.port ? `:${url.port}` : "";
  const labels = host.split(".");
  if (host.startsWith("www.") && labels.length >= 3) {
    allowed.add(`https://${host.slice(4)}${port}`);
  } else if (!host.startsWith("www.") && labels.length === 2) {
    allowed.add(`https://www.${host}${port}`);
  }
}

function collectConfiguredOrigins(raw: string | undefined): URL[] {
  if (!raw) return [];
  const parsed: URL[] = [];
  for (const entry of raw.split(",")) {
    const url = parseOrigin(entry);
    if (url) parsed.push(url);
  }
  return parsed;
}

/**
 * A Next.js rewrite changes the destination origin, while the browser retains
 * its original frontend Origin header. Trust the configured frontend origin(s)
 * (including exact apex <-> www. HTTPS pairs for the configured site) and, in
 * development/test, exact loopback aliases using the same scheme and port.
 */
export function isDashboardOrigin(req: NextRequest): boolean {
  const supplied = parseOrigin(req.headers.get("origin"));
  if (!supplied) return false;
  if (supplied.origin === req.nextUrl.origin) return true;

  const allowed = new Set<string>();
  const dashboardOrigins = collectConfiguredOrigins(process.env.DASHBOARD_ORIGIN);
  for (const url of dashboardOrigins) addWithWwwVariant(allowed, url);
  for (const url of collectConfiguredOrigins(process.env.NEXT_PUBLIC_SITE_URL)) {
    if (url.protocol === "https:") addWithWwwVariant(allowed, url);
  }
  for (const url of collectConfiguredOrigins(process.env.API_CORS_ALLOWED_ORIGINS)) {
    addWithWwwVariant(allowed, url);
  }
  if (allowed.has(supplied.origin)) return true;

  if (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") return false;
  const local = dashboardOrigins[0] || parseOrigin("http://localhost:3107");
  return !!local && loopbackHosts.has(local.hostname) && loopbackHosts.has(supplied.hostname) &&
    supplied.protocol === local.protocol && supplied.port === local.port;
}
