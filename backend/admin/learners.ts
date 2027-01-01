import { currentBatchForResume, destination, learnerBatchTargets, schedule } from "./learner-seats";
import { paused } from "@backend/lib/enrolment-access";
import type { Db, Document } from "mongodb";
import { DashboardError } from "./access";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { TASK_DEFINITIONS } from "@shared/data/learning-tasks";
import { indiaDay, type Course, type Directory, type Profile, type Row } from "@shared/lib/admin-learners";
import { ledger } from "./learner-ledger";
import { graphMailer } from "@backend/notifications/graph-mailer";
import { smtpMailer } from "@backend/notifications/smtp";
import { openwaClient } from "@backend/notifications/openwa";

const ranks = [
  "Active",
  "Upcoming",
  "Paused",
  "Payment pending",
  "Completed",
  "Dropped",
  "Refunded",
  "Unknown",
];
function status(e: Document, p: Document | undefined, b: Document | undefined) {
  if (e.status === "REFUNDED") return "Refunded";
  if (e.status === "DROPPED") return "Dropped";
  if (e.status === "PENDING_PAYMENT") return "Payment pending";
  if (paused(e) || p?.status === "PAUSED" || e.status === "PAUSED") return "Paused";
  if (p?.status === "COMPLETED" || e.status === "COMPLETED" || p?.completionPercentage === 100)
    return "Completed";
  if (e.status !== "ENROLLED") return "Unknown";
  return b?.status === "UPCOMING" || new Date(b?.startDate).getTime() > Date.now() ? "Upcoming" : "Active";
}
const percentage = (p?: Document) =>
  Number.isFinite(p?.completionPercentage) ? Math.max(0, Math.min(100, p!.completionPercentage)) : null;
const fields = (names: string) => ({ _id: 0, ...Object.fromEntries(names.split(" ").map((k) => [k, 1])) });
const matchProgress = (e: Document, ps: Document[], es: Document[]) => {
  const matches = ps.filter((p) => p.studentId === e.studentId && p.courseId === e.courseId);
  return (
    matches.find((p) => p.enrollmentId === e.id) ??
    (es.filter((x) => x.courseId === e.courseId).length === 1
      ? matches.find((p) => !p.enrollmentId)
      : undefined)
  );
};
const compare = (a: { status: string }, b: { status: string }) =>
  ranks.indexOf(a.status) - ranks.indexOf(b.status);
