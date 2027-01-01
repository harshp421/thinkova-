import {activePaidSeat} from "@backend/lib/enrolment-access";
import { generatedSchoolIds } from "@backend/lib/school-identity";
import { createHash, randomUUID } from "node:crypto";
import { getSessionFromRequest, type AuthSessionPayload } from "@backend/lib/auth-session";
import { database } from "@backend/admin/access";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { thread, type TutorQuestion } from "@shared/lib/doubts";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const reply = (data: object) =>
  NextResponse.json({ success: true, ...data }, { headers: { "Cache-Control": "no-store" } });
const text = z.string().trim().min(1).max(2000);
const key = text.max(128);

async function scopes(user: AuthSessionPayload, studentId?: string, courseId?: string) {
  const staff = !studentId;
  if (staff && user.role !== "SUPER_ADMIN" && user.role !== "TUTOR") return [];
  const enrollments = await database("commerce").withDatabase(async (db) => {
    if (!studentId) return [];
    if (!(await db.collection("students").findOne({ id: studentId, parentUserId: user.userId }))) return [];
    return db
      .collection("enrollments")
      .find(
        { studentId, ...activePaidSeat(), status: "ENROLLED", ...(courseId ? { courseId } : {}) },
        { projection: { cohortBatchId: 1, courseId: 1 } },
      )
      .toArray();
  });
  if (studentId && !enrollments.length) return [];
  return database("schools").withDatabase(async (db) => {
    const tutor = user.role === "TUTOR";
    const [teachers, hiddenSchoolIds] = await Promise.all([
      db
        .collection("tutors")
        .find(
          { status: "ACTIVE", ...(tutor ? { userId: user.userId } : { userId: { $type: "string" } }) },
          { projection: { id: 1, fullName: 1 } },
        )
        .toArray(),
      generatedSchoolIds(db),
    ]);
    const batches = await db
      .collection("batches")
      .find({
        schoolId: { $nin: hiddenSchoolIds },
        tutorId: { $in: teachers.map((t) => t.id) },
        ...(studentId ? { id: { $in: enrollments.map((e) => e.cohortBatchId) } } : {}),
      })
      .toArray();
    const links = await db
      .collection("batch_course_assignments")
      .find({
        batchId: { $in: batches.map((b) => b.id) },
        status: "ACTIVE",
        ...(courseId ? { courseId } : {}),
      })
      .toArray();
    const active = await db
      .collection("courses")
      .distinct("id", { id: { $in: links.map((l) => l.courseId) }, status: "ACTIVE" });
    return links.flatMap((link) => {
      if (
        !active.includes(link.courseId) ||
        (studentId &&
          !enrollments.some((e) => e.cohortBatchId === link.batchId && e.courseId === link.courseId))
      )
        return [];
      const batch = batches.find((b) => b.id === link.batchId);
      return [
        {
          batchId: String(link.batchId),
          courseId: String(link.courseId),
          batchCode: String(batch?.batchCode || batch?.code || link.batchId),
          name: teachers.find((t) => t.id === batch?.tutorId)?.fullName as string | undefined,
        },
      ];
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
    if (studentId && query.get("summary") === "true") {
      const latest = await database("commerce").withDatabase((db) =>
        db
          .collection<TutorQuestion>("tutor_questions")
          .findOne(
            { studentId, $or: allowed.map(({ batchId, courseId }) => ({ batchId, courseId })) },
            {
              projection: { _id: 0, id: 1, status: 1, subject: 1, questionText: 1, "tutorReply.message": 1 },
              sort: { updatedAt: -1, createdAt: -1 },
            },
          ),
      );
      return reply({ latest });
    }
    const offset = z.coerce
      .number()
      .int()
      .min(0)
      .safeParse(query.get("offset") || 0);
    if (!offset.success) return fail("Invalid offset", 400);
    const filter = {
      ...(studentId ? { studentId } : {}),
      $or: allowed.map(({ batchId, courseId }) => ({ batchId, courseId })),
    };
    // Scope changes must invalidate a poll even when the newest thread is unchanged.
    let version: string | undefined;
    if (!offset.data && query.has("version")) {
      const latest = await database("commerce").withDatabase(db =>
        db.collection<TutorQuestion>("tutor_questions").findOne(filter, {
          sort: { updatedAt: -1, _id: -1 }, projection: { id: 1, updatedAt: 1, revision: 1 },
        }));
      version = createHash("sha256").update(JSON.stringify([user.userId, studentId, allowed, latest])).digest("hex");
      if (version === query.get("version")) return reply({ unchanged: true });
    }
    const questions = await database("commerce").withDatabase((db) =>
      db
        .collection<TutorQuestion>("tutor_questions")
        .find(
          filter,
          { projection: { _id: 0 } },
        )
        .sort({ createdAt: -1, _id: -1 })
        .skip(offset.data)
        .limit(101)
        .toArray(),
    );
    return reply({
      version, hasMore: questions.length > 100,
      questions: questions
        .slice(0, 100)
        .map((q) => ({ ...q, batchCode: allowed.find((a) => a.batchId === q.batchId)?.batchCode })),
      tutor: allowed.length === 1 ? { name: allowed[0]?.name } : null,
    });
  } catch {
    return fail("Questions are unavailable.", 503);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionFromRequest(req);
    if (!user) return fail("Authentication required", 401);
    const body = await req.json().catch(() => null);
    if (body?.action !== undefined) {
      const { action, questionId, studentId, message, resolve, revision } = z
        .object({
          action: z.enum(["reply", "followup", "resolve", "reopen"]),
          questionId: key,
          studentId: key.optional(),
          message: text.optional(),
          resolve: z.boolean().optional(),
          revision: z.number().int().nonnegative().default(0),
        })
        .parse(body);
      const staff = ["SUPER_ADMIN", "TUTOR"].includes(user.role);
      if (staff ? action === "followup" : !studentId || !["resolve", "followup"].includes(action))
        return fail("Forbidden", 403);
      const writing = action === "reply" || action === "followup";
      if (writing && !message) return fail("Enter a message.", 400);
      const allowed = await scopes(user, staff ? undefined : studentId);
      if (!allowed.length) return fail("No assigned classes.", 403);
      return await database("commerce").withDatabase(async (db) => {
        const collection = db.collection<TutorQuestion>("tutor_questions");
        const q = await collection.findOne({
          id: questionId,
          ...(!staff ? { studentId } : {}),
          $or: allowed.map(({ batchId, courseId }) => ({ batchId, courseId })),
        });
        if (!q) return fail("Question unavailable.", 404);
        if (
          !(await db
            .collection("enrollments")
            .findOne({
              studentId: q.studentId,
              courseId: q.courseId,
              cohortBatchId: q.batchId,
              status: "ENROLLED",
            }))
        )
          return fail("Enrollment inactive.", 403);
        const valid =
          action === "reply"
            ? q.status === "submitted"
            : action === "reopen"
              ? q.status === "answered"
              : action === "resolve"
                ? q.status === "waiting" || (staff && q.status === "submitted" && Boolean(q.tutorReply))
                : q.status === "waiting" || q.status === "answered";
        const conflict = () => fail("This conversation changed. Review the latest messages.", 409);
        if (!valid || revision !== (q.revision ?? 0)) return conflict();
        const at = new Date().toISOString();
        const name = staff ? user.fullName || user.username : q.studentName;
        const messages = thread(q);
        if (writing && message) {
          if (messages.length >= 500) return fail("Start a new question to continue.", 409);
          messages.push({ role: staff ? "tutor" : "student", name, at, message });
        }
        const closed = action === "resolve" || (action === "reply" && resolve !== false);
        const changes: Partial<TutorQuestion> = {
          updatedAt: at,
          messages,
          status: closed ? "answered" : action === "reply" ? "waiting" : "submitted",
          resolvedBy: closed ? name : null,
          resolvedAt: closed ? at : null,
        };
        if (action === "reply" && message)
          changes.tutorReply = { tutorName: name, tutorRole: user.role, repliedAt: at, message };
        const question = await collection.findOneAndUpdate(
          { _id: q._id, status: q.status, revision: q.revision ?? { $exists: false } },
          { $set: changes, $inc: { revision: 1 } },
          { returnDocument: "after", projection: { _id: 0 } },
        );
        return question ? reply({ question }) : conflict();
      });
    }
    const input = z
      .object({
        studentId: key,
        courseId: key.optional(),
        lessonTitle: text.optional(),
        subject: key.optional(),
        questionText: text,
        attachmentName: text.optional(),
      })
      .parse(body);
    const allowed = await scopes(user, input.studentId, input.courseId);
    const scope = allowed[0];
    if (!scope) return fail("No assigned tutor for this enrollment.", 403);
    if (allowed.length !== 1) return fail("Choose a single assigned course.", 409);
    return await database("commerce").withDatabase(async (db) => {
      const student = await db
        .collection("students")
        .findOne({ id: input.studentId, parentUserId: user.userId });
      if (!student) return fail("Student unavailable.", 404);
      const question: TutorQuestion = {
        ...input,
        id: randomUUID(),
        studentName: student.fullName,
        revision: 0,
        batchCode: scope.batchCode,
        batchId: scope.batchId,
        courseId: scope.courseId,
        lessonTitle: input.lessonTitle || "",
        status: "submitted",
        createdAt: new Date().toISOString(),
      };
      question.updatedAt = question.createdAt;
      await db.collection<TutorQuestion>("tutor_questions").insertOne({ ...question });
      return reply({ question });
    });
  } catch (error) {
    return error instanceof z.ZodError
      ? fail("Check the question details.", 400)
      : fail("Could not save the question.", 503);
  }
}
