import { dashboardRequest, database, DashboardError, readBody } from "@backend/admin/access";
import { drafts, published } from "@backend/admin/builder";
import { builderReviewItems, gradeLabel } from "@shared/lib/course-builder";
import type { NextRequest } from "next/server";
import { z } from "zod";

export const GET = (req: NextRequest) => dashboardRequest(req, "SUPER_ADMIN", () =>
  database("schools").withDatabase(async db => {
    const params = req.nextUrl.searchParams;
    const id = params.get("course");
    if (id) {
      if (id.length > 180) throw new DashboardError(400, "Invalid course ID.");
      const [row, catalog, linkedBatches] = await Promise.all([
        (params.get("release") === "1" ? published(db) : drafts(db)).findOne({ _id: id }),
        db.collection("courses").findOne({ id, status: "ACTIVE" }, { projection: {
          _id: 0, id: 1, title: 1, trackId: 1, trackName: 1, grades: 1, targetGrades: 1, summary: 1, duration: 1,
          "weeklyPlan.week": 1, "weeklyPlan.title": 1, "weeklyPlan.subtitle": 1, builderTutor: 1,
        } }),
        db.collection("batch_course_assignments").distinct("batchId", { courseId: id, status: { $in: ["ACTIVE", "DRAFT"] } }),
      ]);
      if (!row && !catalog) throw new DashboardError(404, "Course review unavailable.");
      const trackId = row?.data.trackId || catalog?.trackId;
      const authorId = row?.tutorId || catalog?.builderTutor;
      const batches = await db.collection("batches").find({ $or: [{ courseId: id }, { id: { $in: linkedBatches } }] }, {
        projection: { _id: 0, id: 1, batchCode: 1, status: 1, tutorId: 1, scheduleManaged: 1, endsAt: 1 },
      }).sort({ batchCode: 1 }).toArray();
      const [tutor, track] = await Promise.all([
        db.collection("tutors").find({ id: { $in: [authorId, ...batches.map(batch => batch.tutorId)].filter(Boolean) } }, { projection: { id: 1, fullName: 1 } }).toArray(),
        trackId ? db.collection("tracks").findOne({ id: trackId }, { projection: { name: 1, title: 1 } }) : null,
      ]);
      const names = new Map(tutor.map(record => [record.id, record.fullName]));
      const details = { tutor: names.get(authorId), track: track?.name || track?.title || catalog?.trackName || trackId,
        live: Boolean(catalog), batches: batches.map(batch => ({ id: batch.id, code: batch.batchCode || batch.id,
          status: batch.status, tutor: names.get(batch.tutorId) || batch.tutorId,
          canAssign: ["DRAFT", "UPCOMING", "RUNNING"].includes(batch.status)
            && !(batch.scheduleManaged && new Date(batch.endsAt) < new Date()),
        })) };
      return row ? { ...row, ...details, source: "builder" } : { ...catalog, ...details, source: "catalog" };
    }
    if (params.get("view") !== "all") return drafts(db).find({ status: "Pending" }).sort({ updatedAt: 1 }).toArray();
    const [rows, catalog, tutors, tracks] = await Promise.all([
      drafts(db).find({}).project({ id: 1, tutorId: 1, status: 1, note: 1, updatedAt: 1, requestId: 1, publishedRevision: 1,
        "data.title": 1, "data.trackId": 1, "data.grades": 1, "data.levels.lessons.title": 1 }).toArray(),
      db.collection("courses").find({ status: "ACTIVE" }).project({ id: 1, title: 1, trackId: 1, trackName: 1, grades: 1, builderTutor: 1, "weeklyPlan.week": 1 }).toArray(),
      db.collection("tutors").find({}).project({ id: 1, fullName: 1 }).toArray(),
      db.collection("tracks").find({}).project({ id: 1, name: 1, title: 1 }).toArray(),
    ]);
    const names = new Map(tutors.map(row => [row.id, row.fullName]));
    const trackNames = new Map(tracks.map(row => [row.id, row.name || row.title]));
    const draftsById = new Set(rows.map(row => row.id));
    const liveIds = new Set(catalog.map(row => row.id));
    return [...rows.map(row => ({
      id: row.id, title: row.data.title, track: trackNames.get(row.data.trackId) || row.data.trackId,
      grades: gradeLabel(row.data.grades), tutor: names.get(row.tutorId) || row.tutorId,
      status: row.status, live: liveIds.has(row.id), submittedAt: row.status !== "Draft" ? row.updatedAt : undefined,
      levels: row.data.levels.length, lessons: row.data.levels.reduce((total: number, level: { lessons?: unknown[] }) => total + (level.lessons?.length || 0), 0),
      source: "builder",
    })), ...catalog.filter(row => !draftsById.has(row.id)).map(row => ({
      id: row.id, title: row.title, track: trackNames.get(row.trackId) || row.trackName || row.trackId,
      grades: row.grades || "—", tutor: names.get(row.builderTutor), levels: row.weeklyPlan?.length || undefined,
      status: "Published", live: true, source: "catalog",
    }))].sort((a, b) => a.title.localeCompare(b.title));
  }));

const review = z.object({
  id: z.string().uuid(), requestId: z.string().uuid(), revision: z.number().int().positive(),
  item: z.string().regex(/^(lesson|task|test|week|video|material)_\d{1,2}(_\d{1,2}){0,2}$/),
  status: z.enum(["approved", "changes"]), note: z.string().trim().max(600).default(""),
  mediaVersion: z.number().int().nonnegative().default(0),
}).strict();
export const POST = (req: NextRequest) => dashboardRequest(req, "SUPER_ADMIN", async () => {
  const { id, requestId, revision, item, status, note, mediaVersion } = review.parse(await readBody(req));
  if (status === "changes" && !note) throw new DashboardError(422, "Add a note describing the change.");
  return database("schools").withDatabase(async db => {
    const pending = { _id: id, requestId, revision, status: "Pending" as const,
      ...(mediaVersion === 0 ? { $or: [{ mediaVersion: 0 }, { mediaVersion: { $exists: false } }] } : { mediaVersion }) };
    const row = await drafts(db).findOne(pending);
    if (!row) throw new DashboardError(409, "This review has changed. Reload the course.");
    const items = builderReviewItems(row.data);
    if (item.startsWith("week_")) {
      const week = +item.slice(5);
      const weekItems = items.filter(entry => entry.index === week);
      if (!weekItems.length || status !== "approved") throw new DashboardError(422, "Invalid week approval.");
      const changed = await drafts(db).findOneAndUpdate({
        ...pending, ...Object.fromEntries(weekItems.map(entry => ["checks." + entry.key + ".status", "approved"])),
      }, { $set: { ["checks." + item]: { status, note } } }, { returnDocument: "after" });
      if (!changed) throw new DashboardError(409, "Approve all items in this week first.");
      return { checks: changed.checks };
    }
    const current = items.find(entry => entry.key === item);
    if (!current) throw new DashboardError(422, "Unknown review item.");
    const changed = await drafts(db).findOneAndUpdate(pending,
      { $set: { ["checks." + item]: { status, note } }, $unset: { ["checks.week_" + current.index]: "" } },
      { returnDocument: "after" });
    if (!changed) throw new DashboardError(409, "This review has changed. Reload the course.");
    return { checks: changed.checks };
  });
});
