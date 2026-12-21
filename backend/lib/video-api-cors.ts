import { NextRequest, NextResponse } from "next/server";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";

const ALLOWED_HEADERS = ["authorization", "content-type", "range", "x-chunk-sha256"];
const EXPOSED_HEADERS = ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset", "Content-Range", "Accept-Ranges"];

function configuredOrigins() {
  return (process.env.API_CORS_ALLOWED_ORIGINS || "").split(",").flatMap((value) => {
    try {
      const url = new URL(value.trim());
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") return [];
      return [url.origin];
    } catch {
      return [];
    }
  });
}

export function applyVideoCors(response: NextResponse, origin?: string) {
  if (!origin) return response;
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Allow-Credentials", "true");
  response.headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS.join(", "));
  const vary = new Set((response.headers.get("Vary") || "").split(",").map(value => value.trim()).filter(Boolean));
  vary.add("Origin");
  response.headers.set("Vary", [...vary].join(", "));
  return response;
}

/** Only the video APIs accept the explicitly configured dashboard origins. */
export function checkVideoApiCors(req: NextRequest): { origin?: string; response?: NextResponse } {
  const path = req.nextUrl.pathname;
  const tutorVideos = path === "/api/tutor/videos" || path.startsWith("/api/tutor/videos/");
  const learningVideos = path === "/api/learning/videos" || path.startsWith("/api/learning/videos/");
  if (!tutorVideos && !learningVideos) return {};

  const origin = req.headers.get("Origin") || undefined;
  if (origin && !isDashboardOrigin(req) && !configuredOrigins().includes(origin)) {
    return { response: NextResponse.json({ error: "Origin is not allowed for video APIs." }, { status: 403, headers: { "Cache-Control": "no-store", Vary: "Origin" } }) };
  }
  if (req.method !== "OPTIONS") return { origin };

  const methods = learningVideos ? ["GET", "HEAD", "OPTIONS"] :
    path === "/api/tutor/videos" ? ["GET", "POST", "OPTIONS"] :
    /^\/api\/tutor\/videos\/upload\/[a-f0-9-]{36}$/.test(path) ? ["GET", "PUT", "POST", "OPTIONS"] : ["POST", "OPTIONS"];
  const method = req.headers.get("Access-Control-Request-Method");
  const requestedHeaders = (req.headers.get("Access-Control-Request-Headers") || "")
    .split(",").map(header => header.trim().toLowerCase()).filter(Boolean);
  if ((origin && !method) || (method && !methods.includes(method)) || requestedHeaders.some(header => !ALLOWED_HEADERS.includes(header))) {
    return { origin, response: applyVideoCors(NextResponse.json({ error: "Unsupported video API preflight." }, { status: 403 }), origin) };
  }
  const response = applyVideoCors(new NextResponse(null, { status: 204 }), origin);
  response.headers.set("Allow", methods.join(", "));
  response.headers.set("Access-Control-Allow-Methods", methods.join(", "));
  response.headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS.join(", "));
  response.headers.set("Access-Control-Max-Age", "600");
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers");
  return { origin, response };
}
