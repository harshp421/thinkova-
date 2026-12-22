import { database, DashboardError } from "@backend/admin/access";
import { dbManager } from "@backend/database/client";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { improvementFeedback, positiveFeedback, type FeedbackOpportunity, type FeedbackResponse } from "@shared/lib/class-feedback";
import type { Db, Filter } from "mongodb";
import { NextResponse } from "next/server";
import { z } from "zod";

const identifier = z.string().min(1).max(180);
const tags = <T extends readonly [string, ...string[]]>(values: T) =>
  z.array(z.enum(values)).max(values.length).transform(items => [...new Set(items)]);
export const feedbackInput = z.object({
  studentId: identifier, classId: identifier, rating: z.number().int().min(1).max(5),
  positive: tags(positiveFeedback), improvements: tags(improvementFeedback),
  comment: z.string().trim().max(1500), recommend: z.boolean(), shareName: z.boolean().default(false),
}).strict();
type StoredFeedback = FeedbackResponse & { _id: string; reviewedBy?: string };
type CompletedClass = {
  id: string; title: string; batchId: string; courseId: string; tutorId: string; weekNumber: number;
  startsAt: Date; endsAt: Date; status: string; hostName?: string;
};
const records = (db: Db) => tutorDashboardDb(db).collection<StoredFeedback>("class_feedback");
const sessions = (db: Db) => tutorDashboardDb(db).collection<CompletedClass>("class_sessions");
const attendanceFilter = (studentId: string) => ({
  studentId, $or: [{ status: "PRESENT" }, { status: { $ne: "ABSENT" }, linkOpenedAt: { $type: "date" } }],
});
const key = (classId: string, studentId: string) => JSON.stringify([classId, studentId]);
async function ownStudent(userId: string, studentId: string) {
  const student = await dbManager.commerce.getStudentById(identifier.parse(studentId));
  if (!student || student.parentUserId !== userId) throw new DashboardError(404, "Student unavailable.");
  return student;
}
export async function feedbackOpportunities(userId: string, studentId: string) {
  await ownStudent(userId, studentId);
  return database("schools").withDatabase(async db => {
    const choices = await tutorDashboardDb(db).collection("class_attendance").aggregate<FeedbackOpportunity>([
      { $match: attendanceFilter(studentId) },
      { $lookup: { from: "class_sessions", localField: "classId", foreignField: "id", as: "session" } },
      { $unwind: "$session" },
      { $match: { "session.status": "COMPLETED", $expr: { $and: [
        { $eq: ["$batchId", "$session.batchId"] }, { $eq: ["$courseId", "$session.courseId"] },
      ] } } },
      { $lookup: { from: "class_feedback", let: { classId: "$classId" }, pipeline: [
        { $match: { studentId, $expr: { $eq: ["$classId", "$$classId"] } } }, { $project: { _id: 1 } },
      ], as: "feedback" } },
      { $set: { submitted: { $gt: [{ $size: "$feedback" }, 0] } } },
      { $sort: { submitted: 1, "session.endsAt": -1, "session.id": 1 } }, { $limit: 50 },
      { $project: { _id: 0, id: "$session.id", title: "$session.title", startsAt: "$session.startsAt",
        submitted: 1 } },
    ]).toArray();
    return choices;
  });
}
export async function submitClassFeedback(userId: string, input: z.infer<typeof feedbackInput>) {
  const { studentId, classId, ...answer } = input;
  const student = await ownStudent(userId, studentId);
  return database("schools").withDatabase(async db => {
    const id = key(classId, studentId);
    const existing = await records(db).findOne({ _id: id }, { projection: { _id: 1 } });
    if (existing) return { submitted: true };
    const [row, attendance] = await Promise.all([
      sessions(db).findOne({ id: classId, status: "COMPLETED" }),
      tutorDashboardDb(db).collection("class_attendance").findOne({ classId, ...attendanceFilter(studentId) }),
    ]);
    if (!row || !attendance || attendance.batchId !== row.batchId || attendance.courseId !== row.courseId)
      throw new DashboardError(404, "Feedback is available after an attended class.");
    const [course, tutor, batch] = await Promise.all([
      db.collection("courses").findOne({ id: row.courseId }, { projection: { title: 1 } }),
      db.collection("tutors").findOne({ id: row.tutorId }, { projection: { fullName: 1 } }),
      db.collection("batches").findOne({ id: row.batchId }, { projection: { batchCode: 1 } }),
    ]);
    const response: StoredFeedback = {
      _id: id, id, classId, studentId, ...answer, learner: student.fullName, grade: student.currentGrade,
      courseId: row.courseId, course: course?.title || row.courseId,
      tutorId: row.tutorId, tutor: tutor?.fullName || row.hostName || "Tutor",
      batch: batch?.batchCode || row.batchId, title: row.title, weekNumber: row.weekNumber,
      startsAt: new Date(row.startsAt).toISOString(), endsAt: new Date(row.endsAt).toISOString(), createdAt: new Date().toISOString(),
    };
    try {
      await records(db).updateOne({ _id: id }, { $setOnInsert: response }, { upsert: true });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
    }
    return { submitted: true };
  });
}
const attention = { reviewedAt: { $exists: false }, rating: { $lte: 3 } };
const reviewed = { reviewedAt: { $exists: true } };
const filters = z.object({
  q: z.string().max(150).default(""), course: z.string().max(180).default(""), tutor: z.string().max(180).default(""),
  rating: z.enum(["", "1", "2", "3", "4", "5"]).default(""),
  status: z.enum(["all", "attention", "reviewed"]).default("all"), page: z.coerce.number().int().min(1).max(100000).default(1),
});
function feedbackFilter(query: z.infer<typeof filters>): Filter<StoredFeedback> {
  const escaped = query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { ...(escaped ? { $or: ["learner", "title", "course", "comment"].map(field => ({ [field]: { $regex: escaped, $options: "i" } })) } : {}),
    ...(query.course && { courseId: query.course }), ...(query.tutor && { tutorId: query.tutor }),
    ...(query.rating && { rating: Number(query.rating) }), ...(query.status === "attention" && { $and: [attention] }),
    ...(query.status === "reviewed" && reviewed) };
}
export async function adminFeedback(params: URLSearchParams) {
  const query = filters.parse(Object.fromEntries(params));
  return database("schools").withDatabase(async db => {
    const collection = records(db);
    const filter = feedbackFilter(query);
    const month = new Date(Date.now() + 19800000);
    const start = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1) - 19800000).toISOString();
    const [rows, total, all, needsAttention, reviewedCount, metrics, courses, tutors] = await Promise.all([
      collection.find(filter, { projection: { _id: 0, reviewedBy: 0 } }).sort({ createdAt: -1, _id: -1 }).skip((query.page - 1) * 7).limit(7).toArray(),
      collection.countDocuments(filter), collection.countDocuments(), collection.countDocuments(attention), collection.countDocuments(reviewed),
      collection.aggregate<{ average: number; count: number; recommended: number }>([
        { $match: { createdAt: { $gte: start } } },
        { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 }, recommended: { $sum: { $cond: ["$recommend", 1, 0] } } } },
      ]).next(),
      collection.aggregate<{ _id: string; name: string }>([{ $group: { _id: "$courseId", name: { $last: "$course" } } }, { $sort: { name: 1 } }]).toArray(),
      collection.aggregate<{ _id: string; name: string }>([{ $group: { _id: "$tutorId", name: { $last: "$tutor" } } }, { $sort: { name: 1 } }]).toArray(),
    ]);
    return { rows, total, all, needsAttention, reviewedCount, metrics, courses, tutors };
  });
}
export async function feedbackCsv(params: URLSearchParams) {
  const query = filters.parse(Object.fromEntries(params));
  const quote = (value: unknown) => {
    const str = String(value ?? "");
    return '"' + (/^[\s]*[=+@\-]/.test(str) ? "'" + str : str).replace(/"/g, '""') + '"';
  };
  return database("schools").withDatabase(async db => {
    const cursor = records(db).find(feedbackFilter(query)).sort({ createdAt: -1, _id: -1 });
    const lines = ["Learner,Grade,Course,Class,Tutor,Rating,Comment,Recommend,Share name,Sent,Reviewed"];
    for await (const row of cursor) lines.push([row.learner, row.grade, row.course, row.title, row.tutor,
      row.rating, row.comment, row.recommend, row.shareName, row.createdAt, row.reviewedAt].map(quote).join(","));
    return new NextResponse(lines.join("\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="class-feedback.csv"', "Cache-Control": "private, no-store" } });
  });
}
export const feedbackAction = z.discriminatedUnion("action", [
  z.object({ id: z.string().min(1).max(400), action: z.literal("review") }).strict(),
  z.object({ id: z.string().min(1).max(400), action: z.literal("message"), text: z.string().trim().min(1).max(1500) }).strict(),
]);
export async function updateFeedback(userId: string, action: z.infer<typeof feedbackAction>) {
  return database("schools").withDatabase(async db => {
    const now = new Date().toISOString();
    const collection = records(db);
    if (action.action === "review") {
      const result = await collection.updateOne({ _id: action.id, reviewedAt: { $exists: false } }, { $set: { reviewedAt: now, reviewedBy: userId } });
      if (!result.matchedCount && !await collection.findOne({ _id: action.id })) throw new DashboardError(404, "Feedback unavailable.");
    } else {
      const result = await collection.updateOne({ _id: action.id }, { $push: { messages: { text: action.text, at: now } } });
      if (!result.matchedCount) throw new DashboardError(404, "Feedback unavailable.");
    }
    return { success: true };
  });
}
export async function tutorFeedback(userId: string) {
  return database("schools").withDatabase(async db => {
    const tutor = await db.collection("tutors").findOne({ userId, status: "ACTIVE" });
    if (!tutor) throw new DashboardError(403, "An active tutor profile is required.");
    const rows = await records(db).find({ tutorId: tutor.id }).sort({ createdAt: -1 }).limit(100).toArray();
    return rows.map(row => ({
      title: row.title, course: row.course, rating: row.rating, positive: row.positive, improvements: row.improvements,
      comment: row.comment, recommend: row.recommend, learner: row.shareName ? row.learner : "Anonymous learner",
      createdAt: row.createdAt, messages: row.messages || [],
    }));
  });
}
