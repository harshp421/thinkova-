import {paused} from "@backend/lib/enrolment-access";
import { requireStudentAccess } from "@backend/lib/student-access";
import { NextRequest, NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";
import { getStudentProgressData } from "@shared/data/progress-data";

export async function GET(req: NextRequest) {
  try {
    const studentId = req.nextUrl.searchParams.get("studentId");
    const denied = await requireStudentAccess(req, studentId);
    if (denied) return denied;
    const courseId = req.nextUrl.searchParams.get("courseId") || "ai-for-young-creators";

    if (!studentId) {
      return NextResponse.json({ error: "Missing required studentId parameter." }, { status: 400 });
    }

    const [student, progress, analysis, enrollments] = await Promise.all([
      dbManager.commerce.getStudentById(studentId),
      dbManager.commerce.getCourseProgressByStudent(studentId, courseId),
      dbManager.commerce.getLearningAnalysis(studentId),
      dbManager.commerce.getEnrollmentsByStudentId(studentId),
    ]);

    const activeEnrollments = (enrollments || []).filter(
      (e) => e.status === "ENROLLED" || e.status === "PENDING_PAYMENT"
    );
    const isEnrolled = activeEnrollments.some(e=>e.status==="ENROLLED"&&e.courseId===courseId&&!paused(e));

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

    const currentProgress = await dbManager.commerce.getCourseProgressByStudent(studentId,typeof body.courseId==="string"?body.courseId:undefined);
    if (!currentProgress) {
      return NextResponse.json({ error: "No active progress found for this student." }, { status: 404 });
    }

    const terms = await dbManager.commerce.getEnrollmentsByStudentId(studentId);
    if(!terms.some(e=>e.id===currentProgress.enrollmentId && e.status==="ENROLLED" && !paused(e)))return NextResponse.json({error:"Course unavailable."},{status:403});
    // Toggle milestone or mark completed
    const updatedMilestones = currentProgress.milestones.map((m) => {
      if (m.id === milestoneId) {
        const completed = !m.completed;
        return {
          ...m,
          completed,
          completedAt: completed ? new Date() : undefined,
          score: completed ? (m.score || 95) : undefined,
        };
      }
      return m;
    });

    const completedCount = updatedMilestones.filter((m) => m.completed).length;
    const totalCount = updatedMilestones.length || 6;
    const completionPercentage = Math.round((completedCount / totalCount) * 100);
    const completedMinutes = completedCount * 90;
    const lengthLeftMinutes = Math.max(0, currentProgress.totalEstimatedMinutes - completedMinutes);

    const updated = await dbManager.commerce.upsertCourseProgress({
      ...currentProgress,
      milestones: updatedMilestones,
      completionPercentage,
      completedMinutes,
      lengthLeftMinutes,
      currentWeek: Math.min(currentProgress.totalWeeks, completedCount + 1),
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    });

    return NextResponse.json({
      success: true,
      progress: updated,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

