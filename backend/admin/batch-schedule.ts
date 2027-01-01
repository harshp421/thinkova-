import { reconcileSeats } from "@backend/lib/seat-reconciliation";
import { randomUUID, createHash } from "node:crypto";
import type { Db, Document, ClientSession } from "mongodb";
import { z } from "zod";
import { database, DashboardError } from "./access";
import { invalidateOverview } from "./queries";
import { writeWorkflow } from "@backend/database/admin-dashboard";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { closeEndedClasses } from "@backend/lib/class-completion";
import { activeSeat, allowsLive } from "@backend/lib/enrolment-access";
import { visibleSchool, generatedSchoolIds } from "@backend/lib/school-identity";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { classId, meetingLink } from "@shared/lib/class-session-schema";
import { indiaDay } from "@shared/lib/admin-learners";
import {
  addDays,
  dayMs,
  indiaSlot,
  weekdays,
  indiaZone,
  clockLabel,
  type Batch,
  type ClassRow,
  type Course,
} from "@shared/lib/admin-batches";

const seatStatuses = ["ENROLLED", "PENDING_PAYMENT"];
const openStatuses = ["UPCOMING", "RUNNING"];
const rosterFilter = (batchId: string) => ({ cohortBatchId: batchId, status: { $in: seatStatuses } });
const tutorsFilter = { status: "ACTIVE", backgroundVerified: true, userId: { $type: "string", $ne: "" } };
const iso = (value: Date | string) => new Date(value).toISOString();
const sessionRows = (db: Db) => tutorDashboardDb(db).collection<{ _id: string } & Document>("class_sessions");
const problem = (message: string, status = 409): never => {
  throw new DashboardError(status, message);
};
const audit = (db: Db, session: ClientSession, actorUserId: string, targetId: string, action: string) =>
  writeWorkflow(db, { id: randomUUID(), actorUserId, targetId, action, occurredAt: new Date() }, { session });
const startTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const lookup = z.object({ id: classId, day: z.string().date(), tutorId: classId.optional() });
const create = z
  .object({
    kind: z.literal("create"),
    id: z.string().uuid(),
    schoolId: classId,
    courseId: classId,
    grade: z.union([z.literal(5), z.literal(8)]),
    level: z.number().int().min(1).max(16),
    day: z.string().date(),
    time: startTime,
    weeks: z.number().int().min(1).max(16),
    duration: z.number().int().min(30).max(180),
    capacity: z.number().int().min(1).max(100),
    minimum: z.number().int().min(1).max(100),
    waitlist: z.boolean(),
    visible: z.boolean(),
    draft: z.boolean(),
  })
  .strict();
const assign = z
  .object({
    kind: z.literal("assign"),
    id: classId,
    tutorId: classId.optional(),
    studentIds: z.array(classId).max(100),
    draft: z.boolean().default(false),
    notify: z.boolean().default(false),
  })
  .strict();
const changeClass = z
  .object({
    kind: z.enum(["reschedule", "cancel"]),
    id: classId,
    revision: z.number().int().positive(),
    day: z.string().date().optional(),
    time: startTime.optional(),
    tutorId: classId.optional(),
    meetingUrl: z.string().max(2048).optional(),
    note: z.string().trim().max(500).default(""),
    notify: z.boolean().default(false),
  })
  .strict();
const action = z.union([create, assign, changeClass]);

function calendarStatus(group: Document, end: string, occupied: number) {
  if (group.status === "DRAFT") return "Draft";
  if (group.status === "COMPLETED" || (group.scheduleManaged && Date.parse(end) < Date.now()))
    return "Completed";
  if (!group.tutorId) return "Needs tutor";
  if (occupied >= group.maxCapacity) return "Full";
  return new Date(group.startDate) > new Date() ? "Upcoming" : "Running";
}

async function directory(schools: Db, commerce: Db, batchIds?: string[]) {
  const selected = batchIds ? { $in: batchIds } : undefined;
  const filter = selected ? { id: selected } : {};
  const [groups, offers, people, partners, courses, seats, waitlisted] = await Promise.all([
    schools
      .collection("batches")
      .find({ ...filter, schoolId: { $nin: await generatedSchoolIds(schools) } })
      .sort({ startDate: -1, id: 1 })
      .toArray(),
    schools
      .collection("batch_course_assignments")
      .find({ ...(selected && { batchId: selected }), status: { $in: ["ACTIVE", "DRAFT"] } })
      .toArray(),
    schools.collection("tutors").find({}).project({ id: 1, fullName: 1, status: 1 }).toArray(),
    selected ? [] : schools
      .collection("schools")
      .find({ status: "ACTIVE", ...visibleSchool })
      .project({ id: 1, officialName: 1, schoolUid: 1 })
      .sort({ officialName: 1 })
      .toArray(),
    schools
      .collection("courses")
      .find({})
      .project({
        id: 1,
        title: 1,
        trackName: 1,
        status: 1,
        targetGrades: 1,
        minGrade: 1,
        maxGrade: 1,
        weeklyPlan: 1,
        duration: 1,
      })
      .sort({ title: 1 })
      .toArray(),
    commerce
      .collection("enrollments")
      .aggregate([
        { $match: { ...activeSeat(), ...(selected && { cohortBatchId: selected }), status: { $in: seatStatuses } } },
        { $group: { _id: "$cohortBatchId", count: { $sum: 1 } } },
      ])
      .toArray(),
    selected ? [] : commerce
      .collection("batch_waitlist")
      .aggregate([{ $group: { _id: "$batchId", count: { $sum: 1 } } }])
      .toArray(),
  ]);
  const byCourse = new Map(courses.map((row) => [row.id, row]));
  const byTutor = new Map(people.map((row) => [row.id, row.fullName]));
  const byBatch = new Map<string, string[]>();
  for (const offer of offers)
    byBatch.set(offer.batchId, [...(byBatch.get(offer.batchId) || []), offer.courseId]);
  const counts = new Map(seats.map((row) => [row._id, row.count]));
  const waiting = new Map(waitlisted.map((row) => [row._id, row.count]));
  const batches: Batch[] = groups.map((group) => {
    const ids = byBatch.get(group.id) || [];
    const courseId = group.courseId || (ids.length === 1 ? ids[0] : "");
    const course = byCourse.get(courseId);
    const occupied = counts.get(group.id) || 0;
    const end = iso(group.endsAt || group.demoDayDate || group.startDate);
    return {
      id: group.id,
      code: group.batchCode,
      courseId,
      course:
        course?.title ||
        ids
          .map((id) => byCourse.get(id)?.title)
          .filter(Boolean)
          .join(" · ") ||
        "Unlinked course",
      tutorId: group.tutorId || "",
      tutor: byTutor.get(group.tutorId) || "",
      grades: group.gradeLevels || [],
      schoolId: group.schoolId,
      start: iso(group.startDate),
      end,
      schedule: [group.dayOfWeek?.slice(0, 3), group.startTime && clockLabel(group.startTime)]
        .filter(Boolean)
        .join(" "),
      status: calendarStatus(group, end, occupied),
      seats: occupied,
      capacity: group.maxCapacity || 0,
      weeks: group.weeks || course?.weeklyPlan?.length || Number.parseInt(course?.duration || "0", 10) || 0,
      level: group.level,
      duration: group.duration,
      minimum: group.minimum,
      waitlist: group.waitlist,
      waitlisted: waiting.get(group.id) || 0,
      visible: group.parentVisible,
      created: group.createdAt && iso(group.createdAt),
      creator: group.createdBy,
    };
  });
  return {
    batches,
    schools: partners.map((row) => ({ id: row.id, name: row.officialName })),
    tutors: people.map((row) => ({ id: row.id, name: row.fullName })),
    courses: courses
      .filter((row) => row.status === "ACTIVE")
      .map(
        (row): Course => ({
          id: row.id,
          name: row.title,
          track: row.trackName || "Other",
          grades: row.targetGrades?.length
            ? row.targetGrades
            : Array.from(
                { length: Math.max(0, (row.maxGrade || 0) - (row.minGrade || 1) + 1) },
                (_, i) => row.minGrade + i,
              ),
          lessons: (row.weeklyPlan || [])
            .filter((lesson: Document) => lesson.week <= 16)
            .map((lesson: Document) => ({ week: lesson.week, title: lesson.title })),
        }),
      ),
  };
}

