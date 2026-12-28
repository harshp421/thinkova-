import {allowsReplay} from "@backend/lib/enrolment-access";
import { mediaPlaylist, trackBlob } from "@backend/recordings/adaptive";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { buildProtectedPlaybackUrl, DEFAULT_PLAYBACK_SAS_TTL_SECONDS } from "@backend/lib/video-cdn";
import { recordingUuid, requireAzureVideoStorage, videoUploadUrl } from "@backend/lib/video-uploads";
import { assignedRecordingCourses, findPublication } from "@backend/recordings/library";

export const runtime = "nodejs";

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
  if (!recordingUuid.test(uploadId)) {
    return noStoreJson({ error: "Video unavailable" }, 404);
  }

  const upload = await dbManager.schools.getVideoUpload(uploadId);
  if (
    !upload ||
    upload.id !== uploadId ||
    upload.unpublishedAt ||
    (upload.status !== "READY" && !(session.role === "SUPER_ADMIN" && upload.approvalRequired &&
      ["PENDING_REVIEW", "REJECTED"].includes(upload.status) && upload.etag && upload.blobUrl)) ||
    upload.storage === "local_disk"
  ) {
    return noStoreJson({ error: "Video unavailable" }, 404);
  }
  const blobMatch = /^(?:[-a-z0-9_]+\/week-\d+\/)?([a-f0-9-]{36})\.(mp4|mov|webm|m4v)$/.exec(upload.blobName);
  if (blobMatch?.[1] !== uploadId) return noStoreJson({ error: "Video unavailable" }, 404);

  let allowed = session.role === "SUPER_ADMIN";
  if (session.role === "TUTOR" && Boolean(session.userId)) {
    const batchAccess = await verifyTutorVideoAccess(session, upload.batchId);
    if (batchAccess.allowed) {
      const assignment = await assignedRecordingCourses(session, upload.batchId);
      const assigned = assignment.tutor && assignment.courseIds?.includes(upload.courseId);
      if (assigned && upload.uploadedByAdmin) {
        const published = await findPublication(uploadId);
        allowed =
          !!published &&
          !!upload.batchId &&
          published.tutorId === assignment.tutor?.id &&
          upload.tutorId === published.tutorId &&
          published.batchId === upload.batchId &&
          published.courseId === upload.courseId &&
          published.videoUrl === videoUploadUrl(uploadId);
      } else allowed = !!assigned && session.userId === upload.ownerUserId;
    }
  }
  if (session.role === "PARENT") {
    const requestedStudentId = req.nextUrl.searchParams.get("studentId")?.trim();
    const students = requestedStudentId
      ? [await dbManager.commerce.getStudentById(requestedStudentId)]
      : await dbManager.commerce.getStudentsByParentId(session.userId);
    const scopedStudents = students.flatMap(student => student?.parentUserId === session.userId ? [student] : []);

    if (scopedStudents.length > 0) {
      const publication = await findPublication(uploadId);
      for (const student of scopedStudents) {
        const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(student.id);
        for (const enrollment of enrollments) {
          if (!allowsReplay(enrollment) || enrollment.status !== "ENROLLED" || enrollment.courseId !== upload.courseId) continue;
          if (upload.batchId && upload.batchId !== enrollment.cohortBatchId) continue;
          if (
            publication?.videoUrl === videoUploadUrl(uploadId) &&
            publication.courseId === upload.courseId &&
            publication.batchId === upload.batchId
          ) {
            allowed = true;
            break;
          }
          const published = await dbManager.schools.getCourseVideoByWeek(
            upload.courseId,
            upload.weekNumber,
            enrollment.cohortBatchId,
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
    const tracks = upload.renditions || [];
    const query = req.nextUrl.searchParams;
    const stream = query.get("stream");
    const link = (kind: string, height?: number) => {
      const p = new URLSearchParams({ stream: kind });
      if (height) p.set("height", String(height));
      if (query.get("studentId")) p.set("studentId", query.get("studentId")!);
      return videoUploadUrl(uploadId) + "?" + p;
    };
    if (stream === "info")
      return noStoreJson({ adaptive: tracks.length > 0, expiresIn: DEFAULT_PLAYBACK_SAS_TTL_SECONDS }, 200);
    const playlist = (text: string) =>
      new NextResponse(text, {
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "private, no-store",
          Vary: "Cookie, Authorization",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (stream === "master" && tracks.length)
      return playlist(
        [
          "#EXTM3U",
          "#EXT-X-VERSION:4",
          "#EXT-X-INDEPENDENT-SEGMENTS",
          ...tracks.flatMap((t) => [
            "#EXT-X-STREAM-INF:BANDWIDTH=" + t.bandwidth,
            link("playlist", t.height),
          ]),
          "",
        ].join("\n"),
      );
    const track = tracks.find((t) => String(t.height) === query.get("height"));
    if (stream === "playlist" && track) {
      const mediaUrl = process.env.VIDEO_DIRECT_HLS_MEDIA === "true"
        ? buildProtectedPlaybackUrl(config, trackBlob(upload.blobName, track.height), "video/mp2t", new Date(), 300).url
        : link("media", track.height);
      return playlist(mediaPlaylist(track, mediaUrl));
    }
    if (stream !== null && (stream !== "media" || !track))
      return noStoreJson({ error: "Video unavailable" }, 404);
    // Every byte-range request rechecks the session. No SAS is persisted in a playlist.
    const playback = buildProtectedPlaybackUrl(
      config,
      stream && track ? trackBlob(upload.blobName, track.height) : upload.blobName,
      stream ? "video/mp2t" : upload.contentType,
      new Date(),
      DEFAULT_PLAYBACK_SAS_TTL_SECONDS,
    );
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
