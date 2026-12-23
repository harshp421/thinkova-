import { writeWorkflow } from "@backend/database/admin-dashboard";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { dashboardRequest, DashboardError, readBody } from "@backend/admin/access";
import type { VideoUploadEntity } from "@backend/database/types";
import { z } from "zod";
import { latestPublications, publications } from "@backend/recordings/library";
import { recordingDriver } from "@backend/recordings/review";
import { videoUploadUrl } from "@backend/lib/video-uploads";

export async function GET(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async () => {
    const [recordings, notices] = await Promise.all([
      recordingDriver().withDatabase(db => db.collection("video_uploads")
        .find({ status: "READY", storage: "azure_blob" }, {
          projection: { _id: 0, id: 1, originalFileName: 1, courseId: 1, batchId: 1, weekNumber: 1 },
        }).sort({ completedAt: -1 }).limit(100).toArray()),
      latestPublications(),
    ]);
    return { recordings, notifications: notices.map(({ _id, ...event }) => ({ id: _id, ...event })) };
  });
}

export async function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async actor => {
    const body = z.object({ action: z.literal("unpublish"), id: z.string().uuid() }).strict().parse(await readBody(req));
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
    return { success: true };
  });
}
