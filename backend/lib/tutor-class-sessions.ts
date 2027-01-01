import { availableClassSlot, lockClassSchedule } from "@backend/admin/batch-schedule";
import { closeEndedClasses } from "./class-completion";
import { closeGoogleMeet, createGoogleMeet, googleMeetConfigured } from "./google-meet";
import { isDashboardOrigin } from "@backend/lib/dashboard-origin";
import {allowsLive,allowsReplay} from "@backend/lib/enrolment-access";
import { publications } from "@backend/recordings/library";
import { writeWorkflow } from "@backend/database/admin-dashboard";
import { generatedSchool, generatedSchoolIds } from "./school-identity";
import { enqueueRecording, type RecordingEvent, type StoredRecording } from "@backend/recordings/store";
import { tutorDashboardDb as dashboard } from "@backend/database/tutor-dashboard";
import { addDays, indiaSlot, timeLabel } from "@shared/lib/admin-batches";
import { randomUUID } from "node:crypto";
import { dbManager } from "@backend/database/client";
import type { ClientSession, Db } from "mongodb";
import { NextRequest, NextResponse } from "next/server";
import type { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import type { IDatabaseDriver } from "@backend/database/drivers/interface";
import { dbRouter } from "@backend/database/router/db-router";
import type { CohortBatchEntity, CourseEntity, EnrollmentEntity, StudentEntity, TutorEntity } from "@backend/database/types";
import { getSessionFromRequest, type AuthSessionPayload } from "@backend/lib/auth-session";
import {
  classId, createClassInput, editClassInput, captureEventInput, meetingLink, stateTransitions,
  type ClassAssignment, type TutorClassSession, type TutorCaptureSummary,
} from "@shared/lib/class-session-schema";
import type { z } from "zod";

type StoredClass = Omit<TutorClassSession, "startsAt" | "endsAt"> & {
  googleMeetSpace?: string;
  googleMeetOpeningUntil?: Date;
  hostUserId?:string;
  isSubstitution?:boolean;
  _id: string;
  startsAt: Date;
  endsAt: Date;
  createdAt: Date;
  updatedAt: Date;
};
type ClassStorage = Pick<MongoDatabaseDriver, "withDatabase" | "transaction">;
type Attendance = {
  _id: string; classId: string; tutorId: string; batchId: string; courseId: string; studentId: string;
  linkOpenedAt?: Date; status?: "PRESENT" | "ABSENT"; markedBy?: string; markedAt?: Date;
};



function supportsClassStorage(driver: IDatabaseDriver): driver is IDatabaseDriver & ClassStorage {
  // The global router can be created by the proxy's bundle or by a route bundle.
  return driver.dialect === "mongodb"
    && "withDatabase" in driver && typeof driver.withDatabase === "function"
    && "transaction" in driver && typeof driver.transaction === "function";
}

class ClassError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function response(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function tutorClassRequest(
  req: NextRequest,
  action: (account: AuthSessionPayload, driver: ClassStorage) => Promise<Response>,
) {
  try {
    const origin = req.headers.get("origin");
    if (req.method !== "GET" && origin && !isDashboardOrigin(req)) {
      throw new ClassError(403, "Open the tutor dashboard to make this change.");
    }
    const account = await getSessionFromRequest(req);
    if (!account) throw new ClassError(401, "Sign in to manage classes.");
    if (account.role !== "TUTOR" && account.role !== "SUPER_ADMIN") throw new ClassError(403, "Tutor access required.");
    const driver = dbRouter.getDriverForDomain("schools");
    if (!supportsClassStorage(driver)) throw new ClassError(503, "Class scheduling requires MongoDB.");
    return await action(account, driver);
  } catch (error) {
    if (error instanceof ClassError) return response({ success: false, error: error.message }, error.status);
    console.error("[TutorClasses] Request failed", error instanceof Error ? error.name : "Unknown");
    return response({ success: false, error: "Class scheduling is temporarily unavailable." }, 503);
  }
}

async function readJson(req: NextRequest) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) {
    throw new ClassError(400, "Send a JSON request.");
  }
  try {
    if (!req.body) throw new ClassError(400, "Send valid JSON.");
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16384) {
        void reader.cancel().catch(() => undefined);
        throw new ClassError(413, "The request exceeds the size limit.");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof ClassError) throw error;
    throw new ClassError(400, "Send valid JSON.");
  }
}

async function tutorForAccount(db: Db, account: AuthSessionPayload, session?: ClientSession) {
  if (account.role === "SUPER_ADMIN") return null;
  const tutor = await db.collection<TutorEntity>("tutors").findOne({ userId: account.userId, status: "ACTIVE" }, { session });
  if (!tutor) throw new ClassError(403, "An administrator must link your active tutor profile to this account.");
  return tutor;
}

async function assignedBatch(db: Db, account: AuthSessionPayload, batchId: string, courseId: string, session?: ClientSession) {
  const tutor = await tutorForAccount(db, account, session);
  const batch = await db.collection<CohortBatchEntity>("batches").findOne({ id: batchId, schoolId: { $nin: await generatedSchoolIds(db, session) } }, { session });
  if (!batch || (tutor && batch.tutorId !== tutor.id && !await dashboard(db).collection("class_sessions").findOne({batchId,courseId,tutorId:tutor.id,isSubstitution:true},{session,projection:{_id:1}}))) throw new ClassError(404, "Assigned class scope unavailable.");
  const assignment = await db.collection("batch_course_assignments").findOne({ batchId, courseId, status: "ACTIVE" }, { session });
  const course = await db.collection<CourseEntity>("courses").findOne({ id: courseId, status: "ACTIVE" }, { session });
  if (!assignment || !course) throw new ClassError(404, "Assigned class scope unavailable.");
  if (!tutor && !await db.collection<TutorEntity>("tutors").findOne({ id: batch.tutorId, status: "ACTIVE" }, { session })) {
    throw new ClassError(409, "Assign an active tutor to this batch first.");
  }
  return batch;
}

