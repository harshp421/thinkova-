import { dashboardRequest, readBody } from "@backend/admin/access";
import { deleteRecording } from "@backend/recordings/delete";
import { recordingUuid } from "@backend/lib/video-uploads";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

export const DELETE = (req: NextRequest) => dashboardRequest(req, "SUPER_ADMIN", async actor => {
  const body = z.object({ id: z.string().regex(recordingUuid), videoUrl: z.string().min(1).max(1500) }).strict().parse(await readBody(req));
  const result = await deleteRecording(body.id, body.videoUrl, actor);
  return NextResponse.json(result, { status: result.status === "DELETED" ? 200 : 202 });
});
