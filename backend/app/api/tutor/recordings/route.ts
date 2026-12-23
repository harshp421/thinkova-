import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { videoUploadId, videoUploadUrl } from "@backend/lib/video-uploads";
import { assignedRecordingCourses, publications } from "@backend/recordings/library";
import { recordingDriver } from "@backend/recordings/review";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import type { VideoUploadEntity } from "@backend/database/types";

const send = (data: object, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" },
  });
export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session?.userId || session.role !== "TUTOR")
      return send({ error: "Tutor access required." }, session ? 403 : 401);
    const { tutor, pairs = [] } = await assignedRecordingCourses(session);
    if (!tutor) return send({ error: "Active tutor access required." }, 403);
    if (!pairs.length) return send({ recordings: [] });
    return await recordingDriver().withDatabase(async (db) => {
      const rows = await publications(db)
        .find({
          tutorId: tutor.id,
          unpublishedAt: { $exists: false },
          $or: pairs.flatMap(({ batchId, courseId }) => [
            { batchId, courseId },
            { courseId, batchId: { $exists: false } },
          ]),
        })
        .sort({ publishedAt: -1 })
        .toArray();
      const [uploads, classes] = await Promise.all([
        db
          .collection<VideoUploadEntity>("video_uploads")
          .find(
            {
              id: { $in: rows.map((r) => r._id) },
              status: "READY",
              storage: { $ne: "local_disk" },
              unpublishedAt: { $exists: false },
            },
            {
              projection: { id: 1, batchId: 1, courseId: 1, tutorId: 1, uploadedByAdmin: 1, ownerUserId: 1 },
            },
          )
          .toArray(),
        tutorDashboardDb(db)
          .collection("class_sessions")
          .find(
            { tutorId: tutor.id, id: { $in: rows.flatMap((r) => (r.classId ? [r.classId] : [])) } },
            { projection: { id: 1, title: 1, startsAt: 1, courseId: 1, batchId: 1 } },
          )
          .toArray(),
      ]);
      const ready = new Map(uploads.map((u) => [u.id, u]));
      const sessions = new Map(classes.map((c) => [c.id, c]));
      return send({
        recordings: rows.flatMap((row) => {
          const upload = ready.get(row._id);
          if (
            !upload ||
            upload.batchId !== row.batchId ||
            upload.courseId !== row.courseId ||
            videoUploadId(row.videoUrl) !== row._id
          )
            return [];
          if (
            upload.uploadedByAdmin
              ? !upload.batchId || upload.tutorId !== tutor.id
              : upload.ownerUserId !== session.userId
          )
            return [];
          const linked = row.classId ? sessions.get(row.classId) : null;
          const lesson =
            linked && linked.courseId === row.courseId && linked.batchId === row.batchId ? linked : null;
          return [
            {
              id: row._id,
              title: lesson?.title || row.title.replace(/\.(mov|mp4|webm)$/i, ""),
              date: lesson?.startsAt || row.publishedAt,
              publishedAt: row.publishedAt,
              courseTitle: row.courseTitle,
              batchCode: pairs.find((p) => p.batchId === row.batchId)?.batchCode || "All batches",
              durationSeconds: row.metadata?.durationSeconds,
              videoUrl: videoUploadUrl(row._id),
            },
          ];
        }),
      });
    });
  } catch {
    return send({ error: "Could not load the recording library." }, 503);
  }
}
