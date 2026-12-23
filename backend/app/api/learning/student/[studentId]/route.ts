import {paused} from "@backend/lib/enrolment-access";
import { nextAssignedSession } from "@backend/lib/tutor-class-sessions";
import { requireStudentAccess } from "@backend/lib/student-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { allCourses, getCourseById } from "@shared/data/tracks";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ studentId: string }> }
) {
  try {
    const { studentId } = await params;
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const requestedCourseId = req.nextUrl.searchParams.get("courseId") || undefined;

    // 1. Fetch student from MongoDB Atlas
    const student = await dbManager.commerce.getStudentById(studentId);
    if (!student) {
      return NextResponse.json({ error: "Student not found." }, { status: 404 });
    }

    // 2. Query active enrollments for this student
    const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(student.id);
    const activeEnrollments = (enrollments || []).filter(
      (e) => !paused(e) && e.status === "ENROLLED" || e.status === "PENDING_PAYMENT"
    );
    const activeEnrollment = requestedCourseId
      ? activeEnrollments.find((e) => e.courseId === requestedCourseId)
      : activeEnrollments.find((e) => e.status === "ENROLLED") || activeEnrollments[0];

    // If the student has no active enrollments yet, return a clean unenrolled state
    if (!activeEnrollment || activeEnrollment.status !== "ENROLLED") {
      return NextResponse.json({
        success: true,
        student,
        course: null,
        isEnrolled: false,
        activeLevelNumber: 0,
        progressPercentage: 0,
        nextLiveClass: null,
        levels: [],
        activeBuildTask: null,
        materials: [],
        otherCourses: allCourses.slice(0, 3).map((c) => ({
          id: c.id,
          title: c.title,
          batchDate: c.nextBatch,
          image: c.image,
        })),
      });
    }

    const courseId = activeEnrollment.courseId;
    if (!courseId) return NextResponse.json({ error: "Course assignment missing." }, { status: 409 });
    const [dbCourse, tutorVideos, courseProgress, assessments] = await Promise.all([
      dbManager.schools.getCourseById(courseId),
      dbManager.schools.getCourseVideos(courseId, activeEnrollment.cohortBatchId),
      dbManager.commerce.getCourseProgressByStudent(student.id, courseId, activeEnrollment.id),
      dbManager.commerce.getAssessmentsByStudentId(student.id),
    ]);

    const fallbackCourse = getCourseById(courseId);
    const course = dbCourse || fallbackCourse;
    if (!course) return NextResponse.json({ error: "Course unavailable." }, { status: 404 });

    const videoMap = new Map(tutorVideos.filter(v => !v.batchId).map(v => [v.weekNumber, v.videoUrl]));
    for (const video of tutorVideos) {
      if (video.batchId && video.batchId === activeEnrollment.cohortBatchId) videoMap.set(video.weekNumber, video.videoUrl);
    }
    const weeklyPlan = dbCourse?.weeklyPlan || fallbackCourse?.weeklyPlan || [];

    // Derive completed milestones from MongoDB Atlas
    const completedSet = new Set<number>();
    if (courseProgress?.milestones) {
      courseProgress.milestones.forEach((m) => {
        if (m.completed) completedSet.add(m.weekNumber);
      });
    }
    if (assessments) {
      assessments.forEach((a) => {
        if (a.cohortBatchId === activeEnrollment.cohortBatchId && (a.courseId === courseId || (!a.courseId && enrollments.filter(e => e.cohortBatchId === a.cohortBatchId).length === 1)) && a.attendance === "PRESENT" && a.tutorScore >= 3) {
          completedSet.add(a.levelNumber);
        }
      });
    }

    const currentActiveLevel = courseProgress?.currentWeek || (completedSet.size + 1);

    // Build levels dynamically from real weeklyPlan
    const levels = weeklyPlan.map((wp) => {
      const planItem = wp as unknown as { week: number; title: string; subtitle?: string; videoUrl?: string; recordingDuration?: string };
      const isCompleted = completedSet.has(planItem.week);
      const isActive = planItem.week === currentActiveLevel && !isCompleted;
      const isLocked = planItem.week > currentActiveLevel;

      const weekVideo = videoMap.get(planItem.week) || (planItem.videoUrl ? planItem.videoUrl : undefined);

      return {
        levelNumber: planItem.week,
        title: `Level ${planItem.week} · ${planItem.title}`,
        weekTitle: isCompleted
          ? `Week ${planItem.week} · completed`
          : isActive
          ? `Week ${planItem.week} · in progress`
          : `Week ${planItem.week} · opens after level ${planItem.week - 1}`,
        status: isCompleted ? "completed" : isActive ? "in_progress" : "locked",
        score: courseProgress?.milestones?.find(item => item.weekNumber === planItem.week)?.score,
        actionLabel: isCompleted ? "Review" : isActive ? "In progress" : undefined,
        lessons: [
          {
            id: `lesson-${planItem.week}-1`,
            lessonNumber: 1,
            title: planItem.title,
            type: "Video",
            duration: planItem.recordingDuration || "",
            status: isCompleted ? "done" : isActive ? "resume" : "up_next",
            videoUrl: weekVideo,
          },
        ],
      };
    });

    // The authorized class-sessions endpoint is the source of meeting availability.
    const activeBuildTask = null;
    const materials: never[] = [];
    const nextLiveClass = await nextAssignedSession(activeEnrollment.cohortBatchId, courseId);

    const progressPercentage = levels.length > 0
      ? Math.round((completedSet.size / levels.length) * 100)
      : 0;

    return NextResponse.json({
      success: true,
      student,
      course,
      isEnrolled: true,
      activeLevelNumber: currentActiveLevel,
      progressPercentage,
      nextLiveClass,
      levels,
      activeBuildTask,
      materials,
      otherCourses: allCourses
        .filter((c) => c.id !== course.id)
        .slice(0, 2)
        .map((c) => ({
          id: c.id,
          title: c.title,
          batchDate: c.nextBatch,
          image: c.image,
        })),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