export async function directory(
  db: Db,
  schools: Db,
  filters: { q: string; course: string; batch: string; status: string; page: number },
  csv: boolean,
): Promise<Directory> {
  const { q, course, batch, status: chosen, page } = filters;
  const [catalog, groups, refunds, pendingReviews, missing] = await Promise.all([
    schools
      .collection("courses")
      .find({}, { projection: fields("id title status") })
      .sort({ title: 1 })
      .toArray(),
    schools
      .collection("batches")
      .find({}, { projection: fields("id batchCode startDate status") })
      .sort({ batchCode: 1 })
      .toArray(),
    db.collection("refunds").countDocuments({ status: { $in: ["INITIATED", "PROCESSING"] } }),
    db
      .collection("learner_refund_requests")
      .aggregate<NonNullable<Directory["pendingReviews"]>[number]>([
        { $match: { status: "PENDING_APPROVAL" } },
        { $sort: { requestedAt: 1 } },
        { $lookup: { from: "students", localField: "studentId", foreignField: "id", as: "learner" } },
        {
          $project: {
            _id: 0,
            id: 1,
            studentId: 1,
            amount: 1,
            name: { $ifNull: [{ $first: "$learner.fullName" }, "$studentId"] },
          },
        },
      ])
      .toArray(),
    db
      .collection("enrollments")
      .aggregate([
        { $match: { status: { $in: ["PENDING_PAYMENT", "ENROLLED"] } } },
        {
          $lookup: {
            from: "students",
            localField: "studentId",
            foreignField: "id",
            pipeline: [{ $project: { _id: 1 } }, { $limit: 1 }],
            as: "linked",
          },
        },
        { $match: { "linked.0": { $exists: false } } },
        { $count: "total" },
      ])
      .next(),
  ]);
  const byCourse = new Map(catalog.map((c) => [c.id, c.title])),
    byBatch = new Map(groups.map((b) => [b.id, b]));
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const parents = q ? await db.collection("users").distinct("id", { role: "PARENT", email: re }) : [];
  const upcoming = groups.filter(group => group.status === "UPCOMING" || +new Date(group.startDate) > Date.now()).map(group => group.id);
  // Match the profile's term-specific status precedence before slicing a page.
  // The legacy unscoped fallback applies only for a single term in the course.
  const states = { $map: {
    input: { $filter: { input: "$es", as: "e", cond: { $and: [
      course ? { $eq: ["$$e.courseId", { $literal: course }] } : true,
      batch ? { $eq: ["$$e.cohortBatchId", { $literal: batch }] } : true,
    ] } } }, as: "e", in: { $let: { vars: {
      same: { $filter: { input: "$ps", as: "p", cond: { $eq: ["$$p.courseId", "$$e.courseId"] } } },
      once: { $eq: [1, { $size: { $filter: { input: "$es", as: "other", cond: { $eq: ["$$other.courseId", "$$e.courseId"] } } } }] },
    }, in: { $let: { vars: {
      p: { $ifNull: [
        { $first: { $filter: { input: "$$same", as: "x", cond: { $eq: ["$$x.enrollmentId", "$$e.id"] } } } },
        { $cond: ["$$once", { $first: { $filter: { input: "$$same", as: "x", cond: { $in: [{ $ifNull: ["$$x.enrollmentId", ""] }, [""]] } } } }, null] },
      ] },
    }, in: { $switch: { branches: [
      { case: { $eq: ["$$e.status", "REFUNDED"] }, then: "Refunded" },
      { case: { $eq: ["$$e.status", "DROPPED"] }, then: "Dropped" },
      { case: { $eq: ["$$e.status", "PENDING_PAYMENT"] }, then: "Payment pending" },
      { case: { $or: [{ $eq: ["$$p.status", "PAUSED"] }, { $eq: ["$$e.status", "PAUSED"] },
        { $lte: [{ $ifNull: ["$$e.pause.from", "9999-12-31"] }, indiaDay()] }] }, then: "Paused" },
      { case: { $or: [{ $eq: ["$$p.status", "COMPLETED"] }, { $eq: ["$$e.status", "COMPLETED"] },
        { $eq: ["$$p.completionPercentage", 100] }] }, then: "Completed" },
      { case: { $ne: ["$$e.status", "ENROLLED"] }, then: "Unknown" },
      { case: { $in: ["$$e.cohortBatchId", { $literal: upcoming }] }, then: "Upcoming" },
    ], default: "Active" } } } } } },
  } };
  const cursor = db.collection("students").aggregate(
    [
      {
        $match: {
          id: { $type: "string" },
          ...(q ? { $or: [{ fullName: re }, { id: re }, { parentUserId: { $in: parents } }] } : {}),
        },
      },
      { $project: fields("id fullName currentGrade createdAt") },
      { $sort: { createdAt: -1, id: 1 } },
      {
        $lookup: {
          from: "enrollments",
          localField: "id",
          foreignField: "studentId",
          pipeline: [
            { $sort: { enrolledAt: -1 } },
            { $project: fields("id studentId courseId cohortBatchId status pause") },
          ],
          as: "es",
        },
      },
      {
        $lookup: {
          from: "course_progress",
          localField: "id",
          foreignField: "studentId",
          pipeline: [
            { $sort: { updatedAt: -1 } },
            {
              $project: fields("enrollmentId studentId courseId completionPercentage status lastActiveAt"),
            },
          ],
          as: "ps",
        },
      },
      ...(csv ? [] : [
        { $set: { states: { $setUnion: [states, []] } } },
        { $match: { "states.0": { $exists: true } } },
        { $facet: {
          counts: [{ $project: { state: { $concatArrays: ["$states", ["All"]] } } },
            { $unwind: "$state" }, { $group: { _id: "$state", n: { $sum: 1 } } }],
          page: [...(chosen === "All" ? [] : [{ $match: { states: chosen } }]), { $skip: page * 8 }, { $limit: 8 }],
        } },
      ]),
    ],
    { allowDiskUse: true },
  );
  const counts: Record<string, number> = { All: 0, Active: 0, Completed: 0, Paused: 0 };
  const rows: Row[] = [];
  let total = 0;
  const facet = csv ? null : await cursor.next();
  if (facet) {
    for (const bucket of facet.counts) counts[bucket._id] = bucket.n;
    total = counts[chosen] ?? 0;
  }
  for await (const student of (csv ? cursor : (facet?.page ?? []) as Document[])) {
    const options = (student.es as Document[])
      .filter((e) => (!course || course === e.courseId) && (!batch || batch === e.cohortBatchId))
      .map((e) => {
        const p = matchProgress(e, student.ps, student.es),
          b = byBatch.get(e.cohortBatchId);
        return {
          status: status(e, p, b),
          course: byCourse.get(e.courseId) || e.courseId || "—",
          batch: b?.batchCode || e.cohortBatchId || "—",
          percent: percentage(p),
          last: p?.lastActiveAt,
        };
      })
      .sort(compare);
    if (!options.length) continue;
    if (csv) for (const key of new Set(["All", ...options.map((x) => x.status)])) counts[key] = (counts[key] || 0) + 1;
    const pick = options.find((x) => chosen === "All" || chosen === x.status);
    if (!pick) continue;
    rows.push({
        ...pick,
        id: student.id,
        name: student.fullName || "Unnamed learner",
        grade: student.currentGrade,
        more: student.es.length - 1,
      });
    if (csv) total++;
  }
  return {
    counts,
    rows,
    total,
    refunds: refunds + pendingReviews.length,
    pendingReviews,
    unlinked: missing?.total ?? 0,
    available: catalog.filter((c) => c.status === "ACTIVE").map((c) => ({ id: c.id, name: c.title })),
    courses: catalog.map((c) => ({ id: c.id, name: c.title })),
    batches: [...new Map(groups.map((b) => [b.batchCode, { id: b.id, name: b.batchCode }])).values()],
  };
}
export function channels(user: Document | null) {
  const out: string[] = [];
  if (
    user?.email &&
    user.isEmailVerified !== false &&
    /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(user.email) &&
    (graphMailer.isConfigured() || smtpMailer.isConfigured() || process.env.RESEND_API_KEY)
  )
    out.push("Email");
  if (user?.phone && user.isPhoneVerified !== false && /^\+?\d{10,15}$/.test(user.phone)) {
    if (openwaClient.isConfigured()) out.push("WhatsApp");
    if (process.env.LEARNER_SMS_URL?.startsWith("https://") && process.env.LEARNER_SMS_TOKEN) out.push("SMS");
  }
  return out;
}

