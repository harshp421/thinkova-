import { getSessionFromRequest } from "@backend/lib/auth-session";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { AssessmentEntity } from "@backend/database/types";
import { assignedRecordingCourses } from "@backend/recordings/library";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const { searchParams } = req.nextUrl;
    const batchId = searchParams.get("batchId");
    const studentId = searchParams.get("studentId");

    let assessments: AssessmentEntity[] = [];

    if (batchId) {
      assessments = await dbManager.commerce.getAssessmentsByBatchId(batchId);
      if (studentId) assessments = assessments.filter(item => item.studentId === studentId);
    } else if (studentId) {
      assessments = await dbManager.commerce.getAssessmentsByStudentId(studentId);
    } else {
      assessments = (await dbManager.commerce.getUnsentAssessments()).map((r) => r.assessment);
    }

    if (session.role === "TUTOR") {
      const { tutor } = await assignedRecordingCourses(session, batchId ?? undefined);
      const allowed = new Set(tutor ? (await dbManager.schools.listBatchesByTutorId(tutor.id)).map(b => b.id) : []);
      const links = await dbRouter.find<{ batchId: string; courseId: string }>("batch_course_assignments",
        { batchId: { $in: [...allowed] }, status: "ACTIVE" }, undefined, "schools");
      assessments = assessments.filter(item => links.some(link =>
        link.batchId === item.cohortBatchId && link.courseId === item.courseId));
    }
    return NextResponse.json({
      success: true,
      count: assessments.length,
      assessments,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (!["TUTOR", "SUPER_ADMIN"].includes(session.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const body = await req.json();

    const studentId = String(body.studentId || "").trim();
    const cohortBatchId = String(body.cohortBatchId || "").trim();
    const requestedCourseId = String(body.courseId || "").trim();
    const levelNumber = Number(body.levelNumber || 1);
    const levelTitle = String(body.levelTitle || `Level ${levelNumber} Assessment`).trim();
    if (!["ABSENT", "PRESENT"].includes(body.attendance) || !Number.isInteger(body.tutorScore)
      || body.tutorScore < 1 || body.tutorScore > 5 || !Number.isInteger(levelNumber) || levelNumber < 1
      || typeof body.tutorFeedback !== "string" || !body.tutorFeedback.trim()) {
      return NextResponse.json({ error: "Mark attendance and enter a valid level, score and feedback." }, { status: 422 });
    }
    const attendance = body.attendance as "PRESENT" | "ABSENT";
    const projectTitle = String(body.projectTitle || "").trim();
    const projectArtifactUrl = String(body.projectArtifactUrl || "").trim();
    const tutorScore = Number(body.tutorScore);
    const tutorFeedback = body.tutorFeedback.trim();
    const safetyPledgeVerified = body.safetyPledgeVerified === true;

    if (!studentId || !cohortBatchId) {
      return NextResponse.json({ error: "Choose a student and batch." }, { status: 400 });
    }

    const { courseIds } = await assignedRecordingCourses(session, cohortBatchId);
    const enrollments = await dbManager.commerce.getEnrollmentsByStudentId(studentId);
    const eligible = [...new Set(enrollments.filter(enrollment => enrollment.status === "ENROLLED" &&
      enrollment.cohortBatchId === cohortBatchId && enrollment.courseId && (!courseIds || courseIds.includes(enrollment.courseId)))
      .map(enrollment => enrollment.courseId!))];
    const courseId = requestedCourseId || (eligible.length === 1 ? eligible[0] : undefined);
    if (!courseId || !eligible.includes(courseId)) {
      return NextResponse.json({ error: eligible.length > 1 && !courseId ? "Choose the student's course." : "Student is outside the assigned course and batch." },
        { status: eligible.length > 1 && !courseId ? 400 : 403 });
    }
    const assessmentId = `asm_${studentId}_lvl${levelNumber}_${Date.now()}`;

    const assessment: AssessmentEntity = {
      id: assessmentId,
      studentId,
      courseId,
      cohortBatchId,
      levelNumber,
      levelTitle,
      attendance,
      projectTitle,
      projectArtifactUrl,
      tutorScore,
      tutorFeedback,
      safetyPledgeVerified,
      createdAt: new Date(),
    };

    // 1. Persist Assessment to MongoDB Atlas
    await dbManager.commerce.upsertAssessment(assessment);

    // 2. Synchronize Milestone progress with CourseProgress in DB
    try {
      const progress = await dbManager.commerce.getCourseProgressByStudent(studentId, courseId);
      if (progress && attendance === "PRESENT" && tutorScore >= 3) {
        const updatedMilestones = (progress.milestones || []).map((m) => {
          if (m.weekNumber === levelNumber) {
            return {
              ...m,
              completed: true,
              completedAt: new Date(),
              score: tutorScore,
              tutorNote: tutorFeedback,
              artifactUrl: projectArtifactUrl,
            };
          }
          return m;
        });

        const completedCount = updatedMilestones.filter((m) => m.completed).length;
        const total = updatedMilestones.length || 6;
        const pct = Math.round((completedCount / total) * 100);

        await dbManager.commerce.upsertCourseProgress({
          ...progress,
          currentWeek: Math.min(total, levelNumber + 1),
          completionPercentage: pct,
          milestones: updatedMilestones,
          lastActiveAt: new Date(),
          updatedAt: new Date(),
        });
      }
    } catch (progressErr) {
      console.warn("[Tutor API] Progress sync warning (non-fatal):", progressErr);
    }

    return NextResponse.json({
      success: true,
      message: `Weekly assessment for student successfully recorded in MongoDB Atlas!`,
      assessment,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
