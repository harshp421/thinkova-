import { writeWorkflow } from "@backend/database/admin-dashboard";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { dashboardRequest, DashboardError, readBody, database } from "@backend/admin/access";
import type { VideoUploadEntity } from "@backend/database/types";
import { z } from "zod";
import { latestPublications, publications } from "@backend/recordings/library";
import { decideRecording, recordingDriver } from "@backend/recordings/review";
import { videoUploadUrl } from "@backend/lib/video-uploads";
import { invalidatePlaybackCache } from "@backend/lib/playback-cache";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { published } from "@backend/admin/builder";
import { recordingFailure } from "@backend/recordings/job-failure";
import { recordingChecklist } from "@shared/lib/recording-review";
import { allowsReplay } from "@backend/lib/enrolment-access";
import type { EnrollmentEntity } from "@backend/database/types";

const projection = { _id: 0, id: 1, originalFileName: 1, title: 1, description: 1, courseId: 1, courseTitle: 1,
  batchId: 1, weekNumber: 1, status: 1, "job.state": 1, "job.progress": 1, "job.phase": 1, "job.updatedAt": 1, "job.error": 1, metadata: 1, tutorName: 1,
  createdAt: 1, completedAt: 1, uploadedAt: 1, classId: 1, sizeBytes: 1, storedSizeBytes: 1,
  approvalRequired: 1, review: 1, replacesId: 1, supersededBy: 1, "renditions.height": 1, "deletion.error": 1, "deletion.requestedAt": 1 };
const statuses: VideoUploadEntity["status"][] = ["UPLOADING", "STAGED", "PENDING_REVIEW", "APPROVED", "REJECTED", "READY", "UNPUBLISHED", "DELETING"];
const playable = (row: { status: string }) => ["READY", "PENDING_REVIEW", "REJECTED"].includes(row.status);
const playbackSummary = ({ renditions, job, ...row }: VideoUploadEntity) => ({
  ...row,
  ...(job ? { job: { state: job.state, progress: job.progress, phase: job.phase, updatedAt: job.updatedAt,
    failure: recordingFailure({ status: row.status, job }) } } : {}),
  adaptive: Boolean(renditions?.length), ...(playable(row) ? { videoUrl: videoUploadUrl(row.id) } : {}),
});

export async function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async () => {
    const id = req.nextUrl.searchParams.get("id");
    if (id) {
      if (!z.string().uuid().safeParse(id).success) throw new DashboardError(400, "Invalid recording ID.");
      return recordingDriver().withDatabase(async db => {
        const row = await db.collection<VideoUploadEntity>("video_uploads").findOne({ id, storage: "azure_blob" }, { projection });
        if (!row) throw new DashboardError(404, "Recording unavailable.");
        const dashboard = tutorDashboardDb(db);
        const [batch, session, attendance, release, enrollments] = await Promise.all([
          row.batchId ? db.collection("batches").findOne({ id: row.batchId }, { projection: { batchCode: 1 } }) : null,
          row.classId ? dashboard.collection("class_sessions").findOne({ id: row.classId, batchId: row.batchId, courseId: row.courseId },
            { projection: { _id: 0, title: 1, startsAt: 1, endsAt: 1 } }) : null,
          row.classId ? dashboard.collection("class_attendance").distinct("studentId", { classId: row.classId, status: "PRESENT" }) : [],
          published(db).findOne({ _id: row.courseId }),
          database("commerce").withDatabase(store => store.collection<EnrollmentEntity>("enrollments")
            .find({ courseId: row.courseId, ...(row.batchId ? { cohortBatchId: row.batchId } : {}), status: "ENROLLED" }).toArray()),
        ]);
        const materials = release?.data.levels[row.weekNumber - 1]?.lessons.flatMap(lesson => lesson.materials) || [];
        const audience = new Set(enrollments.filter(allowsReplay).map(item => item.studentId)).size;
        return { ...playbackSummary(row), session, batchCode: batch?.batchCode,
          attendance: attendance.length, audience, materials: materials.map(file => ({
            id: file.id, name: file.name, bytes: file.bytes,
            url: "/api/learning/builder?" + new URLSearchParams({ course: row.courseId, release: "1", asset: file.id }),
          })) };
      });
    }
    const [recordings, notices] = await Promise.all([
      recordingDriver().withDatabase(db => db.collection<VideoUploadEntity>("video_uploads")
        .find({ status: { $in: statuses }, storage: "azure_blob" }, { projection }).sort({ createdAt: -1, id: -1 }).limit(100).toArray()),
      latestPublications(),
    ]);
    return { recordings: recordings.map(playbackSummary),
      notifications: notices.map(({ _id, ...event }) => ({ id: _id, ...event })) };
  });
}

export async function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const body = z.discriminatedUnion("action", [
      z.object({ action: z.literal("unpublish"), id: z.string().uuid() }).strict(),
      z.object({ action: z.enum(["approve", "changes"]), id: z.string().uuid(),
        checks: z.array(z.enum(["quality", "topic", "privacy", "materials", "details"])).max(recordingChecklist.length)
          .transform(values => [...new Set(values)]), note: z.string().trim().max(1500) }).strict(),
    ]).parse(await readBody(req));
    if (body.action !== "unpublish") return decideRecording(body.id, actor, body.action, body.checks, body.note);
    const mongo = recordingDriver();
    const result = await mongo.transaction(() => mongo.withDatabase(async (db, tx) => {
      const rows = db.collection<VideoUploadEntity>("video_uploads");
      const now = new Date();
      const upload = await rows.findOneAndUpdate({ id: body.id, status: "READY", storage: "azure_blob" },
        { $set: { status: "UNPUBLISHED", unpublishedAt: now, unpublishedBy: actor } }, { session: tx });
      if (!upload) return Boolean(await rows.findOne({ id: body.id, status: "UNPUBLISHED" }, { session: tx }));
      await writeWorkflow(db, { id: randomUUID(), action: "RECORDING_UNPUBLISHED",
        actorUserId: actor, targetId: upload.id, occurredAt: now }, { session: tx });
      const videoUrl = videoUploadUrl(upload.id);
      await publications(db).updateOne({ _id: upload.id }, { $set: { unpublishedAt: now } }, { session: tx });
      await db.collection("course_videos").deleteMany({ courseId: upload.courseId, videoUrl }, { session: tx });
      await db.collection("courses").updateOne({ id: upload.courseId, "weeklyPlan.videoUrl": videoUrl },
        { $unset: { "weeklyPlan.$[entry].videoUrl": "" } },
        { session: tx, arrayFilters: [{ "entry.videoUrl": videoUrl }] });
      return true;
    }));
    if (!result) throw new DashboardError(404, "Recording unavailable.");
    await invalidatePlaybackCache(body.id);
    return { success: true };
  });
}