export async function profile(db: Db, schools: Db, studentId: string) {
  const student = await db.collection("students").findOne({ id: studentId });
  if (!student) throw new DashboardError(404, "Learner not found.");
  const [parent, school, es, ps, analysis, certs, notes] = await Promise.all([
    student.parentUserId
      ? db
          .collection("users")
          .findOne(
            { id: student.parentUserId, role: "PARENT" },
            { projection: fields("id fullName username email phone isEmailVerified isPhoneVerified") },
          )
      : null,
    student.schoolUid ? schools.collection("schools").findOne({ schoolUid: student.schoolUid }) : null,
    db.collection("enrollments").find({ studentId }).sort({ enrolledAt: -1 }).toArray(),
    db.collection("course_progress").find({ studentId }).sort({ updatedAt: -1 }).toArray(),
    db.collection("learning_analysis").find({ studentId }).sort({ analyzedAt: -1 }).toArray(),
    db.collection("certificates").find({ studentId }).toArray(),
    db
      .collection("learner_messages")
      .find({ student: studentId, status: "sent", save: true })
      .sort({ sentAt: -1 })
      .limit(50)
      .toArray(),
  ]);
  const dash = tutorDashboardDb(schools);
  const courses: Course[] = await Promise.all(
    es.map(async (e) => {
      const courseId = e.courseId,
        batchId = e.cohortBatchId,
        p = matchProgress(e, ps, es);
      const scope = { courseId, batchId };
      const [course, b, held, submitted] = await Promise.all([
        courseId ? schools.collection("courses").findOne({ id: courseId }) : null,
        batchId ? schools.collection("batches").findOne({ id: batchId }) : null,
        batchId && courseId
          ? dash.collection("class_sessions").distinct("id", {
              ...scope,
              status: "COMPLETED",
              ...(e.enrolledAt ? { endsAt: { $gte: new Date(e.enrolledAt) } } : {}),
            })
          : [],
        db.collection("build_submissions").distinct("taskId", {
          studentId,
          termId: e.id,
          courseId,
          status: { $in: ["submitted", "reviewed"] },
        }),
      ]);
      const state = status(e, p, b || undefined),
        name = course?.title || p?.courseTitle || courseId || "Course unavailable";
      const [present, tutor, targets, resumeBatch] = await Promise.all([
        held.length
          ? dash
              .collection("class_attendance")
              .distinct("classId", { ...scope, studentId, classId: { $in: held }, status: "PRESENT" })
          : [],
        b?.tutorId ? schools.collection("tutors").findOne({ id: b.tutorId }) : null,
        ["Active", "Paused", "Upcoming"].includes(state)
          ? learnerBatchTargets(schools, e, student, b)
          : [],
        paused({ pause: e.pause }) ? currentBatchForResume(schools, batchId) : null,
      ]);
      const moves = await Promise.all(targets.map(t => destination(db, schools, e, t)));
      const resumeOptions = paused({ pause: e.pause })
        ? [...(resumeBatch ? [await destination(db, schools, e, resumeBatch)] : []), ...moves]
        : undefined;
      const certificate = certs.find(
        (x) =>
          x.enrollmentId === e.id &&
          x.courseId === courseId &&
          x.id &&
          x.issuedAt &&
          x.status === "ISSUED" &&
          !x.revokedAt,
      );
      const tasks = Object.values(TASK_DEFINITIONS).filter((t) => t.courseId === courseId);
      const builds = tasks.filter((t) => submitted.includes(t.taskId)).length;
      const insight = analysis.find(
        (x) =>
          x.courseId === courseId &&
          (x.enrollmentId ? x.enrollmentId === e.id : es.filter((y) => y.courseId === courseId).length === 1),
      );
      const milestones = p?.milestones || [];
      const details = [
        p?.currentWeek ? "Week " + p.currentWeek + (p.totalWeeks ? " of " + p.totalWeeks : "") : "",
        milestones.length
          ? milestones.filter((m: Document) => m.completed).length +
            " of " +
            milestones.length +
            " milestones"
          : "",
        insight?.parentReportPill,
      ].filter(Boolean);
      e.catalogPrice = course?.price;
      e.dueDate = b?.level5Date;
      return {
        id: e.id,
        name,
        status: state,
        batch: b?.batchCode || batchId || "—",
        tutor: tutor?.fullName,
        start: b?.startDate,
        info: [course?.grades, course?.duration].filter(Boolean).join(" · "),
        plan:
          e.accessSource === "ADMIN_ASSIGNMENT" ? "Admin-assigned access" :
          e.accessSource === "PILOT_GRANT"
            ? "Pilot access"
            : e.paymentPlan === "INSTALLMENTS"
              ? "Instalments"
              : e.paymentPlan === "FULL"
                ? "Full payment"
                : undefined,
        canIssue:
          state === "Completed" &&
          e.status === "ENROLLED" &&
          !!course &&
          !!p &&
          !certs.some((x) => x.enrollmentId === e.id),
        certificate: certificate ? { id: certificate.id, date: certificate.issuedAt, title: certificate.title } : undefined,
        schedule: schedule(b),
        pause: e.pause,
        moves,
        resumeOptions,
        metrics: [
          { label: name, detail: details.join(" · ") || "No progress recorded", percent: percentage(p) },
          {
            label: "Live class attendance",
            detail: held.length ? present.length + " of " + held.length + " classes" : "No completed classes",
            percent: held.length ? Math.round((100 * present.length) / held.length) : null,
          },
          {
            label: "Build tasks submitted",
            detail: tasks.length ? builds + " of " + tasks.length : submitted.length + " recorded",
            percent: tasks.length ? Math.round((100 * builds) / tasks.length) : null,
          },
        ],
      };
    }),
  );
  courses.sort(compare);
  const result: Profile = {
    id: studentId,
    name: student.fullName || "Unnamed learner",
    grade: student.currentGrade,
    school: school?.officialName || student.schoolName,
    joined: student.createdAt,
    parent: parent?.fullName || parent?.username || (parent ? undefined : "No linked parent"),
    email: parent?.email,
    phone: parent?.phone?.replace(/.{1,4}$/, "••••"),
    channels: channels(parent),
    notes: notes.map((n) => n.text),
    status: courses[0]?.status || "No enrolments",
    courses,
    gstin: process.env.THINKOVA_GSTIN,
    ...(await ledger(db, student, parent, es, courses)),
  };
  return { result, parent, es };
}
