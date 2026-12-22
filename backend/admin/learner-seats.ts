import type { Db, Document, ClientSession } from "mongodb";
import { database, DashboardError } from "./access";
import { activeSeat, paused } from "@backend/lib/enrolment-access";
import { indiaDay } from "@shared/lib/admin-learners";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { z } from "zod";

const key = z.string().trim().min(1).max(180);
const day = z.string().date();
export const pauseInput = z.object({
  kind: z.literal("pause"),
  student: key,
  id: key,
  from: day,
  resumeOn: day.optional(),
  holdLive: z.boolean(),
  keepRecordings: z.boolean(),
  notify: z.boolean(),
});
export const resumeInput = z.object({ kind: z.literal("resume"), student: key, id: key, pauseId: key, batch: key.optional() });
const openBatch = () => ({
  status: { $in: ["UPCOMING", "RUNNING"] },
  maxCapacity: { $gt: 0 },
  $or: [{ scheduleManaged: { $ne: true } }, { endsAt: { $gt: new Date() } }],
});
const conflict = (msg: string): never => {
  throw new DashboardError(409, msg);
};
export function schedule(b: Document | null) {
  return [b?.dayOfWeek?.slice(0, 3), b?.startTime].filter(Boolean).join(" ");
}
function overlaps(a: Document, b: Document) {
  return (
    a.id === b.id ||
    !!(
      a.dayOfWeek &&
      a.dayOfWeek === b.dayOfWeek &&
      a.startTime < b.endTime &&
      b.startTime < a.endTime &&
      !(a.demoDayDate && b.startDate && new Date(a.demoDayDate) < new Date(b.startDate)) &&
      !(b.demoDayDate && a.startDate && new Date(b.demoDayDate) < new Date(a.startDate))
    )
  );
}
async function clash(db: Db, schools: Db, e: Document, target: Document, session?: ClientSession) {
  const ids = await db.collection("enrollments").distinct(
    "cohortBatchId",
    {
      studentId: e.studentId,
      id: { $ne: e.id },
      status: { $in: ["ENROLLED", "PENDING_PAYMENT"] },
      ...activeSeat(),
    },
    { session },
  );
  return (
    await schools
      .collection("batches")
      .find({ id: { $in: ids }, status: { $ne: "COMPLETED" } })
      .toArray()
  ).some((b) => overlaps(target, b));
}
const seats = (id: string) => ({
  cohortBatchId: id,
  status: { $in: ["ENROLLED", "PENDING_PAYMENT"] },
  ...activeSeat(),
});
export async function destination(db: Db, schools: Db, e: Document, target: Document) {
  const [used, tutor, collision] = await Promise.all([
    db.collection("enrollments").countDocuments(seats(target.id)),
    target.tutorId ? schools.collection("tutors").findOne({ id: target.tutorId }) : null,
    clash(db, schools, e, target),
  ]);
  const left = Math.max(0, target.maxCapacity - used);
  return {
    id: target.id,
    name: [target.batchCode, schedule(target)].filter(Boolean).join(" · "),
    seats: left,
    clash: collision,
    detail: [
      target.gradeLevels?.length ? "Grades " + target.gradeLevels.join(", ") : "",
      left + " seats left",
      tutor?.fullName || "No tutor yet",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export async function learnerBatchTargets(schools: Db, e: Document, student: Document, current: Document | null) {
  const schoolUid = e.schoolUid || student.schoolUid;
  const schoolId = current?.schoolId || (schoolUid
    ? (await schools.collection("schools").findOne({ schoolUid }))?.id
    : undefined);
  if (!schoolId || !e.courseId || !Number.isInteger(student.currentGrade)) return [];
  const batches = await schools.collection("batch_course_assignments").distinct("batchId", {
    courseId: e.courseId, status: "ACTIVE",
  });
  return schools.collection("batches").find({
    ...openBatch(), id: { $in: batches, $ne: e.cohortBatchId },
    schoolId, gradeLevels: student.currentGrade,
  }).sort({ startDate: 1, id: 1 }).toArray();
}

export function currentBatchForResume(schools: Db, batchId: string | undefined) {
  return batchId ? schools.collection("batches").findOne({ id: batchId, ...openBatch() }) : null;
}

export async function claimSeat(tx: Db, schools: Db, e: Document, batchId: string, session?: ClientSession) {
  const target = await currentBatchForResume(schools, batchId);
  if (!target) return conflict("This batch is closed. Choose another eligible batch.");
  for (const [collection, id] of [
    ["seat_reservation_locks", batchId],
    ["learner_action_locks", e.studentId],
  ] as const) {
    await tx
      .collection<{ _id: string; id: string; revision: string }>(collection)
      .updateOne(
        { id },
        { $set: { revision: crypto.randomUUID() }, $setOnInsert: { _id: id } },
        { session, upsert: true },
      );
  }
  if ((await tx.collection("enrollments").countDocuments(seats(batchId), { session })) >= target.maxCapacity)
    return conflict("Batch is full. Choose another batch.");
  if (await clash(tx, schools, e, target, session))
    return conflict("Timetable clashes with another enrolment.");
}
export async function pauseCourse(
  a: z.infer<typeof pauseInput>,
  actor: string,
  e: Document,
  course: string,
  email?: string,
) {
  if (a.from < indiaDay() || (a.resumeOn && a.resumeOn <= a.from))
    return conflict("Choose today or later and a resume date after the start.");
  if (a.notify && !email) return conflict("Parent email unavailable.");
  const { kind, student, id, notify, ...dates } = a;
  const pause = { ...dates, id: crypto.randomUUID() };
  const driver = database("commerce");
  await driver.transaction(() =>
    driver.withDatabase(async (db, session) => {
      const change = await db
        .collection("enrollments")
        .updateOne(
          { id, studentId: student, status: "ENROLLED", pause: null, cohortBatchId: e.cohortBatchId },
          { $set: { pause } },
          { session },
        );
      if (!change.modifiedCount) return conflict("Enrolment already paused or changed.");
      await db
        .collection("learner_actions")
        .insertOne(
          { id: pause.id, kind, actor, studentId: student, enrollmentId: id, at: new Date(), notify, pause },
          { session },
        );
    }),
  );
  let message = a.from === indiaDay() ? "Enrolment paused." : "Pause scheduled.";
  if (notify && email) {
    const text =
      course +
      " is paused from " +
      a.from +
      (a.resumeOn ? " until " + a.resumeOn : " until resumed") +
      ". Progress is saved. Fees are unchanged.";
    const delivery = await notificationDispatcher
      .sendEmail({
        to: email,
        subject: "Thinkova course pause",
        text,
        html: text.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
      })
      .catch(() => null);
    const sent = delivery?.status === "SENT" && delivery.metadata?.deliveredLive === true;
    message += sent ? " Parent emailed." : " Email delivery was not confirmed.";
    await driver.withDatabase((db) =>
      db.collection("learner_actions").updateOne({ id: pause.id }, { $set: { emailSent: sent } }),
    );
  }
  return { message };
}
export async function resumeCourse(a: z.infer<typeof resumeInput>, actor: string, schools: Db) {
  const driver = database("commerce");
  return driver.transaction(() =>
    driver.withDatabase(async (db, session) => {
      const where = { id: a.id, studentId: a.student, status: "ENROLLED", "pause.id": a.pauseId };
      const e = await db.collection("enrollments").findOne(where, { session });
      if (!e) return conflict("The pause is no longer current.");
      const active = paused({ pause: e.pause });
      const batch = a.batch || e.cohortBatchId;
      const moved = active && batch !== e.cohortBatchId;
      if (moved) {
        const student = await db.collection("students").findOne({ id: a.student }, { session });
        if (!student) return conflict("Learner unavailable.");
        const current = e.cohortBatchId ? await schools.collection("batches").findOne({ id: e.cohortBatchId }) : null;
        const targets = await learnerBatchTargets(schools, e, student, current);
        if (!targets.some(row => row.id === batch))
          return conflict("Choose an open batch for the learner’s school, grade and course.");
      }
      if (active) await claimSeat(db, schools, e, batch, session);
      const update = await db.collection("enrollments").updateOne(
        { ...where, cohortBatchId: e.cohortBatchId ?? null },
        { $unset: { pause: "" }, ...(moved ? { $set: { cohortBatchId: batch } } : {}) }, { session },
      );
      if (update.modifiedCount !== 1) return conflict("The enrolment changed. Refresh and try again.");
      if (moved) {
        await db.collection("learner_batch_moves").insertOne({
          actor, studentId: a.student, enrollmentId: a.id, from: e.cohortBatchId ?? null, to: batch,
          reason: "Resumed paused enrolment", at: new Date(),
        }, { session });
      }
      await db.collection("learner_actions").insertOne(
        {
          kind: active ? "resume" : "cancelPause",
          actor,
          studentId: a.student,
          enrollmentId: a.id,
          pause: e.pause,
          ...(active ? { batchId: batch } : {}),
          at: new Date(),
        },
        { session },
      );
      return { message: active ? "Course resumed." : "Scheduled pause cancelled." };
    }),
  );
}
export async function resumeDue(studentId?: string) {
  const due = await database("commerce").withDatabase((db) =>
    db
      .collection("enrollments")
      .find({
        ...(studentId ? { studentId } : {}),
        status: "ENROLLED",
        "pause.resumeOn": { $lte: indiaDay(), $type: "string" },
      })
      .toArray(),
  );
  let count = 0;
  for (const e of due) {
    try {
      await database("schools").withDatabase((schools) =>
        resumeCourse(
          { kind: "resume", student: e.studentId, id: e.id, pauseId: e.pause.id },
          "system",
          schools,
        ),
      );
      count++;
    } catch (error) {
      if (!(error instanceof DashboardError && error.status === 409)) throw error;
    }
  }
  return count;
}
