import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { buildProtectedPlaybackUrl } from "@backend/lib/video-cdn";
import { requireAzureVideoStorage, videoUploadUrl } from "@backend/lib/video-uploads";
import { assignedRecordingCourses, findPublication } from "@backend/recordings/library";

export const runtime = "nodejs";

const UUID_REGEX = /^[a-f0-9-]{36}$/;

function noStoreJson(body: Record<string, unknown>, status: number) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Pragma: "no-cache",
      Vary: "Cookie, Authorization, Origin",
    },
  });
}

async function handlePlayback(req: NextRequest, { params }: { params: Promise<{ uploadId: string }> }) {
  const session = await getSessionFromRequest(req);
  if (!session) return noStoreJson({ error: "Authentication required" }, 401);

  const { uploadId } = await params;
  if (!UUID_REGEX.test(uploadId)) {
    return noStoreJson({ error: "Video unavailable" }, 404);
  }

  const upload = await dbManager.schools.getVideoUpload(uploadId);
  if (!upload || upload.status !== "READY" || upload.storage === "local_disk") {
    return noStoreJson({ error: "Video unavailable" }, 404);
  }

  let allowed = session.role === "SUPER_ADMIN";
  if (session.role === "TUTOR" && session.userId === upload.ownerUserId) {
    const batchAccess = await verifyTutorVideoAccess(session, upload.batchId);
    if (batchAccess.allowed) {
      const assignment = await assignedRecordingCourses(session, upload.batchId);
      allowed = assignment.courseIds === null || assignment.courseIds.includes(upload.courseId);
    }
  }
  if (session.role === "PARENT") {
    const requestedStudentId = req.nextUrl.searchParams.get("studentId")?.trim();
    const students = await dbManager.commerce.getStudentsByParentId(session.userId);
    const scopedStudents = requestedStudentId
      ? students.filter((student) => student.id === requestedStudentId)
      : students;

    if (scopedStudents.length > 0) {
      const publication = await findPublication(uploadId);
      for (const student of scopedStudents) {
        const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(student.id);
        for (const enrollment of enrollments) {
          if (enrollment.status !== "ENROLLED" || enrollment.courseId !== upload.courseId) continue;
          if (upload.batchId && upload.batchId !== enrollment.cohortBatchId) continue;
          if (publication?.courseId === upload.courseId && publication.batchId === upload.batchId) {
            allowed = true;
            break;
          }
          const published = await dbManager.schools.getCourseVideoByWeek(
            upload.courseId,
            upload.weekNumber,
            enrollment.cohortBatchId
          );
          if (published?.videoUrl === videoUploadUrl(uploadId)) {
            allowed = true;
            break;
          }
        }
        if (allowed) break;
      }
    }
  }
  if (!allowed) return noStoreJson({ error: "Video unavailable" }, 404);

  try {
    const config = requireAzureVideoStorage();
    if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) {
      return noStoreJson({ error: "Video storage configuration has changed" }, 503);
    }
    const playback = buildProtectedPlaybackUrl(config, upload.blobName, upload.contentType);
    const response = NextResponse.redirect(playback.url, 307);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Vary", "Cookie, Authorization, Origin");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  } catch {
    return noStoreJson({ error: "Video storage is unavailable" }, 503);
  }
}

export const GET = handlePlayback;
export const HEAD = handlePlayback;