async function batchRecord(db: Db, id: string, session?: ClientSession) {
  const row = await db
    .collection("batches")
    .findOne({ id, schoolId: { $nin: await generatedSchoolIds(db, session) } }, { session });
  return row || problem("Batch unavailable.", 404);
}
function windows(rows: Document[]) {
  return rows.map((row) => ({
    startsAt: { $lt: new Date(row.endsAt) },
    endsAt: { $gt: new Date(row.startsAt) },
  }));
}
async function clashes(db: Db, rows: Document[], scope: Document, session?: ClientSession) {
  if (!rows.length) return false;
  return !!(await sessionRows(db).findOne(
    { ...scope, status: { $in: ["SCHEDULED", "ONGOING"] }, $or: windows(rows) },
    { session, projection: { _id: 1 } },
  ));
}

function recurringClash(target: Document, groups: Document[]) {
  return groups.some(
    (group) =>
      group.dayOfWeek === target.dayOfWeek &&
      group.startTime < target.endTime &&
      group.endTime > target.startTime &&
      new Date(group.startDate) <= new Date(target.demoDayDate) &&
      new Date(target.startDate) <= new Date(group.demoDayDate) &&
      !group.scheduleManaged,
  );
}
export async function slotsAvailable(
  db: Db,
  batch: Document,
  tutorId: string,
  rows: Document[],
  session?: ClientSession,
  preview?: { tutor: Document; assigned: Document[]; conflict: boolean },
) {
  const tutor = preview ? preview.tutor : await db.collection("tutors").findOne({ id: tutorId }, { session });
  if (tutor && Array.isArray(tutor.availabilityWindows)) {
    const slots = rows.length
      ? rows.map((row) => ({
          day: (new Date(indiaDay(new Date(row.startsAt))).getUTCDay() + 6) % 7,
          start: new Intl.DateTimeFormat("en-GB", {
            timeZone: indiaZone,
            hour: "2-digit",
            minute: "2-digit",
          }).format(new Date(row.startsAt)),
          end: new Intl.DateTimeFormat("en-GB", {
            timeZone: indiaZone,
            hour: "2-digit",
            minute: "2-digit",
          }).format(new Date(row.endsAt)),
        }))
      : [{ day: (weekdays.indexOf(batch.dayOfWeek) + 6) % 7, start: batch.startTime, end: batch.endTime }];
    if (
      slots.some(
        (slot) =>
          !tutor.availabilityWindows.some(
            (w: Document) => w.day === slot.day && w.start <= slot.start && w.end >= slot.end,
          ),
      )
    )
      return false;
  }
  const assigned = preview?.assigned ?? await db
    .collection("batches")
    .find({ id: { $ne: batch.id }, tutorId, status: { $in: openStatuses } }, { session })
    .toArray();
  const duration = (b: Document) => {
    const value = (s: string) => Number(s?.split(":")[0]) * 60 + Number(s?.split(":")[1]);
    return b.duration || value(b.endTime) - value(b.startTime) || 90;
  };
  if (assigned.reduce((hours, b) => hours + duration(b), duration(batch)) > 480) return false;
  if (preview ? preview.conflict : await clashes(db, rows, { tutorId, batchId: { $ne: batch.id } }, session)) return false;
  const legacy = assigned.filter(group => group.scheduleManaged !== true);
  return !recurringClash(batch, legacy);
}
async function candidates(
  schools: Db,
  commerce: Db,
  group: Document,
  search: string,
  selected: string[],
  session?: ClientSession,
) {
  const school = await schools.collection("schools").findOne({ id: group.schoolId });
  if (!school?.schoolUid) return [];
  const q = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const people = await commerce
    .collection("students")
    .find(
      {
        schoolUid: school.schoolUid,
        currentGrade: { $in: group.gradeLevels },
        parentUserId: { $type: "string", $ne: "" },
        ...(selected.length
          ? { id: { $in: selected } }
          : q
            ? { $or: [{ id: { $regex: q, $options: "i" } }, { fullName: { $regex: q, $options: "i" } }] }
            : {}),
      },
      { projection: { id: 1, fullName: 1, currentGrade: 1, parentUserId: 1 }, session },
    )
    .sort({ fullName: 1, id: 1 })
    .limit(100)
    .toArray();
  const [terms, sessions, waiting] = await Promise.all([
    commerce
      .collection("enrollments")
      .find({ studentId: { $in: people.map((row) => row.id) }, status: { $in: seatStatuses } }, { session })
      .toArray(),
    sessionRows(schools)
      .find({ batchId: group.id, status: "SCHEDULED", startsAt: { $gte: new Date() } })
      .toArray(),
    commerce
      .collection("batch_waitlist")
      .distinct(
        "studentId",
        { batchId: group.id, studentId: { $in: people.map((row) => row.id) } },
        { session },
      ),
  ]);
  const otherIds = terms.filter((term) => term.cohortBatchId !== group.id).map((term) => term.cohortBatchId);
  const otherGroups = await schools
    .collection("batches")
    .find({ id: { $in: otherIds }, status: { $in: openStatuses } })
    .toArray();
  const overlapping = sessions.length
    ? await sessionRows(schools).distinct("batchId", {
        batchId: { $in: otherIds },
        status: { $in: ["SCHEDULED", "ONGOING"] },
        $or: windows(sessions),
      })
    : [];
  return people.flatMap((person) => {
    const own = terms.filter((term) => term.studentId === person.id);
    const matching = own.filter((term) => term.courseId === group.courseId);
    const existing =
      matching.length === 1 &&
      matching[0]?.status === "ENROLLED" &&
      !matching[0].cohortBatchId &&
      !matching[0].pause &&
      (!matching[0].schoolUid || matching[0].schoolUid === school.schoolUid)
        ? matching[0]
        : undefined;
    if ((matching.length && !existing) || own.some((term) => term.cohortBatchId === group.id)) return [];
    const active = own.filter((term) => allowsLive({ pause: term.pause })).map((term) => term.cohortBatchId);
    return [
      {
        id: person.id,
        name: person.fullName,
        grade: person.currentGrade,
        parentUserId: person.parentUserId,
        waitlisted: waiting.includes(person.id),
        existingEnrollmentId: existing?.id as string | undefined,
        conflict:
          overlapping.some((id) => active.includes(id)) ||
          recurringClash(
            group,
            otherGroups.filter((other) => active.includes(other.id)),
          ),
      },
    ];
  });
}

