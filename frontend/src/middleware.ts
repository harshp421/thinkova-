import { NextRequest, NextResponse } from "next/server";

async function accessResponse(url: URL, headers: Headers) {
  // Fail closed once when the shared service is saturated. Local Next.js
  // compilation may still need a second attempt on a cold development server.
  if (process.env.NODE_ENV === "production") {
    return fetch(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000) });
  }
  try {
    const response = await fetch(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000) });
    if (![502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel();
  } catch {
    // Give a cold local backend or a brief transport failure one bounded retry.
  }
  return fetch(url, { headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) });
}

export async function middleware(req: NextRequest) {
  const admin = req.nextUrl.pathname.split("/")[1] === "admin";
  const tutor = req.nextUrl.pathname.split("/")[1] === "tutor";
  const login = new URL(admin ? "/login-admin" : tutor ? "/login-tutor" : "/login", req.url);
  login.searchParams.set("redirect", req.nextUrl.pathname + req.nextUrl.search);
  if (admin) login.searchParams.set("role", "admin");
  if (tutor) login.searchParams.set("role", "tutor");
  const cookie = req.cookies.get("thinkova_session");
  const authorization = req.headers.get("authorization");
  if (!cookie && !authorization) return NextResponse.redirect(login);
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie.name + "=" + cookie.value);
  if (authorization) headers.set("authorization", authorization);
  try {
    const origin = process.env.BACKEND_ORIGIN || "http://127.0.0.1:4000";
    const response = await accessResponse(new URL("/api/auth/page-access", origin), headers);
    if (response.status === 401) return NextResponse.redirect(login);
    if (!response.ok) throw new Error("Session service unavailable");
    const { role } = await response.json();
    if (!["PARENT", "TUTOR", "SUPER_ADMIN", "SCHOOL_ADMIN"].includes(role)) {
      throw new Error("Invalid session service response");
    }
    if (admin && role !== "SUPER_ADMIN") {
      login.searchParams.set("error", "admin_required");
      return NextResponse.redirect(login);
    }
    if (tutor && role === "SUPER_ADMIN") {
      // A named fragment survives Next.js normalization and replaces any tutor fragment.
      const adminUrl = new URL("/admin#main", req.url);
      return NextResponse.redirect(adminUrl, { status: 307, headers: { "Cache-Control": "no-store" } });
    }
    if (tutor && role !== "TUTOR") {
      login.searchParams.set("error", "tutor_only");
      return NextResponse.redirect(login);
    }
    if (/^\/(tell-us-child|who-is-learning|calendar)(\/|$)/.test(req.nextUrl.pathname)) {
      if (role === "SUPER_ADMIN") return NextResponse.redirect(new URL("/admin", req.url));
      if (role === "TUTOR") return NextResponse.redirect(new URL("/tutor", req.url));
    }
    return NextResponse.next();
  } catch {
    return new NextResponse("The login service is temporarily unavailable. Refresh this page to try again.", {
      status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" },
    });
  }
}

export const config = {
  runtime: "nodejs",
  matcher: ["/admin/:path*", "/tutor/:path*", "/learning/:path*", "/profile/:path*", "/who-is-learning/:path*", "/tell-us-child/:path*", "/calendar/:path*"],
};
