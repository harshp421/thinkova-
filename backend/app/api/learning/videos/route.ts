import {allowsReplay} from "@backend/lib/enrolment-access";
import { requireStudentAccess } from "@backend/lib/student-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { videoUploadId } from "@backend/lib/video-uploads";
import { listCourseRecordings } from "@backend/recordings/library";
import { enrollmentProgress, matchesLearningCourse } from "@backend/lib/student-enrollment";

export async function GET(req: NextRequest) {
  try {
    const requestedCourse = req.nextUrl.searchParams.get("courseId")?.trim();
    const rawWeek = Number(req.nextUrl.searchParams.get("weekNumber") || 1);
    const weekNumber = Number.isInteger(rawWeek) && rawWeek >= 1 ? rawWeek : 1;
    const studentId = req.nextUrl.searchParams.get("studentId");
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;

    const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(studentId!);
    const enrolled = enrollments.find(
      (e) => allowsReplay(e) && e.status === "ENROLLED" && (!requestedCourse || matchesLearningCourse(e.courseId, requestedCourse))
    );
    if (!enrolled) {
      return NextResponse.json({ error: "Enrollment required" }, { status: 403 });
    }
    const courseId = enrolled.courseId;
    if (!courseId) return NextResponse.json({ error: "Course assignment missing." }, { status: 409 });
    const studentProgress = await enrollmentProgress(enrolled, enrollments);

    // Dynamic fetch from thinkova_schools.course_videos & shared curriculum (preferring student's batch, fallback to course-wide)
    const [video, shared, recordings] = await Promise.all([
      dbManager.schools.getCourseVideoByWeek(courseId, weekNumber, enrolled.cohortBatchId),
      dbManager.commerce.getSharedCurriculum(courseId, enrolled.cohortBatchId),
      listCourseRecordings(courseId, weekNumber, enrolled.cohortBatchId),
    ]);

    const weeklyPlan = shared.weeklyPlan;
    const planItem = weeklyPlan.find((wp) => wp.week === weekNumber);
    const resolvedVideoUrl = video?.videoUrl || planItem?.videoUrl;
    const hasUploadedVideo = Boolean(resolvedVideoUrl);

    const resolvedVideo = hasUploadedVideo
      ? video || {
          id: `vid_${courseId}_w${weekNumber}`,
          courseId,
          weekNumber,
          title: planItem?.title || `Week ${weekNumber} Lesson`,
          videoUrl: resolvedVideoUrl!,
          duration: planItem?.recordingDuration ?? null,
        }
      : null;

    const uploadId = resolvedVideoUrl ? videoUploadId(resolvedVideoUrl) : undefined;
    const upload = uploadId ? await dbManager.schools.getVideoUpload(uploadId) : null;
    const metadata = upload?.status === "READY" && upload.courseId === courseId && upload.weekNumber === weekNumber &&
      (!upload.batchId || upload.batchId === enrolled.cohortBatchId) ? upload.metadata : undefined;

    return NextResponse.json({
      success: true,
      courseId,
      batchId: enrolled.cohortBatchId || null,
      weekNumber,
      isEnrolled: true,
      courseTitle: shared.course?.title ?? null,
      hasUploadedVideo,
      video: resolvedVideo && metadata ? { ...resolvedVideo, metadata } : resolvedVideo,
      recordings: recordings.map(({ _id, title, videoUrl, metadata, tutorName }) =>
        ({ id: _id, title, videoUrl, metadata, tutorName })),
      weeklyPlan,
      currentMilestone: studentProgress?.milestones.find((m) => m.weekNumber === weekNumber) || null,
    }, { headers: { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" } });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
