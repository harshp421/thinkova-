import { requireStudentAccess } from "@backend/lib/student-access";
import { resolveCourseFallback } from "@backend/lib/tutor-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";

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
      (e) => e.status === "ENROLLED" && (!requestedCourse || e.courseId === requestedCourse)
    );
    if (!enrolled) {
      return NextResponse.json({ error: "Enrollment required" }, { status: 403 });
    }
    const courseId = enrolled.courseId || requestedCourse || "robotics-starter";
    const studentProgress = await dbManager.commerce.getCourseProgressByStudent(studentId!, courseId);

    // Dynamic fetch from thinkova_schools.course_videos & shared curriculum (preferring student's batch, fallback to course-wide)
    const [video, shared] = await Promise.all([
      dbManager.schools.getCourseVideoByWeek(courseId, weekNumber, enrolled.cohortBatchId),
      dbManager.commerce.getSharedCurriculum(courseId, enrolled.cohortBatchId),
    ]);

    const fallback = resolveCourseFallback(courseId, shared.course);
    const weeklyPlan = shared.weeklyPlan.length > 0 ? shared.weeklyPlan : fallback.weeklyPlan;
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
          duration: planItem?.recordingDuration || "18 min",
        }
      : null;

    return NextResponse.json({
      success: true,
      courseId,
      batchId: enrolled.cohortBatchId || null,
      weekNumber,
      isEnrolled: true,
      courseTitle: shared.course?.title || fallback.courseTitle,
      hasUploadedVideo,
      video: resolvedVideo,
      weeklyPlan,
      currentMilestone: studentProgress?.milestones.find((m) => m.weekNumber === weekNumber) || null,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
