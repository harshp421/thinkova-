import { randomUUID } from "node:crypto";
import type { ClientSession, Db } from "mongodb";
import { z } from "zod";
import { assets, builderReviewItems, content, problem, dueLevel, gradeLabel, type Draft } from "@shared/lib/course-builder";
import { formatEnrollmentAmount as money } from "@shared/lib/enrollment-pricing";
import { PreSchemaValidator } from "@backend/database/schema/validator";
import { adminDashboardDb } from "@backend/database/admin-dashboard";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { DashboardError, database } from "./access";

type Row = Draft & { _id: string; tutorId: string; requestId?: string };
export const drafts = (db: Db) => tutorDashboardDb(db).collection<Row>("course_drafts");
export const published = (db: Db) => tutorDashboardDb(db).collection<Row>("course_releases");
export async function owner(db: Db, userId: string, session?: ClientSession) {
  const t = await db.collection("tutors").findOne({ userId, status: "ACTIVE" }, { session });
  if (!t?.id) throw new DashboardError(403, "An active tutor profile is required.");
  return String(t.id);
}
const input = z.object({
  id: z.string().uuid().optional(),
  revision: z.number().int().nonnegative(),
  data: content,
});
export async function builder(user: string, body?: unknown) {
  return database("schools").withDatabase(async (db) => {
    const tutorId = await owner(db, user);
    if (!body) {
      const rows = await drafts(db).find({ tutorId }).sort({ updatedAt: -1 }).toArray();
      const tracks = await db
        .collection("tracks")
        .find({ status: "ACTIVE" }, { projection: { id: 1, name: 1, title: 1 } })
        .toArray();
      const counts = await database("commerce").withDatabase((c) =>
        c
          .collection("enrollments")
          .aggregate([
            { $match: { courseId: { $in: rows.map((r) => r.id) }, status: "ENROLLED" } },
            { $group: { _id: "$courseId", count: { $sum: 1 } } },
          ])
          .toArray(),
      );
      return {
        tracks,
        rows: rows.map((r) => ({ ...r, learners: counts.find((x) => x._id === r.id)?.count || 0 })),
      };
    }
    const { id, revision, data } = input.parse(body);
    if (!(await db.collection("tracks").findOne({ id: data.trackId, status: "ACTIVE" })))
      throw new DashboardError(409, "Choose an active track.");
    const updatedAt = new Date().toISOString();
    if (!id) {
      const id = randomUUID();
      const row: Row = { _id: id, id, tutorId, revision: 1, status: "Draft", data, updatedAt };
      await drafts(db).insertOne(row);
      return row;
    }
    const row = await drafts(db).findOneAndUpdate(
      { _id: id, tutorId, revision, status: { $ne: "Pending" } },
      { $set: { data, status: "Draft", updatedAt }, $inc: { revision: 1 } },
      { returnDocument: "after" },
    );
    if (!row) throw new DashboardError(409, "The draft changed or is under review. Reload to continue.");
    return row;
  });
}

export async function queue(db: Db, session: ClientSession, tutorId: string, body: unknown) {
  const { id, revision } = z.object({ id: z.string().uuid(), revision: z.number().int() }).parse(body);
  const requestId = randomUUID();
  const row = await drafts(db).findOneAndUpdate(
    { _id: id, tutorId, revision, status: "Draft" },
    { $set: { status: "Pending", requestId, updatedAt: new Date().toISOString(), mediaVersion: 0 }, $unset: { note: "", checks: "" } },
    { session },
  );
  if (!row) throw new DashboardError(409, "Save a current draft before submitting.");
  const d = content.parse(row.data);
  const error = problem(d);
  if (error) throw new DashboardError(422, error);
  const ids = [...new Set(assets(d).map((a) => a.id))];
  if (
    ids.length !==
    (await tutorDashboardDb(db)
      .collection("builder.files")
      .countDocuments({ "metadata.course": id, "metadata.asset": { $in: ids } }, { session }))
  )
    throw new DashboardError(422, "Upload the materials for this course.");
  await adminDashboardDb(db)
    .collection("admin_requests")
    .insertOne(
      {
        kind: "COURSE",
        id: requestId,
        tutorId,
        status: "PENDING",
        createdAt: new Date(),
        builderRevision: revision,
        requireReviewChecks: true,
        course: { id, title: d.title, price: d.price, trackId: d.trackId, weeks: d.levels.length },
      },
      { session },
    );
  return requestId;
}

