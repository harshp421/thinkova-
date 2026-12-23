import { hasSubscriptionAccess } from "@backend/lib/enrolment-access";
import { activeLearningEnrollment, enrollmentProgress } from "@backend/lib/student-enrollment";
import { requireStudentAccess } from "@backend/lib/student-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { getStudentProgressData } from "@shared/data/progress-data";
import type { CourseEntity, CourseProgressEntity } from "@backend/database/types";

export async function GET(req: NextRequest) {
  try {
    const studentId = req.nextUrl.searchParams.get("studentId");
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const requestedCourse = req.nextUrl.searchParams.get("courseId")?.trim();

    if (!studentId) {
      return NextResponse.json({ error: "Missing required studentId parameter." }, { status: 400 });
    }

    const [student, analysis, enrollments] = await Promise.all([
      dbManager.commerce.getStudentById(studentId),
      dbManager.commerce.getLearningAnalysis(studentId),
      dbManager.commerce.getEnrollmentsByStudentId(studentId),
    ]);

    const activeEnrollments = (enrollments || []).filter(
      (e) => (e.status === "ENROLLED" && hasSubscriptionAccess(e)) || e.status === "PENDING_PAYMENT"
    );
    const enrollment = activeLearningEnrollment(enrollments, requestedCourse);
    const progress = enrollment ? await enrollmentProgress(enrollment, enrollments) : null;
    const courseId = enrollment?.courseId || requestedCourse;
    const isEnrolled = Boolean(enrollment);
    const courseIds = [...new Set(enrollments.map((row) => row.courseId).filter((id): id is string => !!id))];
    const activeCourses = courseIds.flatMap((id) => {
      const row = activeLearningEnrollment(enrollments, id);
      return row ? [row] : [];
    });
    const [catalog, courseRows] = activeCourses.length ? await Promise.all([
      dbRouter.find<CourseEntity>("courses", { id: { $in: activeCourses.map((row) => row.courseId) } }, undefined, "schools"),
      dbRouter.find<CourseProgressEntity>("course_progress", { studentId, enrollmentId: { $in: activeCourses.map((row) => row.id) } }, undefined, "commerce"),
    ]) : [[], []];

    const studentName = student?.fullName || "Learner";
    const completedLevels = progress
      ? progress.milestones.filter((m) => m.completed).length
      : 0;
    const detailedProgress = getStudentProgressData(studentId, courseId, studentName, completedLevels);

    return NextResponse.json({
      success: true,
      student: student || { id: studentId, fullName: studentName },
      isEnrolled,
      activeEnrollments,
      courses: [...new Map(activeCourses.map((row) => {
        const course = catalog.find((item) => item.id === row.courseId);
        const current = courseRows.find((item) => item.enrollmentId === row.id && item.courseId === row.courseId);
        return [row.courseId, { id: row.courseId, title: course?.title || current?.courseTitle || row.courseId,
          trackName: course?.trackName, level: current?.currentWeek || row.currentLevel || 1,
          totalLevels: current?.totalWeeks || course?.weeklyPlan?.length || 0, percentage: current?.completionPercentage || 0 }];
      })).values()],
      progress: isEnrolled ? progress : null,
      analysis: analysis || null,
      detailedProgress: isEnrolled ? detailedProgress : null,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}


export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const studentId = String(body.studentId || "").trim();
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const milestoneId = String(body.milestoneId || "").trim();

    if (!studentId) {
      return NextResponse.json({ error: "Missing required studentId parameter." }, { status: 400 });
    }

    const courseId = typeof body.courseId === "string" ? body.courseId.trim() : undefined;
    return await dbRouter.commerceTransaction(async () => {
      const terms = await dbManager.commerce.getEnrollmentsByStudentId(studentId);
      const enrollment = activeLearningEnrollment(terms, courseId);
      if (!enrollment) return NextResponse.json({ error: "Course unavailable." }, { status: 403 });
      const current = await enrollmentProgress(enrollment, terms);
      if (!current) return NextResponse.json({ error: "No active progress found for this student." }, { status: 404 });
      const target = current.milestones.find((milestone) => milestone.id === milestoneId);
      if (!target) return NextResponse.json({ error: "Milestone unavailable." }, { status: 404 });
      const reviewed = target.completed && target.tutorNote && target.score !== undefined && target.score <= 5;
      if (reviewed) return NextResponse.json({ error: "Tutor-reviewed milestones are managed by the tutor." }, { status: 409 });
      const now = new Date();
      const milestones = current.milestones.map((milestone) => milestone.id === milestoneId ? {
        ...milestone, completed: !milestone.completed, completedAt: !milestone.completed ? now : undefined,
        score: !milestone.completed ? (milestone.score || 95) : undefined,
      } : milestone);
      const completedCount = milestones.filter((milestone) => milestone.completed).length;
      const completedMinutes = Math.min(current.totalEstimatedMinutes, completedCount * 90);
      const updated = await dbManager.commerce.upsertCourseProgress({
        ...current, enrollmentId: enrollment.id, milestones,
        completionPercentage: Math.round(completedCount / milestones.length * 100),
        completedMinutes, lengthLeftMinutes: Math.max(0, current.totalEstimatedMinutes - completedMinutes),
        currentWeek: Math.max(current.currentWeek, Math.min(current.totalWeeks, completedCount + 1)),
        lastActiveAt: now, updatedAt: now,
      });
      return NextResponse.json({ success: true, progress: updated });
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

