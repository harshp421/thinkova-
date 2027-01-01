import { authFailure } from "@backend/lib/auth-failure";
import { registrationResponse } from "./lib/registration-response";
import { NextRequest, NextResponse } from "next/server";
import { signedSessionClaims, verifySessionToken, SESSION_COOKIE_NAME } from "@backend/lib/auth-session";
import { applyVideoCors, checkVideoApiCors } from "@backend/lib/video-api-cors";
import {
  checkSharedRateLimit,
  dashboardBucket,
  createRateLimitExceededResponse,
} from "@backend/lib/rate-limiter";

/**
 * ThinkOva Edge Proxy with Role-Based Access Control (RBAC) & Rate Limiting
 * Modern Next.js 16 file convention replacing deprecated middleware.
 * Protects public endpoints from bot attacks, credential abuse, and card testing,
 * while enforcing RBAC on tutor portals and student learning environments.
 */
export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  // =========================================================================
  // 0. BYPASS HEALTH CHECKS & FAVICON
  // =========================================================================
  if (
    pathname === "/health" ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  const cors = checkVideoApiCors(req);
  if (cors.response) return cors.response;

  // =========================================================================
  // 1. RATE LIMITING ON PUBLIC AUTH & PAYMENT ENDPOINTS
  // Prevents bot signup attacks, credential brute-forcing, and carding abuse.
  // =========================================================================
  let token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    }
  }

  let rateLimitResult;
  let claims;
  try {
    if (token && dashboardBucket(pathname)) claims = signedSessionClaims(token);
    rateLimitResult = await checkSharedRateLimit(pathname, req.headers, claims?.userId);
  } catch {
    return applyVideoCors(NextResponse.json({ error: "Request protection is temporarily unavailable." },
      { status: 503, headers: { "Retry-After": "2" } }), cors.origin);
  }
  if (rateLimitResult && !rateLimitResult.allowed) {
    const registration = req.method === "POST" && ["/api/school-pack", "/api/admin/schools", "/api/cashfree/order"].includes(pathname);
    return applyVideoCors(createRateLimitExceededResponse(rateLimitResult, registration), cors.origin);
  }

  // These read handlers authenticate and authorize their own scopes.
  const selfAuthorizedRead = pathname === "/api/auth/page-access" || pathname === "/api/auth/me" ||
    pathname === "/api/learning/videos" || /^\/api\/learning\/videos\/(blob|stream)\/[^/]+$/.test(pathname);
  const selfAuthorizedClasses = (pathname === "/api/learning/class-sessions" || pathname === "/api/learning/live-classes") &&
    (req.method === "GET" || req.method === "POST");
  if (selfAuthorizedClasses || ((req.method === "GET" || req.method === "HEAD") && selfAuthorizedRead)) {
    return applyVideoCors(NextResponse.next(), cors.origin);
  }

  // =========================================================================
  // 2. EXTRACT & VERIFY SESSION TOKEN
  // =========================================================================
  // Admin handlers always check current account and session in Mongo. Never forward
  // identity headers or trust signed claims alone for a dashboard action.
  const adminApi = pathname === "/api/admin" || pathname.startsWith("/api/admin/");
  // These exact GET handlers revalidate the DB session and enforce resource access.
  const claimsOnly = adminApi || (pathname === "/api/learning/games" && ["GET", "POST"].includes(req.method)) ||
    (req.method === "GET" && [
    "/api/learning/tutor-question", "/api/tutor/class-sessions",
  ].includes(pathname));
  let session;
  try {
    session = token ? (claimsOnly ? (claims === undefined ? signedSessionClaims(token) : claims) : await verifySessionToken(token, req.method === "GET")) : null;
  } catch (error) {
    return applyVideoCors(authFailure(error), cors.origin);
  }
  const isApi = pathname.startsWith("/api/");
  if (adminApi && session?.role !== "SUPER_ADMIN") {
    if (pathname === "/api/admin/schools" && req.method === "POST") {
      return registrationResponse({ error: "Administrator login required." }, { status: session ? 403 : 401 });
    }
    return NextResponse.json({ error: "Administrator login required." }, { status: session ? 403 : 401 });
  }
  const isTutorRoute =
    pathname === "/tutor" ||
    pathname.startsWith("/tutor/") ||
    pathname.startsWith("/api/tutor");

  // =========================================================================
  // 3. TUTOR DOMAIN RBAC ENFORCEMENT (/tutor, /api/tutor/*)
  // Required roles: "TUTOR" or "SUPER_ADMIN"
  // =========================================================================
  if (isTutorRoute) {
    if (!session) {
      if (isApi) {
        return applyVideoCors(NextResponse.json(
          { error: "Authentication required. Please log in as an instructor." },
          { status: 401 }
        ), cors.origin);
      }
      const loginUrl = new URL("/login-tutor", req.url);
      loginUrl.searchParams.set("role", "tutor");
      loginUrl.searchParams.set("redirect", pathname + search);
      return NextResponse.redirect(loginUrl);
    }

    const isAuthorizedTutor =
      session.role === "TUTOR" || session.role === "SUPER_ADMIN";

    if (!isAuthorizedTutor) {
      if (isApi) {
        return applyVideoCors(NextResponse.json(
          { error: "Forbidden: Tutor or Administrator credentials required." },
          { status: 403 }
        ), cors.origin);
      }
      // Redirect unauthorized parents attempting to access the tutor portal
      const fallbackUrl = new URL("/who-is-learning", req.url);
      fallbackUrl.searchParams.set("error", "tutor_access_required");
      return NextResponse.redirect(fallbackUrl);
    }
  }

  // =========================================================================
  // 4. PARENT & STUDENT DOMAIN PROTECTION (/learning/*, /profile/*, etc.)
  // Required: Any valid authenticated session
  // =========================================================================
  const isParentProtectedRoute =
    (pathname.startsWith("/api/learning/") && pathname !== "/api/learning/class-reminders") ||
    pathname === "/api/students" ||
    pathname.startsWith("/api/profile") ||
    pathname.startsWith("/learning") ||
    pathname.startsWith("/profile") ||
    pathname === "/who-is-learning" ||
    pathname.startsWith("/who-is-learning/") ||
    pathname === "/tell-us-child" ||
    pathname.startsWith("/tell-us-child/");

  if (isParentProtectedRoute && !session) {
    if (isApi) {
      return applyVideoCors(NextResponse.json(
        { error: "Authentication required. Please log in to access this resource." },
        { status: 401 }
      ), cors.origin);
    }
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("redirect", pathname + search);
    return NextResponse.redirect(loginUrl);
  }

  // =========================================================================
  // 5. AUTHORIZED PASS-THROUGH WITH INJECTED CONTEXT & RATE LIMIT HEADERS
  // =========================================================================
  const requestHeaders = new Headers(req.headers);
  if (claimsOnly) {
    for (const field of ["id", "role", "email", "name"]) requestHeaders.delete("x-user-" + field);
  } else if (session) {
    requestHeaders.set("x-user-id", session.userId);
    requestHeaders.set("x-user-role", session.role);
    requestHeaders.set("x-user-email", session.email);
    requestHeaders.set(
      "x-user-name",
      encodeURIComponent(session.fullName || session.username)
    );
  }

  const res = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  if (session && !claimsOnly) {
    res.headers.set("x-user-id", session.userId);
    res.headers.set("x-user-role", session.role);
    res.headers.set("x-user-email", session.email);
    res.headers.set(
      "x-user-name",
      encodeURIComponent(session.fullName || session.username)
    );
  }

  if (rateLimitResult) {
    res.headers.set("X-RateLimit-Limit", String(rateLimitResult.limit));
    res.headers.set(
      "X-RateLimit-Remaining",
      String(rateLimitResult.remaining)
    );
    res.headers.set(
      "X-RateLimit-Reset",
      String(Math.ceil(rateLimitResult.resetTimeMs / 1000))
    );
  }

  return applyVideoCors(res, cors.origin);
}

// Backward-compatible named and default export
export default proxy;
export { proxy as middleware };

/**
 * Configure which paths the proxy executes on.
 * Excludes static assets, public marketing pages, and webhook endpoints automatically.
 */
export const config = {
  runtime: "nodejs",
  matcher: [
    "/api/admin/:path*",
    "/tutor",
    "/tutor/:path*",
    // The upload item authenticates and applies video CORS in its handler so Next can stream its body.
    "/api/tutor",
    "/api/tutor/((?!videos/upload/[a-f0-9-]{36}/?$).*)",
    "/learning",
    "/learning/:path*",
    "/profile",
    "/profile/:path*",
    "/who-is-learning",
    "/who-is-learning/:path*",
    "/tell-us-child",
    "/tell-us-child/:path*",
    "/api/students",
    "/api/profile",
    "/api/profile/:path*",
    "/api/learning/:path*",
    "/api/auth/:path*",
    "/api/cashfree/order",
    "/api/cashfree/installment",
    "/api/cashfree/order/:path*",
    "/api/cashfree/refund",
    "/api/cashfree/refund/:path*",
    "/api/school-pack",
    "/api/events",
    "/api/notifications/status",
  ],
};
