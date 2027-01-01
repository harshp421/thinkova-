import {activePaidSeat} from "@backend/lib/enrolment-access";
import { database, DashboardError } from "@backend/admin/access";
import { generatedSchoolIds } from "@backend/lib/school-identity";
import { NextResponse } from "next/server";
import { finalPortfolioTask, finalPortfolioTaskId, TASK_DEFINITIONS, type BuildSubmissionRecord } from "@shared/data/learning-tasks";
import type { Db } from "mongodb";

export const ok = (data: object) =>
  NextResponse.json({ success: true, ...data }, { headers: { "Cache-Control": "private, no-store" } });
export function failure(e: unknown) {
  const known = e instanceof DashboardError;
  return NextResponse.json(
    { error: known ? e.message : "Portfolio unavailable." },
    { status: known ? e.status : 503 },
  );
}
export function deny(status = 404, message = "Portfolio unavailable."): never {
  throw new DashboardError(status, message);
}
export type Work = BuildSubmissionRecord & {
  id: string;
  batchId: string;
  courseId: string;
  termId: string;
  version: number;
  draftReview?: { userId: string; scores: number[]; feedback: string };
};
const indexed = new WeakMap<Db, Promise<unknown>>();
export async function collection(db: Db) {
  const work = db.collection<Work>("build_submissions");
  if (!indexed.has(db))
    indexed.set(
      db,
      work
        .createIndexes([
          {
            key: { batchId: 1, studentId: 1, termId: 1, taskId: 1, version: -1 },
            name: "portfolio_versions",
            unique: true,
            partialFilterExpression: { termId: { $type: "string" } },
          },
          { key: { batchId: 1, status: 1, submittedAt: -1 }, name: "portfolio_batch_queue" },
          { key: { studentId: 1, taskId: 1, termId: 1, version: -1 }, name: "portfolio_student_task" },
        ])
        .catch((e) => {
          indexed.delete(db);
          throw e;
        }),
    );
  await indexed.get(db);
  return work;
}
export type Term = {
  studentId: string;
  batchId: string;
  courseId: string;
  termId: string;
  batchCode: string;
  studentName: string;
  courseTitle: string;
  enrolledAt: Date;
};
export function matchesTerm(w: Work, t: Term | undefined) {
  return (
    !!t &&
    t.studentId === w.studentId &&
    t.batchId === w.batchId &&
    t.courseId === w.courseId &&
    t.termId === w.termId
  );
}
// Start from registrations so students without submissions remain visible.
export async function roster(filter: {
  studentId?: string;
  batchId?: string;
  termId?: string;
  tutorUserId?: string;
}) {
  const commerce = database("commerce"),
    schools = database("schools");
  const batchPickerOnly = !filter.studentId && !filter.tutorUserId && !filter.batchId && !filter.termId;
  const studentBatches = filter.studentId
    ? await commerce.withDatabase((db) =>
        db
          .collection("enrollments")
          .distinct("cohortBatchId", { studentId: filter.studentId, status: "ENROLLED" }),
      )
    : undefined;
  const groups = await schools.withDatabase(async (db) => {
    const tutor = filter.tutorUserId
      ? await db.collection("tutors").findOne({ userId: filter.tutorUserId, status: "ACTIVE" })
      : null;
    if (filter.tutorUserId && !tutor) deny(403);
    const hiddenSchoolIds = filter.studentId ? [] : await generatedSchoolIds(db);
    const batches = await db
      .collection("batches")
      .find({
        ...(tutor ? { tutorId: tutor.id } : {}),
        ...(hiddenSchoolIds.length ? { schoolId: { $nin: hiddenSchoolIds } } : {}),
        ...(filter.batchId ? { id: filter.batchId } : studentBatches ? { id: { $in: studentBatches } } : {}),
      })
      .toArray();
    const batchOptions = batches
      .map((b) => ({ id: String(b.id), batchCode: String(b.batchCode) }))
      .sort((a, b) => {
        const codeCmp = a.batchCode.localeCompare(b.batchCode);
        if (codeCmp !== 0) return codeCmp;
        const aSpaced = /\s/.test(a.id) ? 1 : 0;
        const bSpaced = /\s/.test(b.id) ? 1 : 0;
        if (aSpaced !== bSpaced) return aSpaced - bSpaced;
        return a.id.localeCompare(b.id);
      });
    if (batchPickerOnly) return { batches: batchOptions, pairs: new Map<string, string | undefined>() };
    const ids = batches.map((b) => b.id);
    const links = await db
      .collection("batch_course_assignments")
      .find({ batchId: { $in: ids }, status: "ACTIVE" })
      .toArray();
    const courses = await db
      .collection("courses")
      .find({ id: { $in: links.map((l) => l.courseId) }, status: "ACTIVE" })
      .toArray();
    const titles = new Map(courses.map((c) => [c.id, c.title || c.id]));
    const pairs = new Map(
      links.map((l) => [JSON.stringify([l.batchId, l.courseId]), titles.get(l.courseId)]),
    );
    return { batches: batchOptions, pairs };
  });
  if (filter.batchId && !groups.batches.length) deny();
  if (batchPickerOnly)
    return { batches: groups.batches, terms: [] as Term[] };
  const enrollments = await commerce.withDatabase((db) =>
    db
      .collection("enrollments")
      .find(
        {
          status: "ENROLLED", ...activePaidSeat(),
          ...(filter.studentId ? { studentId: filter.studentId } : {}),
          ...(filter.termId ? { id: filter.termId } : {}),
          cohortBatchId: { $in: groups.batches.map((b) => b.id) },
        },
        { projection: { studentId: 1, courseId: 1, id: 1, cohortBatchId: 1, enrolledAt: 1 } },
      )
      .sort({ enrolledAt: -1 })
      .toArray(),
  );
  const valid = enrollments.filter(
    (e) => groups.pairs.has(JSON.stringify([e.cohortBatchId, e.courseId])) && e.id,
  );
  const students = await commerce.withDatabase((db) =>
    db
      .collection("students")
      .find({ id: { $in: valid.map((e) => e.studentId) } }, { projection: { id: 1, fullName: 1 } })
      .toArray(),
  );
  const names = new Map(students.map((s) => [s.id, s.fullName]));
  const codes = new Map(groups.batches.map((b) => [b.id, b.batchCode]));
  const terms: Term[] = valid.flatMap((e) => {
    const courseTitle = groups.pairs.get(JSON.stringify([e.cohortBatchId, e.courseId]));
    if (!courseTitle || !names.has(e.studentId)) return [];
    return [
      {
        studentId: e.studentId,
        studentName: names.get(e.studentId),
        courseId: e.courseId,
        courseTitle,
        termId: e.id,
        batchId: e.cohortBatchId,
        batchCode: codes.get(e.cohortBatchId)!,
        enrolledAt: e.enrolledAt,
      },
    ];
  });
  if (filter.termId && !terms.length) deny();
  return { terms, batches: groups.batches };
}
export const definition = (id: string) =>
  id === finalPortfolioTaskId ? finalPortfolioTask : Object.hasOwn(TASK_DEFINITIONS, id) ? TASK_DEFINITIONS[id] : undefined;
export async function submissions(terms: Term[], userId?: string) {
  const map = new Map(terms.map((t) => [t.termId, t]));
  if (!terms.length) return [];
  return database("commerce").withDatabase(async (db) => {
    const work = await collection(db);
    const rows = await work
      .find(
        {
          batchId: { $in: [...new Set(terms.map((t) => t.batchId))] },
          termId: { $in: [...map.keys()] },
          status: { $in: ["submitted", "reviewed"] },
        },
        { projection: { _id: 0, "files.data": 0 } },
      )
      .sort({ submittedAt: -1, version: -1 })
      .toArray();
    return rows.flatMap(({ draftReview, ...w }) => {
      const term = map.get(w.termId);
      if (!matchesTerm(w, term)) return [];
      return [
        {
          ...w,
          ...term,
          goal: definition(w.taskId)?.brief,
          draftReview: draftReview?.userId === userId ? draftReview : undefined,
        },
      ];
    });
  });
}