function classView(row: StoredClass): TutorClassSession {
  return {
    id: row.id, batchId: row.batchId, courseId: row.courseId, tutorId: row.tutorId,
    hostName:row.hostName,startedAt:row.startedAt,completedAt:row.completedAt,
    title: row.title, weekNumber: row.weekNumber, prepNotes: row.prepNotes, meetingUrl: row.googleMeetClosing ? "" : row.meetingUrl,
    managedGoogleMeet: row.managedGoogleMeet, googleMeetClosing: row.googleMeetClosing,
    provider: row.provider, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(),
    timezone: row.timezone, status: row.status, revision: row.revision,
    scheduleUpdatedAt: row.updatedAt?.toISOString(),
  };
}

function schedule(fields: z.infer<typeof createClassInput> | Extract<z.infer<typeof editClassInput>, { action: "edit" }>) {
  if (fields.managedGoogleMeet && fields.meetingUrl) throw new ClassError(400, "Choose a managed Google Meet or enter a meeting link.");
  if (fields.managedGoogleMeet && !googleMeetConfigured()) throw new ClassError(503, "The Google Meet organizer is unavailable.");
  const link = fields.managedGoogleMeet ? { meetingUrl: "", provider: "Google Meet" } : meetingLink(fields.meetingUrl, process.env.CLASS_MEETING_ALLOWED_HOSTS);
  if (!link) throw new ClassError(400, "Enter a supported HTTPS meeting link.");
  const startsAt = new Date(fields.startsAt);
  const endsAt = new Date(fields.endsAt);
  if (!(endsAt > startsAt)) throw new ClassError(400, "Class end must be after its start.");
  return {
    title: fields.title, weekNumber: fields.weekNumber, prepNotes: fields.prepNotes,
    startsAt, endsAt, timezone: fields.timezone, ...link, managedGoogleMeet: Boolean(fields.managedGoogleMeet),
  };
}

function audit(db: Db, actorUserId: string, row: StoredClass, action: string, session?: ClientSession) {
  return writeWorkflow(db, {
    id: randomUUID(), action, actorUserId, targetId: row.id, revision: row.revision, occurredAt: new Date(),
  }, { session });
}

async function recordingCatalog(db: Db, courseId: string | null, batchId: string | null) {
  const sessions = dashboard(db).collection<StoredClass>("class_sessions");
  const filter = { status: "COMPLETED" as const, ...(courseId ? { courseId } : {}), ...(batchId ? { batchId } : {}) };
  const pairs = await sessions.aggregate<{ _id: { batchId: string; courseId: string; tutorId: string } }>([
    { $match: filter },
    { $group: { _id: { batchId: "$batchId", courseId: "$courseId", tutorId: "$tutorId" } } },
  ], { maxTimeMS: 8_000 }).toArray();
  const batchIds = [...new Set(pairs.map(row => row._id.batchId))];
  const courseIds = [...new Set(pairs.map(row => row._id.courseId))];
  const tutorIds = [...new Set(pairs.map(row => row._id.tutorId))];
  const [batches, links, courses, tutors, hidden] = await Promise.all([
    db.collection<CohortBatchEntity>("batches").find({ id: { $in: batchIds } }).toArray(),
    db.collection("batch_course_assignments").find({
      batchId: { $in: batchIds }, courseId: { $in: courseIds }, status: "ACTIVE",
    }).toArray(),
    db.collection<CourseEntity>("courses").find({ id: { $in: courseIds }, status: "ACTIVE" }).toArray(),
    db.collection<TutorEntity>("tutors").distinct("id", { id: { $in: tutorIds }, status: "ACTIVE" }),
    generatedSchoolIds(db),
  ]);
  const byBatch = new Map(batches.filter(batch => !hidden.includes(batch.schoolId)).map(batch => [batch.id, batch]));
  const titles = new Map(courses.map(course => [course.id, course.title]));
  const pairKey = (batch: string, course: string) => JSON.stringify([batch, course]);
  const active = new Set(links.map(link => pairKey(link.batchId, link.courseId)));
  const activeTutors = new Set(tutors);
  const assignments: ClassAssignment[] = pairs.flatMap(({ _id: pair }) => {
    const batch = byBatch.get(pair.batchId);
    const title = titles.get(pair.courseId);
    return batch && title && batch.tutorId === pair.tutorId && activeTutors.has(pair.tutorId)
      && active.has(pairKey(pair.batchId, pair.courseId))
      ? [{ batchId: batch.id, batchCode: batch.batchCode, courseId: pair.courseId, courseTitle: title }]
      : [];
  }).sort((a, b) => a.courseTitle.localeCompare(b.courseTitle) || a.batchCode.localeCompare(b.batchCode));
  const selected = courseId && batchId && assignments.some(row => row.courseId === courseId && row.batchId === batchId);
  const classes = selected ? await sessions.find({ ...filter, tutorId: byBatch.get(batchId!)!.tutorId })
    .sort({ startsAt: -1, _id: -1 }).limit(50).toArray() : [];
  return response({ success: true, assignments, classes: classes.map(row => classView(row)) });
}