async function classViews(
  schools: Db,
  batches: Batch[],
  tutors: { id: string; name: string }[],
  rows: Document[],
): Promise<ClassRow[]> {
  const byBatch = new Map(batches.map((row) => [row.id, row]));
  const byTutor = new Map(tutors.map((row) => [row.id, row.name]));
  const latest = rows.length
    ? await sessionRows(schools)
        .aggregate([
          { $match: { batchId: { $in: [...new Set(rows.map((row) => row.batchId))] }, status: "COMPLETED" } },
          { $sort: { endsAt: -1 } },
          { $group: { _id: { batchId: "$batchId", courseId: "$courseId" }, id: { $first: "$id" } } },
        ])
        .toArray()
    : [];
  const ids = new Map(latest.map((row) => [row._id.batchId + ":" + row._id.courseId, row.id]));
  const attendance = await tutorDashboardDb(schools)
    .collection("class_attendance")
    .aggregate([
      { $match: { classId: { $in: [...ids.values()] }, status: { $in: ["PRESENT", "ABSENT"] } } },
      {
        $group: {
          _id: "$classId",
          marked: { $sum: 1 },
          present: { $sum: { $cond: [{ $eq: ["$status", "PRESENT"] }, 1, 0] } },
        },
      },
    ])
    .toArray();
  const totals = new Map(attendance.map((row) => [row._id, { present: row.present, marked: row.marked }]));
  return rows.flatMap((row) => {
    const batch = byBatch.get(row.batchId);
    if (!batch) return [];
    return [
      {
        id: row.id,
        batchId: row.batchId,
        courseId: row.courseId,
        tutorId: row.tutorId,
        tutor: byTutor.get(row.tutorId) || "",
        code: batch.code,
        course: batch.course,
        title: row.title,
        startsAt: iso(row.startsAt),
        endsAt: iso(row.endsAt),
        status: row.status,
        revision: row.revision,
        seats: batch.seats,
        capacity: batch.capacity,
        hasLink: !!row.meetingUrl,
        lastAttendance: totals.get(ids.get(row.batchId + ":" + row.courseId)),
      },
    ];
  });
}

