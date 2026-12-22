import { createHash } from "node:crypto";
import { database, DashboardError } from "@backend/admin/access";
import type { CourseProgressEntity, EnrollmentEntity, StudentEntity } from "@backend/database/types";
import type { ObjectId } from "mongodb";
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
    const levelNumber = Number(body.levelNumber ?? 1);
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
    const driver = database("commerce");
    const assessment = await driver.transaction(() => driver.withDatabase(async (db, transaction) => {
      if (!transaction) throw new DashboardError(503, "Assessment transactions are unavailable.");
      const enrollments = db.collection<EnrollmentEntity>("enrollments");
      const eligible = await enrollments.find({
        studentId, cohortBatchId, status: "ENROLLED",
        courseId: courseIds ? { $in: courseIds } : { $type: "string" },
      }, { session: transaction }).toArray();
      const courseId = requestedCourseId || (new Set(eligible.map((row) => row.courseId)).size === 1 ? eligible[0]?.courseId : undefined);
      if (!courseId && eligible.length > 1) throw new DashboardError(400, "Choose the student's course.");
      const matches = eligible.filter((row) => row.courseId === courseId);
      if (!courseId || !matches.length) throw new DashboardError(403, "Student is outside the assigned course and batch.");
      if (matches.length !== 1) throw new DashboardError(409, "More than one active enrolment matches this assessment.");
      const enrollment = matches[0]!;
      // Serialize assessments for this enrolment and conflict with concurrent moves or revocations.
      await enrollments.updateOne({ _id: enrollment._id }, { $inc: { assessmentRevision: 1 } }, { session: transaction });
      const course = await dbManager.schools.getCourseById(courseId);
      if (!course) throw new DashboardError(409, "The enrolled course is unavailable.");
      const scope = { studentId, courseId, enrollmentId: enrollment.id };
      const onlyEnrollment = await enrollments.countDocuments({ studentId, courseId }, { session: transaction }) === 1;
      const progressRows = db.collection<Omit<CourseProgressEntity, "enrollmentId"> & {
        enrollmentId?: string | null; _id: string | ObjectId;
      }>("course_progress");
      let progress = await progressRows.findOne(scope, { session: transaction });
      if (!progress && onlyEnrollment) {
        const legacy = await progressRows.find({ studentId, courseId, enrollmentId: null }, { session: transaction }).limit(2).toArray();
        if (legacy.length === 1) progress = legacy[0]!;
      }
      const plan = course.weeklyPlan || [];
      const total = plan.length || progress?.totalWeeks || 6;
      if (plan.length ? !plan.some((week) => week.week === levelNumber) : levelNumber > total) {
        throw new DashboardError(422, "The level is outside this course's curriculum.");
      }
      const now = new Date();
      const rows = db.collection<Omit<AssessmentEntity, "enrollmentId"> & { _id: string | ObjectId; enrollmentId?: string | null }>("assessments");
      let previous = await rows.findOne({ ...scope, levelNumber }, { session: transaction });
      if (!previous && onlyEnrollment) {
        previous = await rows.findOne({ studentId, courseId, cohortBatchId, enrollmentId: null, levelNumber,
          ...(enrollment.enrolledAt ? { createdAt: { $gte: enrollment.enrolledAt } } : {}),
        }, { sort: { createdAt: -1, _id: -1 }, session: transaction });
      }
      const id = previous?.id || "asm_" + createHash("sha256").update(JSON.stringify([enrollment.id, levelNumber])).digest("hex");
      const record: AssessmentEntity = {
        ...scope, id, cohortBatchId, levelNumber, levelTitle, attendance, projectTitle, projectArtifactUrl,
        tutorScore, tutorFeedback, safetyPledgeVerified, createdAt: previous?.createdAt || now,
      };
      await rows.updateOne({ _id: previous?._id ?? id }, { $set: record }, { upsert: true, session: transaction });
      if (attendance === "PRESENT" && tutorScore >= 3) {
        const learner = await db.collection<StudentEntity>("students").findOne({ id: studentId }, { session: transaction });
        if (!learner?.parentUserId) throw new DashboardError(409, "The enrolment has no linked learner account.");
        const curriculum = plan.length ? plan : Array.from({ length: total }, (_, index) => ({
          week: index + 1, title: `Level ${index + 1}`, subtitle: "",
        }));
        const existing = new Map(progress?.milestones?.map((milestone) => [milestone.weekNumber, milestone]));
        const milestones = curriculum.map((week) => {
          const milestone = existing.get(week.week) || { id: `m_${week.week}`, weekNumber: week.week, title: week.title, summary: week.subtitle, completed: false };
          return week.week === levelNumber ? {
            ...milestone, completed: true, completedAt: milestone.completedAt || now, score: tutorScore,
            tutorNote: tutorFeedback, artifactUrl: projectArtifactUrl,
          } : milestone;
        });
        const id = `prog_${enrollment.id}`;
        await progressRows.updateOne({ _id: progress?._id ?? id }, {
          $set: {
            ...scope, parentUserId: learner.parentUserId, milestones, totalWeeks: total,
            currentWeek: Math.max(progress?.currentWeek || 1, Math.min(total, levelNumber + 1)),
            completionPercentage: Math.round(100 * milestones.filter((week) => week.completed).length / total),
            lastActiveAt: now, updatedAt: now,
          },
          $setOnInsert: {
            id, courseTitle: course.title, trackId: course.trackId || "general", status: "ACTIVE",
            frequencyPerWeek: 1, frequencyLabel: "1 live class per week", completedMinutes: 0,
            totalEstimatedMinutes: total * 90, lengthLeftMinutes: total * 90, streakDays: 0, createdAt: now,
          },
        }, { upsert: true, session: transaction });
      }
      return record;
    }));

    return NextResponse.json({
      success: true,
      message: `Weekly assessment for student successfully recorded in MongoDB Atlas!`,
      assessment,
    });
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return NextResponse.json({ error: "Invalid assessment request." }, { status: 400 });
    if (err instanceof DashboardError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[Tutor API] Could not save assessment and progress.", err instanceof Error ? err.name : "Unknown error");
    return NextResponse.json({ error: "Assessment could not be saved. Please retry." }, { status: 503 });
  }
}
