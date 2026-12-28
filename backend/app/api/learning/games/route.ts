import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { dbManager } from "@backend/database/client";
import { activeLearningEnrollment, matchesLearningCourse } from "@backend/lib/student-enrollment";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";
import { checkpointSchema, learningCourseId, pilotModuleId } from "@shared/lib/learning-checkpoint";
import { moduleWeekNumber } from "@shared/lib/learning-progression";
import { managedModuleIds, readAttempt, readAttempts, readBlockingWeek, readModuleDefinition, saveAttempt } from "@backend/learning/repository";
import { requestLearningProjection } from "@backend/learning/projection";

const input = z.object({ studentId: z.string().min(1).max(160), courseId: z.string().min(1).max(160), moduleId: z.string().max(100).optional(), revision: z.number().int().nonnegative(), checkpoint: checkpointSchema }).strict();
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function handle(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) return reply({ error: "Sign in required" }, 401);
    const write = req.method === "POST";
    if (write && (session.role !== "PARENT" || (req.headers.has("origin") && !isDashboardOrigin(req)))) return reply({ error: "Access denied" }, 403);
    const body = write ? input.parse(await req.json()) : null;
    const studentId = body?.studentId ?? req.nextUrl.searchParams.get("studentId");
    const courseId = body?.courseId ?? req.nextUrl.searchParams.get("courseId");
    if (!studentId || !courseId || !matchesLearningCourse(courseId, learningCourseId)) return reply({ enabled: false });
    const student = await dbManager.commerce.getStudentById(studentId);
    if (!student || !["PARENT", "TUTOR", "SUPER_ADMIN"].includes(session.role) || (session.role === "PARENT" && student.parentUserId !== session.userId)) return reply({ error: "Student unavailable" }, 404);
    const terms = await dbManager.commerce.getEnrollmentsByStudentId(studentId);
    const enrollment = activeLearningEnrollment(terms, courseId);
    if (!enrollment) return write || (session.role === "PARENT" && process.env.LEARNING_DATABASE_URL)
      ? reply({ error: "Active course enrolment required" }, 403)
      : reply({ enabled: false });
    if (session.role === "TUTOR") {
      const batch = await dbManager.schools.getBatch(enrollment.cohortBatchId);
      const tutor = batch && await dbManager.schools.getTutor(batch.tutorId);
      if (!tutor || tutor.status !== "ACTIVE" || tutor.userId !== session.userId) return reply({ error: "Student unavailable" }, 404);
    }
    if (!process.env.LEARNING_DATABASE_URL) return write ? reply({ error: "Learning database unavailable" }, 503) : reply({ enabled: false });
    const scope = { studentId, enrollmentId: enrollment.id };
    const moduleId = body?.moduleId ?? req.nextUrl.searchParams.get("moduleId") ?? pilotModuleId;
    const enabledModules = managedModuleIds();
    if (!body && req.nextUrl.searchParams.get("summary") === "1") return reply({ enabled: true, enabledModules, attempts: await readAttempts(scope) });
    if (!enabledModules.includes(moduleId)) return body ? reply({ error: "Module is not managed yet" }, 409) : reply({ enabled: false });
    if (!body) {
      const [attempt, definition, blockingWeek] = await Promise.all([readAttempt(scope, moduleId), readModuleDefinition(moduleId), readBlockingWeek(scope, moduleId)]);
      return reply({ enabled: true, attempt, definition, ...(blockingWeek !== null ? { locked: true, blockingWeek } : {}) });
    }
    const result = await saveAttempt(scope, body.revision, body.checkpoint, moduleId);
    if ("locked" in result && result.locked) {
      const targetWeek = moduleWeekNumber(moduleId);
      return reply({
        enabled: true,
        locked: true,
        blockingWeek: result.blockingWeek,
        error: `Complete all modules in Week ${result.blockingWeek} before starting Week ${targetWeek ?? result.blockingWeek + 1}.`,
      }, 409);
    }
    if (!result.conflict && process.env.LEARNING_PROJECTION_ENABLED === "true") {
      void requestLearningProjection().catch(() => undefined);
    }
    return reply({ enabled: true, ...result }, result.conflict ? 409 : 200);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return reply({ error: "Invalid learning request" }, 400);
    return reply({ error: "Learning progress temporarily unavailable" }, 503);
  }
}

export const GET = handle;
export const POST = handle;