export async function readBatches(params: URLSearchParams) {
  return database("schools").withDatabase((schools) =>
    database("commerce").withDatabase(async (commerce) => {
      const id = params.get("id");
      const classKey = params.get("class");
      if (classKey) {
        const input = lookup.parse({
          id: classKey,
          day: params.get("day"),
          tutorId: params.get("tutor") || undefined,
        });
        const row = await sessionRows(schools).findOne({ id: input.id });
        if (!row) return problem("Class unavailable.", 404);
        const batch = await batchRecord(schools, row.batchId);
        const tutorId = input.tutorId || row.tutorId;
        const result: string[] = [];
        const { adminDashboardDb } = await import("@backend/database/admin-dashboard");
        const [tutor, leaves, legacy, overlaps] = await Promise.all([
          tutorId ? schools.collection("tutors").findOne({ id: tutorId, status: "ACTIVE" }, { projection: { availabilityWindows: 1 } }) : null,
          tutorId ? adminDashboardDb(schools).collection("admin_requests").find({ tutorId, kind: "LEAVE", status: "APPROVED",
            startDate: { $lte: addDays(input.day, 3) }, endDate: { $gte: input.day } }).toArray() : [],
          tutorId ? schools.collection("batches").find({ id: { $ne: batch.id }, tutorId,
            status: { $in: openStatuses }, scheduleManaged: { $ne: true } }).toArray() : [],
          sessionRows(schools).find({ id: { $ne: row.id }, status: { $in: ["SCHEDULED", "ONGOING"] },
            $or: [{ batchId: batch.id }, ...(tutorId ? [{ tutorId }] : [])],
            startsAt: { $lt: new Date(+indiaSlot(addDays(input.day, 4)) + (+row.endsAt - +row.startsAt)) },
            endsAt: { $gt: indiaSlot(input.day) } }, { projection: { startsAt: 1, endsAt: 1 } }).toArray(),
        ]);
        for (let offset = 0; offset < 4; offset++) {
          const options = ["10:00", "11:00", "16:00", "17:00", "18:00"].map((time) =>
            indiaSlot(addDays(input.day, offset), time),
          );
          for (const startsAt of options) {
            if (startsAt <= new Date()) continue;
            const endsAt = new Date(+startsAt + (+new Date(row.endsAt) - +new Date(row.startsAt)));
            if (await availableClassSlot(schools, batch, row, tutorId, { startsAt, endsAt }, undefined, { tutor, leaves, legacy, overlaps }))
              result.push(iso(startsAt));
            if (result.length >= 6) return { slots: result };
          }
        }
        return { slots: result };
      }
      if (id && params.has("search")) {
        const group = await batchRecord(schools, classId.parse(id));
        if (!group.courseId) group.courseId = await linkedCourse(schools, group.id);
        if (!group.courseId) return { learners: [] };
        const learners = await candidates(schools, commerce, group, params.get("search")!.slice(0, 90), []);
        return { learners: learners.map(({ parentUserId, ...learner }) => learner) };
      }
      if (params.has("from")) {
        const from = indiaSlot(z.string().date().parse(params.get("from")));
        const to = indiaSlot(z.string().date().parse(params.get("to")));
        if (!(to > from) || +to - +from > 42 * dayMs)
          return problem("Choose a calendar range up to 42 days.", 400);
        const ids = await sessionRows(schools).distinct("batchId", { startsAt: { $gte: from, $lt: to } });
        if (!ids.length) return { classes: [] };
        const catalog = await directory(schools, commerce, ids);
        const range = {
          batchId: { $in: catalog.batches.filter((b) => b.status !== "Draft").map((b) => b.id) },
          startsAt: { $gte: from, $lt: to },
        };
        await closeEndedClasses(schools, range);
        const rows = await sessionRows(schools)
          .find(range)
          .sort({ startsAt: 1, id: 1 })
          .toArray();
        return { classes: await classViews(schools, catalog.batches, catalog.tutors, rows) };
      }
      const catalog = await directory(schools, commerce);
      if (!id) return catalog;
      const batch = catalog.batches.find((row) => row.id === id);
      if (!batch) return problem("Batch unavailable.", 404);
      const group = await batchRecord(schools, id);
      await closeEndedClasses(schools, { batchId: id });
      const [terms, classes, tutorOptions] = await Promise.all([
        commerce.collection("enrollments").find(rosterFilter(id)).toArray(),
        sessionRows(schools).find({ batchId: id }).sort({ startsAt: 1 }).toArray(),
        schools.collection("tutors").find(tutorsFilter, { projection: { id: 1, fullName: 1, availabilityWindows: 1 } }).sort({ fullName: 1 }).toArray(),
      ]);
      const [students, progress, attendance] = await Promise.all([
        commerce
          .collection("students")
          .find({ id: { $in: terms.map((row) => row.studentId) } })
          .sort({ fullName: 1 })
          .toArray(),
        commerce
          .collection("course_progress")
          .find({ enrollmentId: { $in: terms.map((row) => row.id) } })
          .toArray(),
        tutorDashboardDb(schools)
          .collection("class_attendance")
          .find({
            batchId: id,
            status: "PRESENT",
            classId: { $in: classes.filter((row) => row.status === "COMPLETED").map((row) => row.id) },
          })
          .toArray(),
      ]);
      const classById = new Map(classes.map((row) => [row.id, row]));
      const learners = students.map((student) => {
        const term = terms.find((row) => row.studentId === student.id)!;
        const since = new Date(term.batchAssignedAt || term.enrolledAt || 0);
        const held = classes.filter(
          (row) =>
            row.courseId === term.courseId && row.status === "COMPLETED" && new Date(row.endsAt) >= since,
        );
        const present = new Set(
          attendance
            .filter((row) => row.studentId === student.id && held.includes(classById.get(row.classId)!))
            .map((row) => row.classId),
        );
        return {
          id: student.id,
          name: student.fullName,
          grade: student.currentGrade,
          progress: progress.find((row) => row.enrollmentId === term.id)?.completionPercentage,
          attendance: held.length ? Math.round((100 * present.size) / held.length) : undefined,
          status:
            term.status === "PENDING_PAYMENT"
              ? "Payment pending"
              : !allowsLive({ pause: term.pause })
                ? "Paused"
                : undefined,
        };
      });
      const future = classes.filter(
        (row) => row.status === "SCHEDULED" && new Date(row.startsAt) > new Date(),
      );
      // Bulk preview only. Assignment writes revalidate against the transaction.
      const tutorIds = tutorOptions.map(row => row.id);
      const [workloads, conflicts] = await Promise.all([
        schools.collection("batches").find({ id: { $ne: group.id }, tutorId: { $in: tutorIds },
          status: { $in: openStatuses } }).toArray(),
        future.length ? sessionRows(schools).distinct("tutorId", {
          tutorId: { $in: tutorIds }, batchId: { $ne: group.id },
          status: { $in: ["SCHEDULED", "ONGOING"] }, $or: windows(future),
        }) : [],
      ]);
      const busyTutors = new Set<string>(conflicts);
      const byTutor = new Map<string, Document[]>();
      for (const workload of workloads) {
        if (!byTutor.has(workload.tutorId)) byTutor.set(workload.tutorId, []);
        byTutor.get(workload.tutorId)!.push(workload);
      }
      return {
        batch,
        learners,
        classes: await classViews(schools, [batch], catalog.tutors, classes),
        saved: group.savedAssignment,
        tutorOptions: await Promise.all(
          tutorOptions.map(async (row) => ({
            id: row.id,
            name: row.fullName,
            busy: !(await slotsAvailable(schools, group, row.id, future, undefined, {
              tutor: row, assigned: byTutor.get(row.id) ?? [], conflict: busyTutors.has(row.id),
            })),
          })),
        ),
      };
    }),
  );
}
async function linkedCourse(db: Db, batchId: string, session?: ClientSession) {
  const offers = await db
    .collection("batch_course_assignments")
    .find({ batchId, status: { $in: ["ACTIVE", "DRAFT"] } }, { session })
    .limit(2)
    .toArray();
  return offers.length === 1 ? (offers[0]!.courseId as string) : "";
}
export async function lockClassSchedule(db: Db, session?: ClientSession) {
  await db
    .collection<{ _id: string }>("class_schedule_locks")
    .updateOne({ _id: "schedule" }, { $set: { revision: randomUUID() } }, { session, upsert: true });
}

