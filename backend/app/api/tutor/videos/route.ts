import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import {
  getAssignedCatalog,
  verifyTutorVideoAccess,
} from "@backend/lib/tutor-access";
import { getAzureBlobConfig, isValidVideoUrl } from "@backend/lib/video-storage";
import { videoUploadId } from "@backend/lib/video-uploads";
import { assignedRecordingCourses, latestPublications } from "@backend/recordings/library";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const requested = req.nextUrl.searchParams.get("courseId")?.trim();
    const batchId = req.nextUrl.searchParams.get("batchId")?.trim() || undefined;
    const access = await verifyTutorVideoAccess(session, batchId);
    if (!access.allowed) return NextResponse.json({ error: access.error }, { status: access.status });

    const assignment = await assignedRecordingCourses(session, batchId);
    const courses = await getAssignedCatalog(assignment.courseIds);
    const courseId = requested || courses[0]?.id;
    const storageMode = getAzureBlobConfig() ? "azure_blob" : "local_disk";
    if (!courseId) return NextResponse.json({ success: true, courses, courseId: null, batchId: batchId ?? null,
      weeklyPlan: [], recordings: [], videos: [], storageMode }, { headers: { "Cache-Control": "no-store" } });
    if (!courses.some(row => row.id === courseId)) {
      return NextResponse.json({ error: "Course unavailable for this assignment." }, { status: 403 });
    }
    const shared = await dbManager.commerce.getSharedCurriculum(courseId, batchId);
    if (!shared.course) return NextResponse.json({ error: "Course unavailable." }, { status: 404 });
    const basePlan = shared.weeklyPlan;
    const videoByWeek = new Map<number, (typeof shared.videos)[number]>();
    for (const v of shared.videos) {
      if (!v.batchId) videoByWeek.set(v.weekNumber, v);
    }
    if (batchId) {
      for (const v of shared.videos) {
        if (v.batchId === batchId) videoByWeek.set(v.weekNumber, v);
      }
    }

    const weeklyPlan = basePlan.map((wp) => {
      const matched = videoByWeek.get(wp.week);
      return {
        ...wp,
        videoUrl: matched?.videoUrl || wp.videoUrl,
        recordingDuration: matched?.duration || wp.recordingDuration,
        notes: matched?.notes,
        videoTitle: matched?.title,
        batchId: matched?.batchId,
      };
    });

    return NextResponse.json({
      success: true,
      courseId,
      batchId: batchId || null,
      courseTitle: shared.course.title,
      courses,
      recordings: assignment.tutor ? (await latestPublications(assignment.tutor.id)).filter(row =>
        courses.some(course => course.id === row.courseId) && (!batchId || !row.batchId || row.batchId === batchId)) : [],
      weeklyPlan,
      videos: shared.videos,
      storageMode: getAzureBlobConfig() ? "azure_blob" : "local_disk",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const courseId = String(body.courseId || "").trim();
    const weekNumber = Number(body.weekNumber || 1);
    const videoUrl = String(body.videoUrl || "").trim();
    const title = String(body.title || `Level ${weekNumber} Lab Recording`).trim();
    const duration = String(body.duration || "").trim();
    const notes = body.notes ? String(body.notes).trim() : undefined;
    const batchId = body.batchId ? String(body.batchId).trim() : undefined;

    if (session.role === "TUTOR" && !batchId) {
      return NextResponse.json({ error: "Choose an assigned batch before publishing." }, { status: 403 });
    }
    const authCheck = await verifyTutorVideoAccess(session, batchId);
    if (!authCheck.allowed) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
    }

    if (!courseId) {
      return NextResponse.json({ error: "Missing required 'courseId' parameter" }, { status: 400 });
    }
    const { tutor, courseIds } = await assignedRecordingCourses(session, batchId);
    const tutorName = tutor?.fullName ?? session.fullName;
    const tutorId = tutor?.id ?? session.userId;
    const course = await dbManager.schools.getCourseById(courseId);
    if (course?.status !== "ACTIVE") return NextResponse.json({ error: "Course unavailable." }, { status: 404 });
    if (courseIds && !courseIds.includes(courseId)) {
      return NextResponse.json({ error: "An active tutor assignment for this course is required." }, { status: 403 });
    }
    if (!Number.isInteger(weekNumber) || weekNumber < 1 || weekNumber > 16) {
      return NextResponse.json({ error: "Invalid 'weekNumber'. Expected an integer between 1 and 16." }, { status: 400 });
    }
    if (!videoUrl || !isValidVideoUrl(videoUrl)) {
      return NextResponse.json(
        { error: "Please provide a valid HTTP(S) video URL or upload a lesson video file." },
        { status: 400 }
      );
    }
    const uploadId = videoUploadId(videoUrl);
    if (uploadId) {
      const upload = await dbManager.schools.getVideoUpload(uploadId);
      if (!upload || upload.status !== "READY" ||
        (upload.ownerUserId !== session.userId && session.role !== "SUPER_ADMIN") ||
        upload.courseId !== courseId || upload.weekNumber !== weekNumber || upload.batchId !== batchId) {
        return NextResponse.json({ error: "A verified video upload matching this course, week and batch is required." }, { status: 409 });
      }
    }

    const videoEntity = {
      id: batchId ? `vid_${courseId}_${batchId}_w${weekNumber}` : `vid_${courseId}_w${weekNumber}`,
      courseId,
      batchId,
      weekNumber,
      title,
      videoUrl,
      tutorId,
      tutorName,
      duration,
      notes,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // 1. Save video entity & sync into thinkova_schools.courses weeklyPlan
    await dbManager.schools.upsertCourseVideo(videoEntity);

    // 2. Real-time sync into active student course_progress in thinkova_commerce
    const enrollments = await dbRouter.find<{ studentId: string; id: string }>("enrollments",
      { status: "ENROLLED", courseId, ...(batchId ? { cohortBatchId: batchId } : {}) }, undefined, "commerce");

    const seenStudentIds = new Set<string>();
    for (const enr of enrollments) {
      if (seenStudentIds.has(enr.studentId)) continue;
      seenStudentIds.add(enr.studentId);

      const progress = await dbManager.commerce.getCourseProgressByStudent(enr.studentId, courseId);
      if (progress?.enrollmentId === enr.id && progress.milestones) {
        let changed = false;
        const updatedMilestones = progress.milestones.map((m) => {
          if (m.weekNumber === weekNumber) {
            changed = true;
            return { ...m, videoUrl };
          }
          return m;
        });
        if (changed) {
          await dbManager.commerce.upsertCourseProgress({
            ...progress,
            milestones: updatedMilestones,
            updatedAt: new Date(),
          });
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: `Video uploaded and synchronized in real time for ${courseId} (Level ${weekNumber})!`,
      video: videoEntity,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
