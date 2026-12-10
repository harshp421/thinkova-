import { NextRequest, NextResponse } from "next/server";
import { dbRouter } from "@backend/database/client";
import type { VideoUploadEntity } from "@backend/database/types";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { latestPublications, publications } from "@backend/recordings/library";
import { recordingDriver } from "@backend/recordings/review";
import { videoUploadUrl } from "@backend/lib/video-uploads";

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || session.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Administrator login required." }, { status: session ? 403 : 401 });
  }
  const [uploads, publications] = await Promise.all([
    dbRouter.find<VideoUploadEntity>("video_uploads", { status: "READY", storage: "azure_blob" },
      { sort: { completedAt: "desc" }, limit: 100 }, "schools"),
    latestPublications(),
  ]);
  const recordings = uploads.map(({ id, originalFileName, courseId, batchId, weekNumber }) =>
    ({ id, originalFileName, courseId, batchId, weekNumber }));
  return NextResponse.json({ recordings, notifications: publications.map(({ _id, ...event }) => ({ id: _id, ...event })) },
    { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (!session || session.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Administrator login required." }, { status: session ? 403 : 401 });
  }
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin && origin !== process.env.DASHBOARD_ORIGIN) {
    return NextResponse.json({ error: "Origin is not allowed." }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  if (body?.action !== "unpublish" || typeof body.id !== "string" || !/^[a-f0-9-]{36}$/.test(body.id)) {
    return NextResponse.json({ error: "A recording UUID is required." }, { status: 400 });
  }
  const mongo = recordingDriver();
  const result = await mongo.transaction(() => mongo.withDatabase(async (db, tx) => {
    const rows = db.collection<VideoUploadEntity>("video_uploads");
    const now = new Date();
    const upload = await rows.findOneAndUpdate({ id: body.id, status: "READY", storage: "azure_blob" },
      { $set: { status: "UNPUBLISHED", unpublishedAt: now, unpublishedBy: session.userId } }, { session: tx });
    if (!upload) return Boolean(await rows.findOne({ id: body.id, status: "UNPUBLISHED" }, { session: tx }));
    const videoUrl = videoUploadUrl(upload.id);
    await publications(db).updateOne({ _id: upload.id }, { $set: { unpublishedAt: now } }, { session: tx });
    await db.collection("course_videos").deleteMany({ courseId: upload.courseId, videoUrl }, { session: tx });
    await db.collection("courses").updateOne({ id: upload.courseId, "weeklyPlan.videoUrl": videoUrl },
      { $unset: { "weeklyPlan.$[entry].videoUrl": "" } },
      { session: tx, arrayFilters: [{ "entry.videoUrl": videoUrl }] });
    return true;
  }));
  return result ? NextResponse.json({ success: true }) : NextResponse.json({ error: "Recording unavailable." }, { status: 404 });
}