export async function availableClassSlot(
  db: Db,
  batch: Document,
  row: Document,
  tutorId: string,
  slot: Document,
  session?: ClientSession,
  preview?: { tutor: Document | null; leaves: Document[]; legacy: Document[]; overlaps: Document[] },
) {
  if (preview ? preview.overlaps.some(c => c.startsAt < slot.endsAt && c.endsAt > slot.startsAt) :
    await clashes(
      db,
      [slot],
      { id: { $ne: row.id }, $and: [{ $or: [{ batchId: batch.id }, ...(tutorId ? [{ tutorId }] : [])] }] },
      session,
    )
  )
    return false;
  const day = indiaDay(new Date(slot.startsAt));
  const localTime = (value: Date) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: indiaZone, hour: "2-digit", minute: "2-digit" }).format(
      value,
    );
  const single = {
    dayOfWeek: weekdays[new Date(day).getUTCDay()],
    startTime: localTime(slot.startsAt),
    endTime: localTime(slot.endsAt),
    startDate: slot.startsAt,
    demoDayDate: slot.endsAt,
  };
  if(tutorId){
    const tutor=preview ? preview.tutor : await db.collection("tutors").findOne({id:tutorId,status:"ACTIVE"},{session});
    if(!tutor)return false;
    if(Array.isArray(tutor.availabilityWindows)&&!tutor.availabilityWindows.some((w:Document)=>
      w.day===(new Date(day).getUTCDay()+6)%7 && w.start<=single.startTime && w.end>=single.endTime))return false;
    const {adminDashboardDb}=await import("@backend/database/admin-dashboard");
    if(preview ? preview.leaves.some(l => l.startDate <= day && l.endDate >= day) : await adminDashboardDb(db).collection("admin_requests").findOne({tutorId,kind:"LEAVE",status:"APPROVED",startDate:{$lte:day},endDate:{$gte:day}},{session}))return false;
  }
  const legacy = preview ? preview.legacy : tutorId
    ? await db
        .collection("batches")
        .find(
          { id: { $ne: batch.id }, tutorId, status: { $in: openStatuses }, scheduleManaged: { $ne: true } },
          { session },
        )
        .toArray()
    : [];
  return !recurringClash(single, legacy);
}

async function schoolTransaction<T>(work: (db: Db, session: ClientSession) => Promise<T>) {
  const driver = database("schools");
  return driver.transaction(() =>
    driver.withDatabase((db, session) => {
      if (!session) return problem("Transactions required.", 503);
      return work(db, session);
    }),
  );
}