export async function decide(
  db: Db,
  session: ClientSession,
  request: { id: string; tutorId: string; builderRevision: number },
  approve: boolean,
  note: string,
  requireChecks = false,
  grades?: number[],
) {
  const filter = { tutorId: request.tutorId, requestId: request.id, revision: request.builderRevision, status: "Pending" as const };
  const pending = await drafts(db).findOne(filter, { session });
  if (!pending) throw new DashboardError(409, "Review no longer current.");
  if (approve && (requireChecks || Object.keys(pending.checks || {}).length) &&
    (builderReviewItems(pending.data).some(item => pending.checks?.[item.key]?.status !== "approved") ||
      pending.data.levels.some((_, index) => pending.checks?.["week_" + index]?.status !== "approved")))
    throw new DashboardError(409, "Approve each lesson, build task, test and week before publishing.");
  const row = await drafts(db).findOneAndUpdate(
    filter,
    {
      $set: {
        status: approve ? "Published" : "Rejected",
        note,
        ...(approve ? { publishedRevision: request.builderRevision } : {}),
        ...(approve && grades ? { "data.grades": grades } : {}),
      },
      $inc: { revision: 1 },
    },
    { session, returnDocument: "after" },
  );
  if (!row) throw new DashboardError(409, "Review no longer current.");
  if (!approve) return;
  const { id, data: d } = row;
  const track = await db.collection("tracks").findOne({ id: d.trackId, status: "ACTIVE" }, { session });
  if (!track || problem(d)) throw new DashboardError(409, "Check the active track and course content.");
  const courses = db.collection<{
    _id: string;
    trackId: string;
    builderTutor: string;
    createdAt: Date;
    [k: string]: unknown;
  }>("courses");
  const old = await courses.findOne({ $or: [{ _id: id }, { id }] }, { session });
  if (old && (old._id !== id || old.builderTutor !== row.tutorId)) throw new DashboardError(409, "Course ID unavailable.");
  const weeklyPlan = d.levels.map((l, i) => ({
    week: i + 1,
    title: l.title,
    subtitle: l.tasks.map((t) => t.title).join(", "),
    tags: l.lessons.map((x) => x.title),
  }));
  const base = PreSchemaValidator.normalizeCourse({
    id,
    title: d.title,
    summary: d.summary,
    trackId: d.trackId,
    trackName: track.name || track.title,
    price: d.price,
    duration: d.levels.length + " weeks",
    grades: gradeLabel(d.grades),
    minGrade: Math.min(...d.grades),
    maxGrade: Math.max(...d.grades),
    targetGrades: d.grades,
    weeklyPlan,
    whatTheyBuild: weeklyPlan[0]!.subtitle,
    createdAt: old?.createdAt,
  });
  await courses.replaceOne(
    { _id: id },
    {
      ...base,
      builderTutor: row.tutorId,
      parts: d.split ? { first: d.first, second: d.second, due: dueLevel(d.levels.length) } : null,
      firstPartFormatted: d.split ? money(d.first) : "",
      secondPartFormatted: d.split ? money(d.second) : "",
      twoPartsPriceFormatted: d.split ? money(d.first + d.second) : "",
    },
    { upsert: true, session },
  );
  await published(db).replaceOne({ _id: id }, row, { upsert: true, session });
  const tracks = db.collection<{ id: string; courseIds: string[] }>("tracks");
  if (old && old.trackId !== d.trackId)
    await tracks.updateOne({ id: old.trackId }, { $pull: { courseIds: id } }, { session });
  await tracks.updateOne({ id: d.trackId }, { $addToSet: { courseIds: id } }, { session });
}
