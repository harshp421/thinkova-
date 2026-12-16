import { z } from "zod";
import type { Db, Document } from "mongodb";
import { adminDashboardDb } from "@backend/database/admin-dashboard";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { database, DashboardError } from "./access";

const input = z.object({ enrollmentId: z.string().trim().min(1).max(128) }).strict();
const fields = (names: string) => ({ _id: 0, ...Object.fromEntries(names.split(" ").map(name => [name, 1])) });

// Only join within a database. Match on indexed foreign fields before limiting and projecting.
function join(from: string, as: string, localField: string, foreignField: string,
  columns: string, limit = 1, beforeLimit: Document[] = [], variables: Record<string, string> = {}) {
  return { $lookup: { from, as, localField, foreignField, let: variables,
    pipeline: [...beforeLimit, { $limit: limit }, { $project: fields(columns) }] } };
}

async function commerceView(db: Db, enrollmentId: string) {
  const [row] = await db.collection("enrollments").aggregate([
    { $match: { id: enrollmentId } }, { $limit: 1 },
    { $project: fields("id studentId cohortBatchId courseId status paymentPlan installmentBalanceInPaise installment2Paid") },
    { $set: { enrollment: "$$ROOT" } },
    join("students", "student", "studentId", "id", "id fullName currentGrade"),
    join("course_progress", "progress", "studentId", "studentId", "status completionPercentage currentWeek lastActiveAt", 1,
      [{ $match: { enrollmentId, $expr: { $eq: ["$courseId", "$$course"] } } }], { course: "$courseId" }),
    join("assessments", "assessments", "studentId", "studentId", "levelNumber tutorScore attendance", 50,
      [{ $match: { $expr: { $and: [{ $eq: ["$courseId", "$$course"] }, { $eq: ["$cohortBatchId", "$$batch"] }] } } }], { course: "$courseId", batch: "$cohortBatchId" }),
    join("orders", "orders", "id", "enrollmentId", "id amountInPaise status", 50, [{ $sort: { _id: -1 } }]),
    join("refunds", "refunds", "id", "enrollmentId", "id paymentId amountInPaise status", 50, [{ $sort: { _id: -1 } }]),
    join("payments", "payments", "orders.id", "orderId", "id orderId amountInPaise status paidAt", 100,
      [{ $match: { orderId: { $type: "string", $ne: "" } } }]),
  ]).toArray();
  if (!row) throw new DashboardError(404, "Enrollment not found.");
  const { enrollment, student, progress, assessments, orders, refunds, payments } = row;
  const { studentId, courseId, cohortBatchId } = enrollment;
  if (!validId(studentId) || !validId(courseId) || (cohortBatchId && !validId(cohortBatchId)))
    throw new DashboardError(409, "Incomplete enrollment.");
  return { enrollment, student: student[0] ?? null, progress: progress[0] ?? null,
    assessments: cohortBatchId ? assessments : [], orders, payments, refunds };
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0;
}

async function batchView(db: Db, batchId: string) {
  const [row] = await db.collection("batches").aggregate([
    { $match: { id: batchId } }, { $limit: 1 },
    { $project: fields("id tutorId schoolId batchCode status") },
    join("schools", "school", "schoolId", "id", "id officialName status"),
    join("tutors", "tutor", "tutorId", "id", "id fullName status backgroundVerified"),
  ]).toArray();
  if (!row) return { batch: null, school: null, tutor: null };
  const { school, tutor, ...batch } = row;
  return { batch, school: validId(batch.schoolId) ? school[0] ?? null : null,
    tutor: validId(batch.tutorId) ? tutor[0] ?? null : null };
}

async function loadOverview(enrollmentId: string, commerce: Db, db: Db) {
  const academic = await commerceView(commerce, enrollmentId);
  const { courseId, cohortBatchId: batchId, studentId } = academic.enrollment;
  const dashboard = tutorDashboardDb(db);
  const ownership = batchId ? batchView(db, batchId) : Promise.resolve({ batch: null, school: null, tutor: null });
  const [course, { school, tutor, batch }, recordings, classes, attendance, events] = await Promise.all([
    db.collection("courses").findOne({ id: courseId }, { projection: fields("id title status") }),
    ownership,
    dashboard.collection("tutor_recording_publications").find({ courseId, unpublishedAt: { $exists: false },
      $or: [{ batchId: { $exists: false } }, ...(batchId ? [{ batchId }] : [])] },
      { projection: { title: 1, tutorId: 1, weekNumber: 1, publishedAt: 1 } }).sort({ publishedAt: -1 }).limit(50).toArray(),
    batchId ? dashboard.collection("class_sessions").find({ batchId, courseId },
      { projection: fields("id title startsAt status") }).sort({ startsAt: -1 }).limit(25).toArray() : [],
    batchId ? dashboard.collection("class_attendance").find({ studentId, batchId, courseId },
      { projection: fields("classId status linkOpenedAt") }).limit(100).toArray() : [],
    ownership.then(({ school, tutor, batch }) => adminDashboardDb(db).collection("workflow_events").find({
      targetId: { $in: [school?.id, tutor?.id, courseId, batch?.id, enrollmentId].filter(validId) },
    }, { projection: fields("action targetId occurredAt") }).sort({ _id: -1 }).limit(25).toArray()),
  ]);
  return { ...academic, school, tutor, course, batch, classes: batch ? classes : [],
    attendance: batch ? attendance : [], recordings, events };
}

// Each caller passes the SUPER_ADMIN check first. Share only simultaneous reads
// on the same database pair. No cached data survives a success or a failure.
const active = new WeakMap<Db, WeakMap<Db, Map<string, ReturnType<typeof loadOverview>>>>();
export async function enrollmentOverview(params: URLSearchParams) {
  const { enrollmentId } = input.parse(Object.fromEntries(params));
  return database("commerce").withDatabase(commerce => database("schools").withDatabase(async db => {
    let schools = active.get(commerce);
    if (!schools) active.set(commerce, schools = new WeakMap());
    let reads = schools.get(db);
    if (!reads) schools.set(db, reads = new Map());
    const key = enrollmentId;
    const current = reads.get(key);
    if (current) return current;
    const pending = loadOverview(enrollmentId, commerce, db);
    reads.set(key, pending);
    try { return await pending; }
    finally { reads.delete(key); }
  }));
}