async function createBatch(input: z.infer<typeof create>, actor: string) {
  const start = indiaSlot(input.day, input.time);
  const finalEnd = new Date(+start + (input.weeks - 1) * 7 * dayMs + input.duration * 60000);
  // Preserve the original request even if the schedule is edited after creation.
  const creationKey = createHash("sha256").update(JSON.stringify([actor, Object.entries(input).sort()])).digest("hex");
  const result = await schoolTransaction(async (db, session) => {
    const batches = db.collection<{ _id: string } & Document>("batches");
    const existing = await batches.findOne({ id: input.id }, { session });
    if (existing) {
      if (existing.creationKey !== creationKey) return problem("Batch ID already used. Refresh before creating a different batch.");
      return { id: input.id };
    }
    if (
      (!input.draft && start <= new Date()) ||
      indiaDay(new Date(+start + input.duration * 60000)) !== input.day ||
      input.minimum > input.capacity
    ) return problem("Check the future start date, same-day end time and seat limits.");
    const school = await db.collection("schools")
      .findOne({ id: input.schoolId, status: "ACTIVE", ...visibleSchool }, { session });
    const course = await db.collection("courses").findOne({ id: input.courseId, status: "ACTIVE" }, { session });
    if (!school?.schoolUid || !course) return problem("Choose an active school and course.");
    if (input.capacity > school.labCapacity) return problem("Maximum seats exceed this school's capacity.");
    const gradeLevels = Array.from({ length: input.grade === 5 ? 3 : 4 }, (_, i) => i + input.grade).filter(
      (grade) =>
        course.targetGrades?.length
          ? course.targetGrades.includes(grade)
          : grade >= course.minGrade && grade <= course.maxGrade,
    );
    if (!gradeLevels.length) return problem("The course is unavailable for this grade group.");
    if (
      course.weeklyPlan?.length &&
      !course.weeklyPlan.some((lesson: Document) => lesson.week === input.level)
    )
      return problem("The selected level is unavailable.");
    const prefix = course.id
      .split("-")
      .map((word: string) => word.slice(0, 3))
      .join("-")
      .toUpperCase()
      .slice(0, 20);
    const code = prefix + "-" + input.id.slice(0, 8).toUpperCase();
    if (await batches.findOne({ batchCode: code }, { session, collation: { locale: "en", strength: 2 } }))
      return problem("Batch code already exists. Create a new batch with a fresh ID.");
    const now = new Date();
    await batches.insertOne(
      {
        _id: code,
        creationKey,
        id: input.id,
        batchCode: code,
        courseId: input.courseId,
        schoolId: input.schoolId,
        tutorId: "",
        gradeLevels,
        dayOfWeek: weekdays[new Date(input.day).getUTCDay()],
        startTime: input.time,
        endTime: new Intl.DateTimeFormat("en-GB", {
          timeZone: indiaZone,
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(+start + input.duration * 60000)),
        startDate: start,
        endsAt: finalEnd,
        level5Date: new Date(+start + Math.min(4, input.weeks - 1) * 7 * dayMs),
        demoDayDate: finalEnd,
        maxCapacity: input.capacity,
        confirmedStudentsCount: 0,
        minimum: input.minimum,
        level: input.level,
        weeks: input.weeks,
        duration: input.duration,
        parentVisible: input.visible,
        waitlist: input.waitlist,
        scheduleManaged: true,
        status: input.draft ? "DRAFT" : "UPCOMING",
        createdAt: now,
        createdBy: actor,
      },
      { session },
    );
    const key = input.id + ":" + input.courseId;
    await db.collection<{ _id: string } & Document>("batch_course_assignments").insertOne(
      {
        _id: key,
        id: key,
        batchId: input.id,
        courseId: input.courseId,
        status: "DRAFT",
      },
      { session },
    );
    const rows = Array.from({ length: input.weeks }, (_, index) => {
      const id = randomUUID();
      const startsAt = new Date(+start + index * 7 * dayMs);
      const lesson = course.weeklyPlan?.find((item: Document) => item.week === input.level + index);
      return {
        _id: id,
        id,
        batchId: input.id,
        courseId: input.courseId,
        tutorId: "",
        startsAt,
        endsAt: new Date(+startsAt + input.duration * 60000),
        timezone: indiaZone,
        title: String(lesson?.title || course.title + " · Class " + (index + 1)).slice(0, 120),
        weekNumber: Math.min(16, input.level + index),
        meetingUrl: "",
        provider: "",
        prepNotes: "",
        status: "SCHEDULED",
        revision: 1,
        hostUserId: actor,
        createdAt: now,
        updatedAt: now,
      };
    });
    await sessionRows(db).insertMany(rows, { session });
    await audit(db, session, actor, input.id, input.draft ? "BATCH_DRAFT_SAVED" : "BATCH_CREATED");
    return { id: input.id };
  });
  invalidateOverview();
  return { ...result, message: input.draft ? "Draft saved." : "Batch created." };
}

async function assignBatch(input: z.infer<typeof assign>, actor: string) {
  const { id } = input;
  const studentIds = [...new Set(input.studentIds)];
  if (input.draft)
    return schoolTransaction(async (db, session) => {
      await batchRecord(db, id, session);
      await db
        .collection("batches")
        .updateOne(
          { id },
          { $set: { savedAssignment: { tutorId: input.tutorId || null, studentIds } } },
          { session },
        );
      await audit(db, session, actor, id, "BATCH_ASSIGNMENT_SAVED");
      return { id, message: "Assignment saved for later." };
    });
  const schools = database("schools");
  const commerce = database("commerce");
  const group = await schools.withDatabase(async (db) => {
    const row = await batchRecord(db, id);
    row.courseId ||= await linkedCourse(db, id);
    return row;
  });
  if (
    !group.courseId ||
    group.status === "COMPLETED" ||
    (group.scheduleManaged && new Date(group.endsAt) < new Date())
  )
    return problem("Select an open batch with one linked course.");
  if (!input.tutorId && (!group.tutorId || group.status === "DRAFT")) return problem("Assign a tutor first.");
  if (studentIds.length) {
    const people = await schools.withDatabase((db) =>
      commerce.withDatabase((store) => candidates(db, store, group, "", studentIds)),
    );
    if (people.length !== studentIds.length || people.some((person) => person.conflict))
      return problem("Check each learner's grade, school, existing enrolments and timetable.");
  }
  let tutorSaved = false;
  if (input.tutorId && (input.tutorId !== group.tutorId || group.status === "DRAFT")) {
    await schoolTransaction(async (db, session) => {
      await lockClassSchedule(db, session);
      const row = await batchRecord(db, id, session);
      if (row.tutorId !== group.tutorId || row.status !== group.status)
        return problem("The batch changed. Refresh first.");
      const tutor = await db
        .collection("tutors")
        .findOne({ ...tutorsFilter, id: input.tutorId }, { session });
      if (!tutor) return problem("Select a verified active tutor.");
      const now = new Date();
      const sessions = sessionRows(db);
      if (
        await sessions.findOne(
          {
            batchId: id,
            $or: [
              { status: "ONGOING" },
              { status: "SCHEDULED", startsAt: { $lte: now }, endsAt: { $gt: now } },
            ],
          },
          { session },
        )
      )
        return problem("Wait for the current class to end before changing tutors.");
      const future = await sessions
        .find(
          { batchId: id, tutorId: row.tutorId || "", status: "SCHEDULED", startsAt: { $gt: now } },
          { session },
        )
        .toArray();
      if (tutor.grades?.length && row.gradeLevels?.some((grade: number) => !tutor.grades.includes(grade)))
        return problem("Tutor is not qualified for this grade group.");
      const offering = await db
        .collection("courses")
        .findOne({ id: group.courseId, status: "ACTIVE" }, { session });
      if (tutor.tracks?.length && offering && !tutor.tracks.includes(offering.trackName || offering.trackId))
        return problem("Approve a track exception from the Tutors module.");
      if (!(await slotsAvailable(db, row, tutor.id, future, session)))
        return problem("This tutor has a timetable conflict.");
      if (!(await db.collection("courses").findOne({ id: group.courseId, status: "ACTIVE" }, { session })))
        return problem("Course unavailable.");
      await sessions.updateMany(
        { id: { $in: future.map((classRow) => classRow.id) } },
        { $set: { tutorId: tutor.id, updatedAt: now }, $inc: { revision: 1 } },
        { session },
      );
      await db
        .collection("batches")
        .updateOne(
          { id },
          { $set: { tutorId: tutor.id, status: new Date(row.startDate) > now ? "UPCOMING" : "RUNNING" } },
          { session },
        );
      await db
        .collection("batch_course_assignments")
        .updateOne({ batchId: id, courseId: group.courseId }, { $set: { status: "ACTIVE" } }, { session });
      await audit(db, session, actor, id, "BATCH_TUTOR_ASSIGNED");
    });
    tutorSaved = true;
    invalidateOverview();
  }
  const event = randomUUID();
  let assigned: string[] = [];
  let waitlisted: string[] = [];
  try {
    if (studentIds.length) {
      ({ assigned, waitlisted } = await commerce.transaction(() =>
        commerce.withDatabase(async (db, session) => {
          if (!session) return problem("Transactions required.", 503);
          await db
            .collection<{ _id: string } & Document>("seat_reservation_locks")
            .updateOne(
              { id },
              { $set: { revision: event }, $setOnInsert: { _id: id } },
              { session, upsert: true },
            );
          for (const studentId of [...studentIds].sort()) {
            const key = createHash("sha256")
              .update(JSON.stringify([studentId, group.courseId]))
              .digest("hex");
            await db
              .collection<{ _id: string } & Document>("checkout_locks")
              .updateOne(
                { id: key },
                { $set: { revision: event }, $setOnInsert: { _id: key } },
                { session, upsert: true },
              );
            await db
              .collection<{ _id: string } & Document>("learner_action_locks")
              .updateOne(
                { id: studentId },
                { $set: { revision: event }, $setOnInsert: { _id: studentId } },
                { session, upsert: true },
              );
          }
          return schools.withDatabase(async (schoolDb) => {
            const current = await batchRecord(schoolDb, id);
            if (!openStatuses.includes(current.status) || !current.tutorId)
              return problem("Assign a tutor to an open batch first.");
            current.courseId = group.courseId;
            const people = await candidates(schoolDb, db, current, "", studentIds, session);
            const school = await schoolDb
              .collection("schools")
              .findOne({ id: current.schoolId, status: "ACTIVE" });
            if (
              !school?.schoolUid ||
              people.length !== studentIds.length ||
              people.some((person) => person.conflict)
            )
              return problem("Learner eligibility changed. Reload assignments.");
            const consumed = await db
              .collection("enrollments")
              .countDocuments({ ...rosterFilter(id), ...activeSeat() }, { session });
            const spaces = Math.max(0, current.maxCapacity - consumed);
            if (people.length > spaces && !current.waitlist)
              return problem("This batch does not have enough seats.");
            const course = await schoolDb
              .collection("courses")
              .findOne({ id: current.courseId, status: "ACTIVE" });
            if (!course) return problem("Course unavailable.");
            const seated = studentIds.slice(0, spaces),
              overflow = studentIds.slice(spaces);
            for (const studentId of seated) {
              const learner = people.find((person) => person.id === studentId)!;
              if (learner.existingEnrollmentId) {
                const updated = await db.collection("enrollments").updateOne(
                  {
                    id: learner.existingEnrollmentId,
                    studentId,
                    status: "ENROLLED",
                    courseId: current.courseId,
                    cohortBatchId: { $in: [null, ""] },
                    pause: null,
                  },
                  {
                    $set: {
                      cohortBatchId: id,
                      schoolUid: school.schoolUid,
                      batchAssignedAt: new Date(),
                      assignedBy: actor,
                    },
                  },
                  { session },
                );
                if (!updated.matchedCount) return problem("Learner enrolment changed. Reload assignments.");
                await db.collection("batch_waitlist").deleteOne({ batchId: id, studentId }, { session });
                continue;
              }
              const recordId = "enr_" + randomUUID();
              await db.collection<{ _id: string } & Document>("enrollments").insertOne(
                {
                  _id: recordId,
                  id: recordId,
                  studentId,
                  cohortBatchId: id,
                  schoolUid: school.schoolUid,
                  courseId: current.courseId,
                  status: "ENROLLED",
                  paymentPlan: "FULL",
                  accessSource: "ADMIN_ASSIGNMENT",
                  currentLevel: current.level || 1,
                  enrolledAt: new Date(),
                  assignedBy: actor,
                },
                { session },
              );
              const milestones = (course.weeklyPlan || []).map((lesson: Document) => ({
                id: "m_" + lesson.week,
                weekNumber: lesson.week,
                title: lesson.title,
                summary: lesson.subtitle || "",
                completed: false,
              }));
              const totalWeeks = milestones.length || current.weeks || 1;
              const totalEstimatedMinutes = totalWeeks * (current.duration || 90);
              const progressId = "prog_" + recordId;
              await db.collection<{ _id: string } & Document>("course_progress").insertOne(
                {
                  _id: progressId,
                  id: progressId,
                  enrollmentId: recordId,
                  studentId,
                  parentUserId: learner.parentUserId,
                  courseId: current.courseId,
                  courseTitle: course.title,
                  trackId: course.trackId || "general",
                  status: "ACTIVE",
                  currentWeek: current.level || 1,
                  totalWeeks,
                  frequencyPerWeek: 1,
                  frequencyLabel: "1 live class per week",
                  completedMinutes: 0,
                  totalEstimatedMinutes,
                  lengthLeftMinutes: totalEstimatedMinutes,
                  completionPercentage: 0,
                  milestones,
                  streakDays: 0,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
                { session },
              );
              await db.collection("batch_waitlist").deleteOne({ batchId: id, studentId }, { session });
            }
            for (const studentId of overflow) {
              await db.collection<{ _id: string } & Document>("batch_waitlist").updateOne(
                { _id: id + ":" + studentId },
                {
                  $setOnInsert: {
                    batchId: id,
                    studentId,
                    courseId: current.courseId,
                    actor,
                    createdAt: new Date(),
                  },
                },
                { session, upsert: true },
              );
            }
            await db.collection("learner_actions").insertOne(
              {
                id: event,
                kind: "batchAssignment",
                batchId: id,
                actor,
                assigned: seated,
                waitlisted: overflow,
                at: new Date(),
                notificationStatus: input.notify && seated.length ? "PENDING" : "SKIPPED",
              },
              { session },
            );
            return { assigned: seated, waitlisted: overflow };
          });
        }),
      ));
    }
  } catch (error) {
    if (tutorSaved && error instanceof DashboardError)
      return { id, partial: true, message: "Tutor saved. " + error.message };
    if (tutorSaved)
      return {
        id,
        partial: true,
        message:
          "Tutor saved. Learner assignment could not be confirmed. Refresh the roster before retrying.",
      };
    throw error;
  }
  await schools.withDatabase(async (db) => {
    const batches = db.collection("batches");
    await batches.updateOne({ id }, { $unset: { savedAssignment: "" } });
    if (!assigned.length) return;
    await commerce.withDatabase(store => reconcileSeats(db, store, id))
      .catch(() => console.warn("Seat refresh deferred to scheduled reconciliation"));
  });
  const deliveries = input.notify && assigned.length ? await notifyBatch(group, assigned, event) : "";
  invalidateOverview();
  return {
    id,
    message:
      [
        tutorSaved ? "Tutor assigned." : "",
        assigned.length ? assigned.length + " assigned." : "",
        waitlisted.length ? waitlisted.length + " waitlisted." : "",
        deliveries,
      ]
        .filter(Boolean)
        .join(" ") || "Assignments saved.",
  };
}

type Contact = { email?: string; phone?: string };
async function notify(contacts: Contact[], subject: string, message: string, whatsapp: boolean) {
  const escaped = message.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]!);
  const jobs = [];
  for (const email of new Set(contacts.map((row) => row.email).filter(Boolean))) {
    jobs.push(() =>
      notificationDispatcher.sendEmail({
        to: email!,
        subject,
        html: escaped.replaceAll("\n", "<br>"),
        text: message,
      }),
    );
  }
  if (whatsapp)
    for (const phone of new Set(contacts.map((row) => row.phone).filter(Boolean))) {
      jobs.push(() =>
        notificationDispatcher.sendWhatsApp({
          to: phone!,
          templateName: "class_schedule_update",
          fallbackText: message,
        }),
      );
    }
  let delivered = 0;
  for (let index = 0; index < jobs.length; index += 8) {
    const outcomes = await Promise.allSettled(jobs.slice(index, index + 8).map((send) => send()));
    delivered += outcomes.filter(
      (result) => result.status === "fulfilled" && result.value.metadata?.deliveredLive === true,
    ).length;
  }
  return { attempted: jobs.length, delivered };
}
async function parentContacts(db: Db, students: string[]) {
  const ids = await db.collection("students").distinct("parentUserId", { id: { $in: students } });
  return db
    .collection<Contact>("users")
    .find({ id: { $in: ids } }, { projection: { email: 1, phone: 1 } })
    .toArray();
}
const dashboardLink = () =>
  new URL("/learning", process.env.NEXT_PUBLIC_SITE_URL || "https://thinkova.ai").href;
