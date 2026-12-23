import { NextRequest, NextResponse } from "next/server";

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
    const response = await fetch(new URL("/api/auth/page-access", origin), {
      headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000),
    });
    if (response.status === 401) return NextResponse.redirect(login);
    if (!response.ok) throw new Error("Session service unavailable");
    const { role } = await response.json();
    if (admin && role !== "SUPER_ADMIN") {
      login.searchParams.set("error", "admin_required");
      return NextResponse.redirect(login);
    }
    if (tutor && role !== "TUTOR" && role !== "SUPER_ADMIN") {
      login.searchParams.set("error", "tutor_only");
      return NextResponse.redirect(login);
    }
    if (/^\/(tell-us-child|who-is-learning)(\/|$)/.test(req.nextUrl.pathname)) {
      if (role === "SUPER_ADMIN") return NextResponse.redirect(new URL("/admin", req.url));
      if (role === "TUTOR") return NextResponse.redirect(new URL("/tutor", req.url));
    }
    return NextResponse.next();
  } catch {
    return new NextResponse("The login service is temporarily unavailable.", { status: 503 });
  }
}

export const config = {
  runtime: "nodejs",
  matcher: ["/admin/:path*", "/tutor/:path*", "/learning/:path*", "/profile/:path*", "/who-is-learning/:path*", "/tell-us-child/:path*"],
};
