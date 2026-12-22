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
    if (!session?.userId || !["TUTOR", "SUPER_ADMIN"].includes(session.role))
      return send({ error: "Tutor access required." }, session ? 403 : 401);
    const isAdmin = session.role === "SUPER_ADMIN";
    const { tutor, pairs = [] } = isAdmin ? { tutor: null, pairs: [] } : await assignedRecordingCourses(session);
    if (!isAdmin && !tutor) return send({ error: "Active tutor access required." }, 403);
    if (!isAdmin && !pairs.length) return send({ recordings: [], reviews: [] });
    return await recordingDriver().withDatabase(async (db) => {
      const pubFilter = isAdmin
        ? { unpublishedAt: { $exists: false } }
        : {
            tutorId: tutor!.id,
            unpublishedAt: { $exists: false },
            $or: pairs.flatMap(({ batchId, courseId }) => [
              { batchId, courseId },
              { courseId, batchId: { $exists: false } },
            ]),
          };
      const rows = await publications(db)
        .find(pubFilter)
        .sort({ publishedAt: -1 })
        .limit(100)
        .toArray();
      const batchIds = [...new Set(rows.flatMap((r) => (r.batchId ? [r.batchId] : [])))];
      const reviewFilter = isAdmin
        ? {
            approvalRequired: true,
            supersededBy: { $exists: false },
            status: { $in: ["REJECTED", "PENDING_REVIEW", "UPLOADING", "STAGED"] as VideoUploadEntity["status"][] },
          }
        : {
            tutorId: tutor!.id,
            approvalRequired: true,
            supersededBy: { $exists: false },
            status: { $in: ["REJECTED", "PENDING_REVIEW", "UPLOADING", "STAGED"] as VideoUploadEntity["status"][] },
            $or: pairs.map((pair) => ({ batchId: pair.batchId, courseId: pair.courseId })),
          };
      const [uploads, classes, reviews, adminBatches] = await Promise.all([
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
            {
              ...(isAdmin ? {} : { tutorId: tutor!.id }),
              id: { $in: rows.flatMap((r) => (r.classId ? [r.classId] : [])) },
            },
            { projection: { id: 1, title: 1, startsAt: 1, courseId: 1, batchId: 1 } },
          )
          .toArray(),
        db
          .collection<VideoUploadEntity>("video_uploads")
          .find(reviewFilter, {
            projection: {
              _id: 0, id: 1, status: 1, title: 1, originalFileName: 1, courseId: 1, courseTitle: 1, batchId: 1,
              classId: 1, weekNumber: 1, description: 1, review: 1, replacesId: 1, "job.state": 1, "job.progress": 1,
            },
          })
          .sort({ createdAt: -1 })
          .limit(100)
          .toArray(),
        isAdmin && batchIds.length
          ? db
              .collection<{ id: string; batchCode?: string }>("batches")
              .find({ id: { $in: batchIds } }, { projection: { id: 1, batchCode: 1 } })
              .toArray()
          : Promise.resolve([]),
      ]);
      const ready = new Map(uploads.map((u) => [u.id, u]));
      const sessions = new Map(classes.map((c) => [c.id, c]));
      const batchCodes = new Map(
        isAdmin
          ? adminBatches.map((b) => [b.id, b.batchCode || b.id])
          : pairs.map((p) => [p.batchId, p.batchCode]),
      );
      return send({
        reviews: reviews.filter(row => !reviews.some(candidate => candidate.replacesId === row.id && candidate.job?.state !== "failed"))
          .map(row => ({ ...row, review: row.review ? { checks: row.review.checks, note: row.review.note, reviewedAt: row.review.reviewedAt } : undefined })),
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
            !isAdmin &&
            (upload.uploadedByAdmin
              ? !upload.batchId || upload.tutorId !== tutor!.id
              : upload.ownerUserId !== session.userId)
          )
            return [];
          const linked = row.classId ? sessions.get(row.classId) : null;
          const lesson =
            linked && linked.courseId === row.courseId && linked.batchId === row.batchId ? linked : null;
          return [
            {
              id: row._id,
              title: row.title.replace(/\.(mov|mp4|webm)$/i, "") || lesson?.title || "Class recording",
              date: lesson?.startsAt || row.publishedAt,
              publishedAt: row.publishedAt,
              courseTitle: row.courseTitle,
              batchCode: (row.batchId && batchCodes.get(row.batchId)) || "All batches",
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
