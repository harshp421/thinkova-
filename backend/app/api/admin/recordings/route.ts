import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { decideRecording, reviewQueue, stagedPreview } from "@backend/recordings/review";

async function handle(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || session.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Administrator login required." }, { status: session ? 403 : 401 });
  }
  try {
    if (req.method === "GET") {
      const id = req.nextUrl.searchParams.get("preview");
      if (!id) return NextResponse.json({ recordings: await reviewQueue() });
      const upload = await dbManager.schools.getVideoUpload(id);
      if (!upload?.reviewRequired || !["PENDING_REVIEW", "APPROVED"].includes(upload.status)) {
        return new Response(null, { status: 404 });
      }
      return stagedPreview(upload);
    }
    const origin = req.headers.get("origin");
    if (origin && origin !== req.nextUrl.origin && origin !== process.env.DASHBOARD_ORIGIN) return new Response(null, { status: 403 });
    const { id, decision } = await req.json();
    if (typeof id !== "string" || !["approve", "reject"].includes(decision)) return new Response(null, { status: 400 });
    return NextResponse.json({ status: await decideRecording(id, session.userId, decision === "approve") });
  } catch {
    return NextResponse.json({ error: "Recording review could not finish. Refresh the queue and retry." }, { status: 409 });
  }
}

export const GET = handle;
export const POST = handle;