export function listTutorClasses(req: NextRequest) {
  return tutorClassRequest(req, async (account, driver) => driver.withDatabase(async (db) => {
    const query = req.nextUrl.searchParams;
    const batchId = query.get("batchId");
    const courseId = query.get("courseId");
    if ((batchId && !classId.safeParse(batchId).success) || (courseId && !classId.safeParse(courseId).success)) {
      throw new ClassError(400, "Invalid class filters.");
    }
    if (query.get("view") === "recording") {
      if (account.role !== "SUPER_ADMIN") throw new ClassError(403, "Administrator access required.");
      return recordingCatalog(db, courseId, batchId);
    }
    if (account.role === "SUPER_ADMIN" && query.get("view") === "completed" && !batchId && !courseId) {
      const rows = await dashboard(db).collection<StoredClass>("class_sessions")
        .find({ status: "COMPLETED" })
        .sort({ startsAt: -1, _id: -1 })
        .limit(50)
        .toArray();
      return response({ success: true, classes: rows.map((row) => classView(row)), assignments: [], hasMore: false });
    }
    const [tutor, hiddenSchoolIds] = await Promise.all([
      tutorForAccount(db, account),
      generatedSchoolIds(db),
    ]);
    const activityWrite = tutor && !query.has("refresh") && !Number(query.get("offset"))
      ? dashboard(db).collection<{ _id: string }>("tutor_activity").updateOne(
          { _id: `${tutor.id}:${new Date().toISOString().slice(0, 10)}` },
          { $setOnInsert: { tutorId: tutor.id, day: new Date().toISOString().slice(0, 10) } },
          { upsert: true },
        ).catch(error => console.error("[TutorClasses] Activity write failed", error instanceof Error ? error.name : "Unknown"))
      : Promise.resolve();
    const substitutes = tutor ? await dashboard(db).collection("class_sessions").find({tutorId:tutor.id,isSubstitution:true},{projection:{batchId:1,courseId:1}}).toArray() : [];
    const batches = await db.collection<CohortBatchEntity>("batches")
      .find({ schoolId: { $nin: hiddenSchoolIds }, ...(tutor ? { $or:[{tutorId:tutor.id},{id:{$in:substitutes.map(row=>row.batchId)}}] } : {}), ...(batchId ? { id: batchId } : {}) })
      .project<Pick<CohortBatchEntity, "id" | "batchCode" | "tutorId">>({ id: 1, batchCode: 1, tutorId: 1 })
      .sort({ id: 1 }).limit(200).toArray();
    const byBatch = new Map(batches.map((batch) => [batch.id, batch]));
    const assigned = await db.collection<{ batchId: string; courseId: string; status: string }>("batch_course_assignments")
      .find({ batchId: { $in: [...byBatch.keys()] }, status: "ACTIVE", ...(courseId ? { courseId } : {}) })
      .limit(500).toArray();
    const courses = await db.collection<CourseEntity>("courses").find({
      id: { $in: [...new Set(assigned.map((item) => item.courseId))] }, status: "ACTIVE",
    }).project<Pick<CourseEntity, "id" | "title">>({ id: 1, title: 1 }).toArray();
    const byCourse = new Map(courses.map((course) => [course.id, course.title]));
    const assignments: ClassAssignment[] = assigned.flatMap((item) => {
      const batch = byBatch.get(item.batchId);
      const title = byCourse.get(item.courseId);
      return batch && title ? [{ batchId: item.batchId, courseId: item.courseId, batchCode: batch.batchCode, courseTitle: title }] : [];
    });
    const offset = Number(query.get("offset") || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new ClassError(400, "Invalid class page.");
    const scope = assignments.filter(item=>!tutor || byBatch.get(item.batchId)?.tutorId===tutor.id || substitutes.some(row=>row.batchId===item.batchId && row.courseId===item.courseId)).map((item) => ({
      batchId: item.batchId, courseId: item.courseId, ...(tutor ? {tutorId:tutor.id} : {}),
    }));
    const upcoming = query.get("view") === "upcoming";
    const completed = query.get("view") === "completed";
    const month = query.get("month");
    if (month && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new ClassError(400, "Invalid month.");
    const first = month + "-01";
    const window = month ? { $and: [{ $or: [
      { startsAt: { $gte: indiaSlot(addDays(first, -7)), $lt: indiaSlot(addDays(first, 39)) } },
      { status: "ONGOING" as const },
      ...(query.get("selected") ? [{ id: query.get("selected")! }] : []),
    ] }] } : {};
    if (scope.length && !offset) await closeEndedClasses(db, { $or: scope, ...window });
    const rows = scope.length ? await dashboard(db).collection<StoredClass>("class_sessions").find({
      $or: scope, ...window, ...(upcoming ? { status: { $in: ["SCHEDULED", "ONGOING"] }, endsAt: { $gt: new Date() } } : completed ? { status: "COMPLETED" } : {})
    }).sort({ startsAt: upcoming ? 1 : -1, _id: -1 }).skip(offset).limit(51).toArray() : [];
    const completedIds = rows.filter(row => row.status === "COMPLETED").map(row => row.id);
    const [publishedList, tutorTotals] = await Promise.all([
      completedIds.length
        ? dashboard(db).collection("tutor_recording_publications").distinct("classId", { classId: { $in: completedIds }, unpublishedAt: { $exists: false } })
        : Promise.resolve([]),
      account.role === "SUPER_ADMIN"
        ? Promise.all([
            db.collection("tutors").countDocuments({ status: "ACTIVE" }),
            dbRouter.count("users", { role: "TUTOR" }, "commerce"),
            dashboard(db).collection("tutor_activity").distinct("tutorId", {
              day: { $gte: new Date(Date.now() - 6 * 86400_000).toISOString().slice(0, 10) },
            }),
          ]).then(([activeProfiles, loginAccounts, activeIds]) => ({
            activeProfiles,
            loginAccounts,
            activeLastSevenDays: activeIds.length,
          }))
        : Promise.resolve(undefined),
      activityWrite,
    ]);
    const published = new Set(publishedList);
    return response({ success: true, assignments, classes: rows.slice(0, 50).map(row=>({...classView(row),published:published.has(row.id),...(tutor && {meetingUrl:""})})), hasMore: rows.length > 50, tutorTotals, googleMeetConfigured: account.role === "SUPER_ADMIN" && googleMeetConfigured() });
  }));
}

export function createTutorClass(req: NextRequest) {
  return tutorClassRequest(req, async (account, driver) => {
    if(account.role!=="SUPER_ADMIN") throw new ClassError(403,"Only administrators can manage classes and recordings.");
    const parsed = createClassInput.safeParse(await readJson(req));
    if (!parsed.success) throw new ClassError(400, "Check the class title, assignment, lesson, date and meeting link.");
    const { batchId, courseId } = parsed.data;
    const fields = schedule(parsed.data);
    const id = randomUUID();
    const row = await driver.transaction(() => driver.withDatabase(async (db, session) => {
      await lockClassSchedule(db,session);
      const batch = await assignedBatch(db, account, batchId, courseId, session);
      if(!await availableClassSlot(db,batch,{id},batch.tutorId,fields,session))
        throw new ClassError(409,"The tutor or batch is busy at that time.");
      const now = new Date();
      // Serialize schedule creation against a simultaneous batch transfer.
      const locked = await db.collection("batches").updateOne({ id: batchId, tutorId: batch.tutorId },
        { $inc: { scheduleRevision: 1 } }, { session });
      if (!locked.matchedCount) throw new ClassError(409, "Batch assignment changed.");
      const row: StoredClass = {
        _id: id, id, batchId, courseId, tutorId: batch.tutorId, ...fields, hostUserId:account.userId,hostName:account.fullName||account.username,
        status: "SCHEDULED", revision: 1, createdAt: now, updatedAt: now,
      };
      await dashboard(db).collection<StoredClass>("class_sessions").insertOne(row, { session });
      await audit(db, account.userId, row, "CLASS_CREATED", session);
      return row;
    }));
    return response({ success: true, class: classView(row) }, 201);
  });
}

async function getAssignedClass(db: Db, account: AuthSessionPayload, id: string, session?: ClientSession) {
  if (!classId.safeParse(id).success) throw new ClassError(404, "Class unavailable.");
  const row = await dashboard(db).collection<StoredClass>("class_sessions").findOne({ _id: id }, { session });
  if (!row) throw new ClassError(404, "Class unavailable.");
  const batch = await assignedBatch(db, account, row.batchId, row.courseId, session);
  const tutor = await tutorForAccount(db, account, session);
  if (tutor && tutor.id !== row.tutorId || batch.tutorId !== row.tutorId && !row.isSubstitution) throw new ClassError(404, "Class unavailable after tutor reassignment.");
  return row;
}

export function updateTutorClass(req: NextRequest, id: string) {
  return tutorClassRequest(req, async (account, driver) => {
    if(account.role!=="SUPER_ADMIN") throw new ClassError(403,"Only administrators can manage classes and recordings.");
    const parsed = editClassInput.safeParse(await readJson(req));
    if (!parsed.success) throw new ClassError(400, "Check the class details and revision.");
    const input = parsed.data;
    let opened: Awaited<ReturnType<typeof createGoogleMeet>> | undefined;
    let openingUntil: Date | undefined;
    let providerClosed = false;
    if (input.action === "status") {
      const current = await driver.withDatabase(db => getAssignedClass(db, account, id));
      if (current.managedGoogleMeet && current.revision === input.expectedRevision && stateTransitions[current.status].includes(input.status)) {
        if (input.status === "ONGOING" && Date.now() >= current.startsAt.getTime() - 600_000 && Date.now() < +current.endsAt) {
          openingUntil = new Date(Date.now() + 30_000);
          const claim = await driver.withDatabase(db => dashboard(db).collection<StoredClass>("class_sessions").updateOne({
            _id: id, revision: input.expectedRevision, status: "SCHEDULED",
            $or: [{ googleMeetOpeningUntil: { $exists: false } }, { googleMeetOpeningUntil: { $lte: new Date() } }],
          }, { $set: { googleMeetOpeningUntil: openingUntil } }));
          if (!claim.matchedCount) throw new ClassError(409, "Google Meet is already being opened. Refresh and retry.");
          try {
            opened = await createGoogleMeet();
          } catch {
            await driver.withDatabase(db => dashboard(db).collection<StoredClass>("class_sessions")
              .updateOne({ _id: id, googleMeetOpeningUntil: openingUntil }, { $unset: { googleMeetOpeningUntil: "" } }));
            throw new ClassError(503, "Google Meet could not be opened. Retry Start class.");
          }
        } else if (input.status !== "ONGOING" && current.status === "ONGOING") {
          const target = input.status;
          if (!current.googleMeetSpace) throw new ClassError(503, "This class has no managed Google Meet room.");
          const claim = await driver.withDatabase(db => dashboard(db).collection<StoredClass>("class_sessions").updateOne({
            _id: id, revision: input.expectedRevision, status: "ONGOING",
            $or: [{ googleMeetClosing: { $exists: false } }, { googleMeetClosing: target }],
          }, { $set: { googleMeetClosing: target } }));
          if (!claim.matchedCount) throw new ClassError(409, "Another class status change is in progress.");
          try {
            await closeGoogleMeet(current.googleMeetSpace);
            providerClosed = true;
          } catch {
            throw new ClassError(503, "ThinkOva joins are blocked. Google Meet closure is unconfirmed. Retry the class action.");
          }
        }
      }
    }
    const row = await driver.transaction(() => driver.withDatabase(async (db, session) => {
      await lockClassSchedule(db,session);
      const current = await getAssignedClass(db, account, id, session);
      if (current.revision !== input.expectedRevision) throw new ClassError(409, "This class changed. Refresh and try again.");
      if (input.action === "status" && !stateTransitions[current.status].includes(input.status)) {
        throw new ClassError(409, "That status change is unavailable.");
      }
      if (input.action === "edit" && current.status !== "SCHEDULED") {
        throw new ClassError(409, "Only a scheduled class can be edited.");
      }
      if (current.googleMeetOpeningUntil && current.googleMeetOpeningUntil > new Date() &&
          current.googleMeetOpeningUntil.getTime() !== openingUntil?.getTime())
        throw new ClassError(409, "Google Meet is already being opened. Refresh and retry.");
      if (opened && current.googleMeetOpeningUntil?.getTime() !== openingUntil?.getTime())
        throw new ClassError(409, "Google Meet opening changed. Refresh and retry.");
      if (current.googleMeetClosing && !providerClosed) throw new ClassError(409, "Retry the pending Google Meet closure.");
      if(input.action==="status" && input.status==="ONGOING" && !opened && !meetingLink(current.meetingUrl,process.env.CLASS_MEETING_ALLOWED_HOSTS)) throw new ClassError(409,"Add the meeting link before starting.");
      if(input.action==="status"&&input.status==="ONGOING"&&Date.now()<current.startsAt.getTime()-600000)throw new ClassError(409,"Open this class within ten minutes of its scheduled start.");
      if(input.action==="status" && input.status==="ONGOING" && new Date()>=current.endsAt) throw new ClassError(409,"Reschedule this expired class before starting.");
      const changes = input.action === "edit" ? schedule(input) : { status: input.status,
        ...(opened && { meetingUrl: opened.meetingUrl, googleMeetSpace: opened.name }),
        ...(input.status==="ONGOING"?{hostUserId:account.userId,hostName:account.fullName||account.username,startedAt:new Date().toISOString()}:
        input.status==="COMPLETED"?{completedAt:new Date().toISOString(),meetingUrl:""}:
        input.status==="CANCELLED"?{meetingUrl:""}:{}) };
      if(input.action==="edit"){
        const batch=await assignedBatch(db,account,current.batchId,current.courseId,session);
        if(!await availableClassSlot(db,batch,current,current.tutorId,changes,session))
          throw new ClassError(409,"The tutor or batch is busy at that time.");
      }
      const updated = await dashboard(db).collection<StoredClass>("class_sessions").findOneAndUpdate(
        { _id: id, revision: input.expectedRevision },
        { $set: { ...changes, updatedAt: new Date() }, $inc: { revision: 1 },
          $unset: { googleMeetOpeningUntil: "", googleMeetClosing: "" } },
        { session, returnDocument: "after" },
      );
      if (!updated) throw new ClassError(409, "This class changed. Refresh and try again.");
      await audit(db, account.userId, updated, input.action === "edit" ? "CLASS_UPDATED" : `CLASS_${input.status}`, session);
      return updated;
    }));
    return response({ success: true, class: classView(row) });
  });
}

export function listTutorCaptures(req: NextRequest, id: string) {
  return tutorClassRequest(req, async (account, driver) => driver.withDatabase(async db => {
    if(account.role!=="SUPER_ADMIN") throw new ClassError(403,"Only administrators can manage classes and recordings.");
    await getAssignedClass(db, account, id);
    const offset = Number(req.nextUrl.searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new ClassError(400, "Invalid recording page.");
    const rows = await dashboard(db).collection<StoredRecording>("class_recording_events")
      .find({ classId: id }, { projection: { eventId: 1, createdAt: 1, mimeType: 1, durationSeconds: 1, sizeBytes: 1, reportedAt: 1, attempts: 1 } })
      .sort({ createdAt: -1, _id: -1 }).skip(offset).limit(21).toArray();
    const recordings: TutorCaptureSummary[] = rows.slice(0, 20).map(row => ({
      eventId: row.eventId, createdAt: row.createdAt.toISOString(), mimeType: row.mimeType,
      durationSeconds: row.durationSeconds, sizeBytes: row.sizeBytes,
      delivery: row.reportedAt ? "delivered" : (row.attempts ?? 0) > 0 ? "retrying" : "queued",
    }));
    return response({ success: true, recordings, hasMore: rows.length > 20 });
  }));
}

export function tutorAttendance(req: NextRequest, id: string) {
  return tutorClassRequest(req, async (account, driver) => driver.withDatabase(async db => {
    const row = await getAssignedClass(db, account, id);
    const entries = dashboard(db).collection<Attendance>("class_attendance");
    const scope = { classId: id, tutorId: row.tutorId, batchId: row.batchId, courseId: row.courseId };
    const enrollments = await dbRouter.find<EnrollmentEntity>("enrollments", {
      cohortBatchId: row.batchId, courseId: row.courseId, status: "ENROLLED",
    }, undefined, "commerce");
    const studentIds = [...new Set(enrollments.filter(allowsLive).map(item => item.studentId))];
    if (req.method === "PATCH") {
      const body = await readJson(req) as { studentId?: unknown; status?: unknown } | null;
      if (typeof body?.studentId !== "string" || !studentIds.includes(body.studentId)) throw new ClassError(404, "Enrolled student unavailable.");
      if (body.status !== "PRESENT" && body.status !== "ABSENT") throw new ClassError(400, "Choose present or absent.");
      if (row.status !== "ONGOING" && row.status !== "COMPLETED") throw new ClassError(409, "Start or complete the class before marking attendance.");
      await entries.updateOne({ _id: JSON.stringify([id, body.studentId]) }, {
        $setOnInsert: { ...scope, studentId: body.studentId },
        $set: { status: body.status, markedAt: new Date(), markedBy: account.userId },
      }, { upsert: true });
      return response({ success: true });
    }
    const [attendance, students, recordings] = await Promise.all([
      entries.find(scope).project<Pick<Attendance, "studentId" | "status" | "linkOpenedAt">>({ studentId: 1, status: 1, linkOpenedAt: 1 }).toArray(),
      studentIds.length ? dbRouter.find<StudentEntity>("students", { id: { $in: studentIds } }, undefined, "commerce") : [],
      dashboard(db).collection("class_recording_events").countDocuments({ classId: id }),
    ]);
    const byStudent = new Map(attendance.map(item => [item.studentId, item]));
    const names = new Map(students.map(item => [item.id, item.fullName]));
    return response({
      success: true, registered: studentIds.length, linkOpened: attendance.filter(item => item.linkOpenedAt).length,
      present: attendance.filter(item => item.status === "PRESENT").length, recordings,
      students: studentIds.map(studentId => ({
        studentId, name: names.get(studentId) ?? "Learner",
        openedLink: Boolean(byStudent.get(studentId)?.linkOpenedAt), status: byStudent.get(studentId)?.status,
      })),
    });
  }));
}

export async function studentLiveClasses(req: NextRequest) {
  try {
    const account = await getSessionFromRequest(req);
    if (!account) throw new ClassError(401, "Sign in to see your live classes.");
    const origin = req.headers.get("origin");
    if (req.method === "POST" && origin && !isDashboardOrigin(req)) throw new ClassError(403, "Open the learning dashboard to join.");
    const body = req.method === "POST" ? await readJson(req) as { studentId?: unknown; classId?: unknown } | null : null;
    const studentId = body?.studentId ?? req.nextUrl.searchParams.get("studentId");
    if (typeof studentId !== "string" || !classId.safeParse(studentId).success) throw new ClassError(400, "Choose a student.");
    const student = await dbManager.commerce.getStudentById(studentId);
    if (!student || account.role !== "PARENT" || student.parentUserId !== account.userId) throw new ClassError(404, "Student unavailable.");
    const driver = dbRouter.getDriverForDomain("schools");
    if (!supportsClassStorage(driver)) throw new ClassError(503, "Live classes require MongoDB.");
    const enrollments = (await dbManager.commerce.getEnrollmentsByStudentId(studentId)).filter(item => item.status === "ENROLLED" && item.courseId);
    return await driver.withDatabase(async db => {
      const now = new Date();
      const classes = dashboard(db).collection<StoredClass>("class_sessions");
      const replayScope=enrollments.filter(allowsReplay).map(item=>({batchId:item.cohortBatchId,courseId:item.courseId!}));
      const scope = enrollments.filter(allowsLive).map(item => ({ batchId: item.cohortBatchId, courseId: item.courseId! }));
      if (req.method === "GET") {
        const month = req.nextUrl.searchParams.get("month");
        if (month !== null) {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ClassError(400, "Choose a calendar month.");
          if (!scope.length) return response({ success: true, classes: [] });
          const first = month + "-01";
          const next = addDays(first, 32).slice(0, 7) + "-01";
          const rows = await classes.find({
            startsAt: { $gte: indiaSlot(first), $lt: indiaSlot(next) },
            status: { $in: ["SCHEDULED", "ONGOING", "COMPLETED"] },
            $or: enrollments.filter(allowsLive).map(item => ({
              batchId: item.cohortBatchId, courseId: item.courseId!,
              ...(item.enrolledAt && { endsAt: { $gte: new Date(item.enrolledAt) } }),
            })),
          }).sort({ startsAt: 1, id: 1 }).limit(201).toArray();
          const visibleRows = rows.slice(0, 200).filter(row => row.status === "COMPLETED" || (!row.googleMeetClosing && row.endsAt > now));
          const assigned = await activeAssignments(db, visibleRows.filter(row => row.status !== "COMPLETED"));
          const visible = visibleRows.map(row => {
            if (row.status !== "COMPLETED" && !assigned(row)) return null;
            const { id, title, startsAt, endsAt, status } = row;
            return { id, title, startsAt, endsAt, status };
          });
          return response({ success: true, classes: visible.filter(Boolean), truncated: rows.length > 200 });
        }
        const loadReplays = () => replayScope.length ? publications(db).find({ unpublishedAt: { $exists: false }, $or: replayScope.flatMap(e => [
          ...(e.batchId ? [{ courseId: e.courseId, batchId: e.batchId }] : []), { courseId: e.courseId, batchId: { $exists: false } },
        ]) }, { projection: { title: 1, videoUrl: 1, courseTitle: 1, weekNumber: 1 } }).sort({ publishedAt: -1 }).limit(50).toArray() : Promise.resolve([]);
        if (req.nextUrl.searchParams.get("recordings") === "1") return response({ success: true, replays: await loadReplays() });
        // Active-only reads already exclude ended sessions. History and the
        // completion job still finalize ended records when needed.
        if (scope.length && req.nextUrl.searchParams.get("activeOnly") !== "1" &&
            !req.nextUrl.pathname.endsWith("/live-classes")) await closeEndedClasses(db, { $or: scope }, now);
        const { rows, assigned } = await upcomingPage(db, scope, now);
        const eligible = rows.map(row => row.endsAt > now && assigned(row) ? {
          id: row.id, weekNumber:row.weekNumber,status:row.status, hostName:row.hostName, title: row.title, startsAt: row.startsAt, endsAt: row.endsAt, timezone: row.timezone, provider: row.provider,
        } : null);
        const sessions=eligible.filter(item=>item!==null);
        if(req.nextUrl.pathname.endsWith("/live-classes")){
          const upcomingSchedule=sessions.map(c=>({
            id:c.id,title:c.title,levelNumber:c.weekNumber,
            dateDisplay:c.startsAt.toLocaleDateString("en-IN",{weekday:"short",day:"numeric",month:"short",timeZone:c.timezone}),
            timeDisplay:c.startsAt.toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit",timeZone:c.timezone}),
            status:c.status==="ONGOING"?"LIVE_NOW":"UPCOMING",hostName:c.hostName||"Administrator"
          }));
          return response({success:true,studentId,isEnrolled:!!scope.length,nextLiveClass:upcomingSchedule[0]??null,upcomingSchedule});
        }
        if (req.nextUrl.searchParams.get("activeOnly") === "1") {
          return response({ success: true, classes: sessions });
        }
        const historyScope = enrollments.filter(allowsLive).map(item => ({
          batchId: item.cohortBatchId, courseId: item.courseId!,
          ...(item.enrolledAt && { endsAt: { $gte: new Date(item.enrolledAt) } }),
        }));
        const [replays, completedClasses] = await Promise.all([
          loadReplays(),
          historyScope.length ? classes.find({
            $or: historyScope, status: "COMPLETED",
          }, { projection: { _id: 0, id: 1, title: 1, weekNumber: 1, startsAt: 1, endsAt: 1, timezone: 1, status: 1 } })
            .sort({ endsAt: -1 }).limit(25).toArray() : Promise.resolve([]),
        ]);
        return response({ success: true, classes: sessions, completedClasses, replays });
      }
      if (typeof body?.classId !== "string" || !classId.safeParse(body.classId).success || !scope.length) throw new ClassError(404, "Class unavailable.");
      const row = await classes.findOne({ _id: body.classId, $or: scope, status: { $in: ["SCHEDULED", "ONGOING"] }, googleMeetClosing: { $exists: false } });
      if (!row || !await hasActiveClassAssignment(db, row)) throw new ClassError(404, "Class unavailable.");
      if(row.status!=="ONGOING")throw new ClassError(409,"Waiting for the administrator to start class.");
      if (now.getTime() < row.startsAt.getTime() - 600_000 || now >= row.endsAt) throw new ClassError(409, "Joining opens ten minutes before class and closes at the scheduled end.");
      const link = meetingLink(row.meetingUrl, process.env.CLASS_MEETING_ALLOWED_HOSTS);
      if (!link) throw new ClassError(409, "The meeting link is unavailable.");
      await dashboard(db).collection<Attendance>("class_attendance").updateOne(
        { _id: JSON.stringify([row.id, studentId]) },
        { $setOnInsert: { classId: row.id, tutorId: row.tutorId, batchId: row.batchId, courseId: row.courseId, studentId },
          $min: { linkOpenedAt: now } },
        { upsert: true },
      );
      return response({ success: true, joinUrl: link.meetingUrl });
    });
  } catch (error) {
    if (error instanceof ClassError) return response({ success: false, error: error.message }, error.status);
    console.error("[StudentLiveClasses] Request failed", error instanceof Error ? error.name : "Unknown");
    return response({ success: false, error: "Live classes are temporarily unavailable." }, 503);
  }
}

// Share only the outstanding read of a common timetable. Student ownership,
// current entitlement and meeting admission remain per-request checks.
const listings = new WeakMap<Db, Map<string, ReturnType<typeof readUpcoming>>>();
type UpcomingScope = { batchId?: string; courseId: string };
async function readUpcoming(db: Db, scope: UpcomingScope[], now: Date) {
  const rows = scope.length ? await dashboard(db).collection<StoredClass>("class_sessions").find({
    $or: scope, status: { $in: ["SCHEDULED", "ONGOING"] }, endsAt: { $gt: now }, googleMeetClosing: { $exists: false },
  }, { projection: { _id: 0, id: 1, weekNumber: 1, status: 1, hostName: 1, title: 1, startsAt: 1,
    endsAt: 1, timezone: 1, provider: 1, batchId: 1, courseId: 1, tutorId: 1, isSubstitution: 1 } })
    .sort({ startsAt: 1, id: 1 }).limit(25).toArray() : [];
  return { rows, assigned: await activeAssignments(db, rows) };
}

async function upcomingPage(db: Db, scope: UpcomingScope[], now: Date) {
  let pending = listings.get(db);
  if (!pending) { pending = new Map(); listings.set(db, pending); }
  const key = JSON.stringify(scope);
  const active = pending.get(key);
  if (active) return active;
  const page = readUpcoming(db, scope, now);
  pending.set(key, page);
  try { return await page; }
  finally { pending.delete(key); }
}

// Five reads per page regardless of class count. Never combine independent
// course and batch membership without checking the exact assignment pair.
async function activeAssignments(db: Db, rows: StoredClass[]) {
  if (!rows.length) return () => false;
  const batchIds = [...new Set(rows.map(r => r.batchId))];
  const courseIds = [...new Set(rows.map(r => r.courseId))];
  const [batches, tutors, courses, links] = await Promise.all([
    db.collection("batches").find({ id: { $in: batchIds } }, { projection: { id: 1, tutorId: 1, schoolId: 1 } }).toArray(),
    db.collection("tutors").distinct("id", { id: { $in: [...new Set(rows.map(r => r.tutorId))] }, status: "ACTIVE" }),
    db.collection("courses").distinct("id", { id: { $in: courseIds }, status: "ACTIVE" }),
    db.collection("batch_course_assignments").find({ batchId: { $in: batchIds }, courseId: { $in: courseIds }, status: "ACTIVE" },
      { projection: { batchId: 1, courseId: 1 } }).toArray(),
  ]);
  const schools = await db.collection("schools").find({ id: { $in: [...new Set(batches.map(b => b.schoolId).filter(Boolean))] } }).toArray();
  const denied = new Set(schools.filter(s => s.status !== "ACTIVE" || generatedSchool(s)).map(s => s.id));
  const byId = new Map(batches.map(b => [b.id, b]));
  const pairs = new Set(links.map(l => JSON.stringify([l.batchId, l.courseId])));
  return (row: StoredClass) => {
    const batch = byId.get(row.batchId);
    return !!batch && !denied.has(batch.schoolId) && (row.isSubstitution || batch.tutorId === row.tutorId)
      && tutors.includes(row.tutorId) && courses.includes(row.courseId) && pairs.has(JSON.stringify([row.batchId, row.courseId]));
  };
}

async function hasActiveClassAssignment(db: Db, row: StoredClass) {
  const [batch, tutor, course, assignment] = await Promise.all([
    db.collection("batches").findOne({ id: row.batchId, ...(row.isSubstitution ? {} : { tutorId: row.tutorId }) }),
    db.collection("tutors").findOne({ id: row.tutorId, status: "ACTIVE" }),
    db.collection("courses").findOne({ id: row.courseId, status: "ACTIVE" }),
    db.collection("batch_course_assignments").findOne({ batchId: row.batchId, courseId: row.courseId, status: "ACTIVE" }),
  ]);
  if (!batch || !tutor || !course || !assignment) return false;
  if (!batch.schoolId) return true;
  const school = await db.collection("schools").findOne({ id: batch.schoolId });
  return !school || (school.status === "ACTIVE" && !generatedSchool(school));
}

export type ScheduledReminderInfo = {
  id: string;
  title: string;
  tutorId: string;
  weekNumber: number;
  time: string;
};

export async function scheduledClassRemindersBatch(
  pairs: Array<{ batchId: string; courseId: string }>,
  day: string,
): Promise<Map<string, ScheduledReminderInfo | null>> {
  const unique = new Map<string, { batchId: string; courseId: string }>();
  for (const item of pairs) {
    if (item.batchId && item.courseId) {
      unique.set(JSON.stringify([item.batchId, item.courseId]), item);
    }
  }
  const results = new Map<string, ScheduledReminderInfo | null>();
  for (const key of unique.keys()) results.set(key, null);
  if (!unique.size) return results;

  const driver = dbRouter.getDriverForDomain("schools");
  if (!supportsClassStorage(driver)) return results;

  return driver.withDatabase(async (db) => {
    const now = new Date();
    const rows = await dashboard(db)
      .collection<StoredClass>("class_sessions")
      .find({
        $or: [...unique.values()].map((item) => ({ batchId: item.batchId, courseId: item.courseId })),
        status: { $in: ["SCHEDULED", "ONGOING"] },
        startsAt: { $gte: indiaSlot(day), $lt: indiaSlot(addDays(day, 1)) },
        endsAt: { $gt: now },
      })
      .sort({ startsAt: 1 })
      .toArray();
    if (!rows.length) return results;

    const assigned = await activeAssignments(db, rows);
    for (const row of rows) {
      const key = JSON.stringify([row.batchId, row.courseId]);
      if (results.get(key) !== null) continue;
      if (!assigned(row)) continue;
      results.set(key, {
        id: row.id,
        title: row.title,
        tutorId: row.tutorId,
        weekNumber: row.weekNumber,
        time: timeLabel(row.startsAt) + " – " + timeLabel(row.endsAt) + " IST",
      });
    }
    return results;
  });
}

export async function scheduledClassReminder(batchId:string,courseId:string,day:string) {
  const batchMap = await scheduledClassRemindersBatch([{ batchId, courseId }], day);
  return batchMap.get(JSON.stringify([batchId, courseId])) ?? null;
}

export async function nextAssignedSession(batchId: string, courseId: string) {
  const driver = dbRouter.getDriverForDomain("schools");
  if (!supportsClassStorage(driver)) return null;
  return driver.withDatabase(async db => {
    const next = await dashboard(db).collection<StoredClass>("class_sessions").findOne({
      batchId, courseId, status: { $in: ["SCHEDULED", "ONGOING"] }, endsAt: { $gte: new Date() },
    }, { sort: { startsAt: 1 } });
    if (!next || !await hasActiveClassAssignment(db, next)) return null;
    const tutor = await db.collection("tutors").findOne({ id: next.tutorId }, { projection: { fullName: 1 } });
    return { time: next.startsAt.toISOString(), tutor: tutor?.fullName ?? null, topic: next.title };
  });
}

export function reportTutorCapture(req: NextRequest, id: string) {
  return tutorClassRequest(req, async (account, driver) => {
    if(account.role!=="SUPER_ADMIN") throw new ClassError(403,"Only administrators can manage classes and recordings.");
    const parsed = captureEventInput.safeParse(await readJson(req));
    if (!parsed.success) throw new ClassError(400, "Invalid recording metadata.");
    const event: RecordingEvent = { ...parsed.data, classId: id, kind: "recording.completed" };
    const state = await driver.withDatabase(async (db) => {
      await getAssignedClass(db, account, id);
      return enqueueRecording(dashboard(db), event, account.userId);
    });
    if (state === "conflict") throw new ClassError(409, "Recording event ID is already in use.");
    return response({ success: true, automation: state });
  });
}

export function joinTutorClass(req:NextRequest,id:string){
 return tutorClassRequest(req,async(account,driver)=>driver.withDatabase(async db=>{
  const row=await getAssignedClass(db,account,id);
  if(!await hasActiveClassAssignment(db,row))throw new ClassError(403,"Class unavailable.");
  if(row.status!=="ONGOING"||row.googleMeetClosing||Date.now()<row.startsAt.getTime()-600000||Date.now()>=row.endsAt.getTime())
    throw new ClassError(409,"The host has not opened this class or the session has ended.");
  const link=meetingLink(row.meetingUrl,process.env.CLASS_MEETING_ALLOWED_HOSTS);
  if(!link)throw new ClassError(409,"Meeting unavailable.");
  return response({success:true,joinUrl:link.meetingUrl});
 }));
}
