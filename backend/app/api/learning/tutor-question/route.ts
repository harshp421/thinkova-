import { generatedSchoolIds } from "@backend/lib/school-identity";
import { randomUUID } from "node:crypto";
import { getSessionFromRequest, type AuthSessionPayload } from "@backend/lib/auth-session";
import { database } from "@backend/admin/access";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

interface TutorQuestion {
  id: string;
  batchId: string;
  courseId: string;
  studentId: string;
  studentName: string;
  lessonTitle: string;
  questionText: string;
  attachmentName?: string;
  status: "submitted" | "answered";
  createdAt: string;
  tutorReply?: {
    tutorName: string;
    tutorRole: string;
    repliedAt: string;
    message: string;
  };
}

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const reply = (data: object) => NextResponse.json({ success: true, ...data }, { headers: { "Cache-Control": "no-store" } });
const text = z.string().trim().min(1).max(2000);
const key = text.max(128);

async function scopes(user: AuthSessionPayload, studentId?: string, courseId?: string) {
  const staff = !studentId;
  if (staff && user.role !== "SUPER_ADMIN" && user.role !== "TUTOR") return [];
  const enrollments = await database("commerce").withDatabase(async db => {
    if (!studentId) return [];
    if (!await db.collection("students").findOne({ id: studentId, parentUserId: user.userId })) return [];
    return db.collection("enrollments").find({ studentId, status: "ENROLLED", ...(courseId ? { courseId } : {}) },
      { projection: { cohortBatchId: 1, courseId: 1 } }).toArray();
  });
  if (studentId && !enrollments.length) return [];
  return database("schools").withDatabase(async db => {
    const tutor = user.role === "TUTOR";
    const teachers = await db.collection("tutors").find({ status: "ACTIVE", ...(tutor ? { userId: user.userId } : { userId: { $type: "string" } }) },
      { projection: { id: 1, fullName: 1 } }).toArray();
    const batches = await db.collection("batches").find({ schoolId: { $nin: await generatedSchoolIds(db) }, tutorId: { $in: teachers.map(t => t.id) },
      ...(studentId ? { id: { $in: enrollments.map(e => e.cohortBatchId) } } : {}) }).toArray();
    const links = await db.collection("batch_course_assignments").find({
      batchId: { $in: batches.map(b => b.id) }, status: "ACTIVE", ...(courseId ? { courseId } : {}),
    }).toArray();
    const active = await db.collection("courses").distinct("id", { id: { $in: links.map(l => l.courseId) }, status: "ACTIVE" });
    return links.flatMap(link => {
      if (!active.includes(link.courseId) || (studentId && !enrollments.some(e =>
        e.cohortBatchId === link.batchId && e.courseId === link.courseId))) return [];
      const batch = batches.find(b => b.id === link.batchId);
      return [{ batchId: String(link.batchId), courseId: String(link.courseId),
        name: teachers.find(t => t.id === batch?.tutorId)?.fullName as string | undefined }];
    });
  });
}

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionFromRequest(req);
    if (!user) return fail("Authentication required", 401);
    const query = req.nextUrl.searchParams;
    const all = query.get("all") === "true";
    const studentId = all ? undefined : query.get("studentId") || undefined;
    if (all && !["SUPER_ADMIN", "TUTOR"].includes(user.role)) return fail("Forbidden", 403);
    if (!all && !studentId) return fail("Student required", 400);
    const allowed = await scopes(user, studentId, query.get("courseId") || undefined);
    if (!allowed.length) return reply({ tutor: null, questions: [] });
    const questions = await database("commerce").withDatabase(db => db.collection<TutorQuestion>("tutor_questions")
      .find({ ...(studentId ? { studentId } : {}), $or: allowed.map(({ batchId, courseId }) => ({ batchId, courseId })) },
        { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(100).toArray());
    return reply({ questions, tutor: allowed.length === 1 ? { name: allowed[0]?.name } : null });
  } catch { return fail("Questions are unavailable.", 503); }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionFromRequest(req);
    if (!user) return fail("Authentication required", 401);
    const body = await req.json().catch(() => null);
    if (body?.action === "reply") {
      if (!["SUPER_ADMIN", "TUTOR"].includes(user.role)) return fail("Forbidden", 403);
      const { questionId, message } = z.object({ questionId: key, message: text }).parse(body);
      const allowed = await scopes(user);
      if (!allowed.length) return fail("No assigned classes.", 403);
      const tutorReply = { tutorName: user.fullName || user.username, tutorRole: user.role,
        repliedAt: new Date().toISOString(), message };
      const question = await database("commerce").withDatabase(db => db.collection<TutorQuestion>("tutor_questions")
        .findOneAndUpdate({ id: questionId, status: "submitted",
          $or: allowed.map(({ batchId, courseId }) => ({ batchId, courseId })) },
          { $set: { tutorReply, status: "answered" } }, { returnDocument: "after", projection: { _id: 0 } }));
      return question ? reply({ question }) : fail("Question unavailable or already answered.", 409);
    }
    const input = z.object({ studentId: key, courseId: key.optional(), lessonTitle: text.optional(),
      questionText: text, attachmentName: text.optional() }).parse(body);
    const allowed = await scopes(user, input.studentId, input.courseId);
    const scope = allowed[0];
    if (!scope) return fail("No assigned tutor for this enrollment.", 403);
    if (allowed.length !== 1) return fail("Choose a single assigned course.", 409);
    return await database("commerce").withDatabase(async db => {
      const student = await db.collection("students").findOne({ id: input.studentId, parentUserId: user.userId });
      if (!student) return fail("Student unavailable.", 404);
      const question: TutorQuestion = { ...input, id: randomUUID(), studentName: student.fullName,
        batchId: scope.batchId, courseId: scope.courseId, lessonTitle: input.lessonTitle || "",
        status: "submitted", createdAt: new Date().toISOString() };
      await db.collection<TutorQuestion>("tutor_questions").insertOne({ ...question });
      return reply({ question });
    });
  } catch (error) {
    return error instanceof z.ZodError ? fail("Check the question details.", 400) : fail("Could not save the question.", 503);
  }
}
