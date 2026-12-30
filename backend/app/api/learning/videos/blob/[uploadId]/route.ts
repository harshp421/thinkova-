import { allowsReplay } from "@backend/lib/enrolment-access";
import { mediaPlaylist, trackBlob } from "@backend/recordings/adaptive";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import {
  getCachedPlaybackPlaylist,
  getCachedPlaybackUrl,
  getPlaybackInvalidationVersion,
  HLS_DIRECT_MIN_REMAINING_SECONDS,
  playbackUploadFingerprint,
  setCachedPlaybackPlaylist,
  setCachedPlaybackUrl,
} from "@backend/lib/playback-cache";
import { verifyTutorVideoAccess } from "@backend/lib/tutor-access";
import { buildProtectedPlaybackUrl, getVideoCdnConfig } from "@backend/lib/video-cdn";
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
  // Always validate the caller's session, recording availability, and entitlements
  // live against MongoDB so unpublish, deletion, and access revocation take effect immediately.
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

  const normalizedStudentId =
    session.role === "PARENT" ? req.nextUrl.searchParams.get("studentId")?.trim() || undefined : undefined;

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
    const students = normalizedStudentId
      ? [await dbManager.commerce.getStudentById(normalizedStudentId)]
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
    const cdn = getVideoCdnConfig();
    const sasTtlSeconds = cdn.playbackTtlSeconds;
    const tracks = upload.renditions || [];
    const query = req.nextUrl.searchParams;
    const stream = query.get("stream");
    const link = (kind: string, height?: number) => {
      const p = new URLSearchParams({ stream: kind });
      if (height) p.set("height", String(height));
      if (normalizedStudentId) p.set("studentId", normalizedStudentId);
      return videoUploadUrl(uploadId) + "?" + p;
    };

    if (stream === "info")
      return noStoreJson({ adaptive: tracks.length > 0, expiresIn: sasTtlSeconds }, 200);

    const cacheableUpload = upload.status === "READY" && !upload.unpublishedAt && upload.storage === "azure_blob";
    const fingerprint = playbackUploadFingerprint(upload);
    // Read the per-upload invalidation version once per authorized cacheable request.
    // A null version (Redis disabled, failed, or circuit-open) cleanly bypasses cache.
    const invalidationVersion = cacheableUpload ? await getPlaybackInvalidationVersion(uploadId) : null;

    const resolveSignedPlayback = async (
      blobName: string,
      contentType: string,
      ttlSeconds: number,
      minRemainingSeconds?: number,
    ) => {
      if (invalidationVersion !== null) {
        const cacheParams = {
          uploadId,
          uploadFingerprint: fingerprint,
          invalidationVersion,
          accountName: config.accountName,
          containerName: config.containerName,
          endpointSuffix: config.endpointSuffix,
          blobName,
          contentType,
          cdnEndpoint: cdn.endpoint,
          stripContainer: cdn.stripContainer,
          cacheControl: cdn.cacheControl,
          sasTtlSeconds: ttlSeconds,
          ...(minRemainingSeconds !== undefined ? { minRemainingSeconds } : {}),
        };
        const cached = await getCachedPlaybackUrl(cacheParams);
        if (cached) return cached;
        const fresh = buildProtectedPlaybackUrl(config, blobName, contentType, new Date(), ttlSeconds);
        await setCachedPlaybackUrl(cacheParams, fresh);
        return fresh;
      }
      return buildProtectedPlaybackUrl(config, blobName, contentType, new Date(), ttlSeconds);
    };

    const playlist = (text: string) =>
      new NextResponse(text, {
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "private, no-store",
          Vary: "Cookie, Authorization",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (stream === "master" && tracks.length) {
      const masterParams =
        invalidationVersion !== null
          ? {
              uploadId,
              uploadFingerprint: fingerprint,
              invalidationVersion,
              stream: "master" as const,
              studentId: normalizedStudentId,
            }
          : null;
      let text = masterParams ? await getCachedPlaybackPlaylist(masterParams) : null;
      if (!text) {
        text = [
          "#EXTM3U",
          "#EXT-X-VERSION:4",
          "#EXT-X-INDEPENDENT-SEGMENTS",
          ...tracks.flatMap((t) => [
            "#EXT-X-STREAM-INF:BANDWIDTH=" + t.bandwidth,
            link("playlist", t.height),
          ]),
          "",
        ].join("\n");
        if (masterParams) await setCachedPlaybackPlaylist(masterParams, text);
      }
      return playlist(text);
    }
    const track = tracks.find((t) => String(t.height) === query.get("height"));
    if (stream === "playlist" && track) {
      if (process.env.VIDEO_DIRECT_HLS_MEDIA === "true") {
        const hlsDirectTtl = Math.min(300, sasTtlSeconds);
        const mediaUrl = (
          await resolveSignedPlayback(
            trackBlob(upload.blobName, track.height),
            "video/mp2t",
            hlsDirectTtl,
            HLS_DIRECT_MIN_REMAINING_SECONDS,
          )
        ).url;
        return playlist(mediaPlaylist(track, mediaUrl));
      }
      const trackParams =
        invalidationVersion !== null
          ? {
              uploadId,
              uploadFingerprint: fingerprint,
              invalidationVersion,
              stream: "playlist" as const,
              height: track.height,
              studentId: normalizedStudentId,
            }
          : null;
      let text = trackParams ? await getCachedPlaybackPlaylist(trackParams) : null;
      if (!text) {
        text = mediaPlaylist(track, link("media", track.height));
        if (trackParams) await setCachedPlaybackPlaylist(trackParams, text);
      }
      return playlist(text);
    }
    if (stream !== null && (stream !== "media" || !track))
      return noStoreJson({ error: "Video unavailable" }, 404);
    // Every byte-range request rechecks the session and entitlements live. No SAS is persisted in a playlist.
    const playback = await resolveSignedPlayback(
      stream && track ? trackBlob(upload.blobName, track.height) : upload.blobName,
      stream ? "video/mp2t" : upload.contentType,
      sasTtlSeconds,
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