async function notifyBatch(group: Document, students: string[], event: string) {
  return database("commerce").withDatabase(async (db) => {
    try {
      const result = await notify(
        await parentContacts(db, students),
        "Welcome to your Thinkova batch",
        "You have been assigned to " +
          group.batchCode +
          ". Open your learner dashboard for scheduled classes and the join link.\n" +
          dashboardLink(),
        false,
      );
      await db
        .collection("learner_actions")
        .updateOne({ id: event }, { $set: { notificationStatus: "ATTEMPTED", notifications: result } });
      return result.delivered + " welcome emails delivered.";
    } catch {
      return "Welcome email delivery could not be confirmed.";
    }
  });
}

async function changeSession(input: z.infer<typeof changeClass>, actor: string) {
  const { id } = input;
  const groupAndSession = await schoolTransaction(async (db, session) => {
    await lockClassSchedule(db, session);
    const classes = sessionRows(db);
    const row = await classes.findOne({ id }, { session });
    if (!row || row.revision !== input.revision || row.status !== "SCHEDULED")
      return problem("Only the current revision of a scheduled class can be changed.");
    const batch = await batchRecord(db, row.batchId, session);
    if (batch.status === "DRAFT") return problem("Publish the batch first.");
    const tutorId = input.tutorId || row.tutorId;
    const tutor = tutorId
      ? await db.collection<Contact>("tutors").findOne({ id: tutorId, ...tutorsFilter }, { session })
      : null;
    const previousTutor =
      input.notify && row.tutorId && row.tutorId !== tutorId
        ? await db.collection<Contact>("tutors").findOne({ id: row.tutorId }, { session })
        : null;
    const changes: Document = { updatedAt: new Date() };
    if (input.kind === "cancel") {
      changes.status = "CANCELLED";
    } else {
      if (!input.day || !input.time) return problem("Choose a date and time.", 400);
      const startsAt = indiaSlot(input.day, input.time);
      const endsAt = new Date(+startsAt + (+new Date(row.endsAt) - +new Date(row.startsAt)));
      if (startsAt <= new Date() || indiaDay(endsAt) !== input.day)
        return problem("Choose a future slot that ends on the same day.");
      if (tutorId && !tutor) return problem("Choose a verified active tutor.");
      if (!(await availableClassSlot(db, batch, row, tutorId, { startsAt, endsAt }, session)))
        return problem("The tutor or batch already has a class at this time.");
      Object.assign(changes, { startsAt, endsAt, tutorId, isSubstitution: tutorId !== batch.tutorId });
      if (input.meetingUrl) {
        const link = meetingLink(input.meetingUrl.trim(), process.env.CLASS_MEETING_ALLOWED_HOSTS);
        if (!link) return problem("Enter a supported HTTPS meeting link.", 400);
        Object.assign(changes, link);
      }
    }
    const event = randomUUID();
    await classes.updateOne(
      { id, revision: input.revision },
      { $set: changes, $inc: { revision: 1 } },
      { session },
    );
    await db
      .collection("batches")
      .updateOne({ id: batch.id }, { $inc: { scheduleRevision: 1 } }, { session });
    await db.collection("batch_class_changes").insertOne(
      {
        id: event,
        classId: id,
        actor,
        at: new Date(),
        kind: input.kind,
        previous: { startsAt: row.startsAt, endsAt: row.endsAt, tutorId: row.tutorId },
        revision: input.revision + 1,
        note: input.note,
        notificationStatus: input.notify ? "PENDING" : "SKIPPED",
      },
      { session },
    );
    await audit(db, session, actor, id, input.kind === "cancel" ? "CLASS_CANCELLED" : "CLASS_RESCHEDULED");
    return { batch, row, tutor, previousTutor, changes, event };
  });
  invalidateOverview();
  const { batch, row, tutor, previousTutor, changes, event } = groupAndSession;
  const title = input.kind === "cancel" ? "Class cancelled" : "Class rescheduled";
  if (!input.notify) return { id, message: title + "." };
  try {
    const recipients = await database("commerce").withDatabase(async (db) => {
      const terms = await db
        .collection("enrollments")
        .find({ cohortBatchId: batch.id, courseId: row.courseId, status: "ENROLLED" })
        .toArray();
      return parentContacts(
        db,
        terms.filter((term) => allowsLive({ pause: term.pause })).map((term) => term.studentId),
      );
    });
    const message = [
      title + " · " + batch.batchCode + " · " + row.title,
      changes.startsAt
        ? new Date(changes.startsAt).toLocaleString("en-IN", { timeZone: indiaZone }) + " IST"
        : "",
      input.note,
      dashboardLink(),
    ]
      .filter(Boolean)
      .join("\n");
    const result = await notify(
      [...recipients, ...(tutor ? [tutor] : []), ...(previousTutor ? [previousTutor] : [])],
      title,
      message,
      true,
    );
    await database("schools").withDatabase((db) =>
      db
        .collection("batch_class_changes")
        .updateOne({ id: event }, { $set: { notificationStatus: "ATTEMPTED", notifications: result } }),
    );
    return {
      id,
      message: title + ". " + result.delivered + " of " + result.attempted + " notifications delivered.",
    };
  } catch {
    return { id, message: title + ". Notification delivery could not be confirmed." };
  }
}

export async function writeBatches(actor: string, body: unknown) {
  const input = action.parse(body);
  if (input.kind === "create") return createBatch(input, actor);
  if (input.kind === "assign") return assignBatch(input, actor);
  return changeSession(input, actor);
}
