import { availableClassSlot, lockClassSchedule } from "./batch-schedule";
import { indiaSlot } from "@shared/lib/admin-batches";
import { indiaDay } from "@shared/lib/admin-learners";
import {queue,decide} from "./builder";
import { adminDashboardDb, writeWorkflow } from "@backend/database/admin-dashboard";
import { generatedSchoolIds, visibleSchool } from "@backend/lib/school-identity";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { registerSchool, registrationCode } from "@backend/lib/school-registry";
import { randomUUID } from "node:crypto";
import type { ClientSession, Db } from "mongodb";
import { z } from "zod";
import { content as builderContent } from "@shared/lib/course-builder";
import { PreSchemaValidator } from "@backend/database/schema/validator";
import { enrollmentPricing, formatEnrollmentAmount } from "@shared/lib/enrollment-pricing";
import { database, DashboardError } from "./access";
import { invalidateOverview, listResource } from "./queries";

const id = z.string().trim().regex(/^[\w-]{1,100}$/);
const label = z.string().trim().min(1).max(140);
const note = z.string().trim().min(1).max(1500);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const grade = z.number().int().min(1).max(12);
const price = z.number().int().positive().max(1000000).refine(value => enrollmentPricing(value).second > 0);
const course = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/), title: label, trackId: id,
  summary: note, whatTheyBuild: note, price, minGrade: grade, maxGrade: grade,
  weeks: z.number().int().min(1).max(52),
}).strict().refine(data => data.minGrade <= data.maxGrade);
const submission = z.union([
  z.object({ kind: z.literal("LEAVE"), startDate: z.string().date(), endDate: z.string().date(), reason: note })
    .strict().refine(data => data.startDate <= data.endDate),
  z.object({ kind: z.literal("COURSE"), course }).strict(),
  z.object({ kind: z.literal("RESCHEDULE"), classId: id, requestedDay: z.string().date(), requestedTime: time, reason: note }).strict(),
]);

function pricing(value: number) {
  const parts = enrollmentPricing(value);
  return { price: value, priceFormatted: formatEnrollmentAmount(value),
    firstPartFormatted: formatEnrollmentAmount(parts.first), secondPartFormatted: formatEnrollmentAmount(parts.second),
    twoPartsPriceFormatted: formatEnrollmentAmount(parts.total) };
}

async function createCourse(db: Db, session: ClientSession, input: z.infer<typeof course>) {
  const track = await db.collection("tracks").findOne({ id: input.trackId, status: "ACTIVE" }, { session });
  if (!track) throw new DashboardError(409, "An active track is required.");
  if (await db.collection("courses").findOne({ id: input.id }, { session })) {
    throw new DashboardError(409, "Course ID already exists.");
  }
  const courseRow = PreSchemaValidator.normalizeCourse({
    ...input, ...pricing(input.price), trackName: track.name, duration: input.weeks + " weeks",
    weeklyPlan: Array.from({ length: input.weeks }, (_, i) => ({
      week: i + 1, title: input.title + " · Week " + (i + 1), subtitle: "",
    })),
  });
  await db.collection<{ _id: string }>("courses").insertOne({ ...courseRow, _id: input.id }, { session });
  await db.collection<{ courseIds: string[] }>("tracks").updateOne({ _id: track._id },
    { $addToSet: { courseIds: input.id } }, { session });
  return input.id;
}

async function change(actorUserId: string, action: string, perform: (db: Db, session: ClientSession) => Promise<string>) {
  const driver = database("schools");
  const changed = await driver.transaction(() => driver.withDatabase(async (db, session) => {
    if (!session) throw new DashboardError(503, "Transactions required.");
    const targetId = await perform(db, session);
    await writeWorkflow(db, { id: randomUUID(), action, actorUserId, targetId,
      occurredAt: new Date() }, { session });
    return { success: true, id: targetId };
  }));
  invalidateOverview();
  return changed;
}

async function tutorId(db: Db, userId: string, session?: ClientSession) {
  const profile = await db.collection("tutors").findOne({ userId, status: "ACTIVE" }, { session });
  if (!profile?.id) throw new DashboardError(403, "An active linked tutor profile is required.");
  return profile.id as string;
}

export async function tutorRequests(userId: string, params: URLSearchParams) {
  const owner = await database("schools").withDatabase(db => tutorId(db, userId));
  return listResource("requests", params, owner);
}

export function submitRequest(userId: string, body: unknown) {
  if((body as {kind?:string})?.kind==="BUILDER")return change(userId,"COURSE_REQUESTED",async(db,s)=>queue(db,s,await tutorId(db,userId,s),body));
  const input = submission.parse(body);
  return change(userId, input.kind + "_REQUESTED", async (db, session) => {
    const owner = await tutorId(db, userId, session);
    const requestId = randomUUID();
    if (input.kind === "RESCHEDULE") {
      const classes = tutorDashboardDb(db).collection("class_sessions");
      const row = await classes.findOne({ id: input.classId }, { session });
      if (!row || row.tutorId !== owner || row.status !== "SCHEDULED") {
        throw new DashboardError(404, "Only an assigned scheduled class can be rescheduled.");
      }
      const batch = await db.collection("batches").findOne({ id: row.batchId }, { session });
      if (!batch || batch.status === "DRAFT") {
        throw new DashboardError(409, "Class batch is unavailable.");
      }
      const startsAt = indiaSlot(input.requestedDay, input.requestedTime);
      const endsAt = new Date(+startsAt + (+new Date(row.endsAt) - +new Date(row.startsAt)));
      if (startsAt <= new Date() || indiaDay(endsAt) !== input.requestedDay) {
        throw new DashboardError(409, "Choose a future slot that ends on the same day.");
      }
      if (await adminDashboardDb(db).collection("admin_requests").findOne(
        { kind: "RESCHEDULE", classId: row.id, status: "PENDING" },
        { session },
      )) {
        throw new DashboardError(409, "A reschedule request is already pending for this class.");
      }
      if (!(await availableClassSlot(db, batch, row, owner, { startsAt, endsAt }, session))) {
        throw new DashboardError(409, "The tutor or batch already has a class at this time.");
      }
      await adminDashboardDb(db).collection("admin_requests").insertOne({
        id: requestId,
        kind: "RESCHEDULE",
        tutorId: owner,
        classId: row.id,
        batchId: row.batchId,
        courseId: row.courseId,
        classTitle: row.title,
        currentStartsAt: row.startsAt,
        currentEndsAt: row.endsAt,
        requestedDay: input.requestedDay,
        requestedTime: input.requestedTime,
        requestedStartsAt: startsAt,
        requestedEndsAt: endsAt,
        reason: input.reason,
        status: "PENDING",
        createdAt: new Date(),
      }, { session });
      return requestId;
    }
    await adminDashboardDb(db).collection("admin_requests").insertOne({ ...input, id: requestId, tutorId: owner,
      status: "PENDING", createdAt: new Date() }, { session });
    return requestId;
  });
}

const batch = z.object({
  schoolId: id, tutorId: id, batchCode: id, gradeLevels: z.array(grade).min(1).max(12),
  dayOfWeek: z.enum(["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]),
  startTime: time, endTime: time, maxCapacity: z.number().int().positive().max(1000),
  startDate: z.string().date(), level5Date: z.string().date(), demoDayDate: z.string().date(),
}).strict().refine(b => b.startTime < b.endTime && b.startDate <= b.level5Date && b.level5Date <= b.demoDayDate);

export async function createResource(name: string, actor: string, body: unknown, key?: string | null) {
  if (name === "schools") {
    const { registrationKey, leadId, ...input } = z.object({ leadId: id.optional(), registrationKey: registrationCode.optional(), officialName: label, city: label, state: label, board: z.enum(["CBSE","ICSE","STATE","IB"]),
      labCapacity: z.number().int().positive().max(10000), partnerCommissionPct: z.number().min(0).max(100).default(0),
      coordinatorName: label.optional(), coordinatorEmail: z.string().email().optional(), coordinatorPhone: label.optional(),
    }).strict().parse(body);
    return registerSchool(input, actor, key, registrationKey, leadId);
  }
  if (name === "tutors") {
    const input = z.object({ userId: id, fullName: label, phone: label }).strict().parse(body);
    const user = await database("commerce").withDatabase(db => db.collection("users").findOne(
      { id: input.userId, role: "TUTOR" }, { projection: { email: 1 } }));
    if (!user?.email) throw new DashboardError(409, "A tutor login is required.");
    return change(actor, "TUTOR_LINKED", async (db, session) => {
      const profiles = db.collection("tutors");
      const existing = await profiles.findOne({ $or: [{ userId: input.userId }, { email: user.email }] }, { session });
      if (existing?.userId) throw new DashboardError(409, "Tutor already linked.");
      if (existing) {
        await profiles.updateOne({ _id: existing._id }, { $set: { userId: input.userId } }, { session });
        return existing.id;
      }
      const tutor = PreSchemaValidator.normalizeTutor({ ...input, email: user.email, id: randomUUID(), status: "INACTIVE" });
      await db.collection<{ _id: string }>("tutors").insertOne({ ...tutor, _id: input.userId }, { session });
      return tutor.id;
    });
  }
  if (name === "courses") {
    const input = course.parse(body);
    return change(actor, "COURSE_CREATED", (db, session) => createCourse(db, session, input));
  }
  if (name === "batches") {
    const input = batch.parse(body);
    return change(actor, "BATCH_CREATED", async (db, session) => {
      const school = await db.collection("schools").findOne({ id: input.schoolId, status: "ACTIVE", ...visibleSchool }, { session });
      if (!school || school.labCapacity < input.maxCapacity) throw new DashboardError(409, "Check school and lab capacity.");
      await requireTutor(db, session, input.tutorId);
      const row = PreSchemaValidator.normalizeCohortBatch({ ...input, id: randomUUID(),
        startDate: new Date(input.startDate), level5Date: new Date(input.level5Date), demoDayDate: new Date(input.demoDayDate) });
      if (await db.collection("batches").findOne({ batchCode: row.batchCode }, { session })) {
        throw new DashboardError(409, "Batch code already exists.");
      }
      await db.collection<{ _id: string }>("batches").insertOne({ ...row, _id: row.batchCode }, { session });
      return row.id;
    });
  }
  throw new DashboardError(405, "Creation unavailable for this module.");
}

async function requireTutor(db: Db, session: ClientSession, tutorId: string) {
  const tutor = await db.collection("tutors").findOne({ id: tutorId, status: "ACTIVE" }, { session });
  if (!tutor?.userId || !tutor.backgroundVerified) throw new DashboardError(409, "A verified active tutor is required.");
}

export async function updateResource(name: string, actor: string, body: unknown) {
  if (name === "requests") {
    const input = z.object({ id, status: z.enum(["APPROVED","REJECTED"]), decisionNote: note,
      requireBuilderChecks: z.literal(true).optional(), publishGrades: builderContent.shape.grades.optional() }).strict().parse(body);
    return change(actor, "REQUEST_" + input.status, async (db, session) => {
      const request = await adminDashboardDb(db).collection("admin_requests").findOneAndUpdate({ id: input.id, status: "PENDING" },
        { $set: { status: input.status, decisionNote: input.decisionNote, reviewedAt: new Date(), reviewedBy: actor } }, { session });
      if (!request) throw new DashboardError(409, "Request missing or already decided.");
      if (input.status === "APPROVED") {
        const tutor = await db.collection("tutors").findOne({ id: request.tutorId, status: "ACTIVE" }, { session });
        if (!tutor) throw new DashboardError(409, "Tutor unavailable.");
        if (request.kind === "COURSE" && !request.builderRevision) await createCourse(db, session, course.parse(request.course));
        if (request.kind === "RESCHEDULE") {
          await lockClassSchedule(db, session);
          const classes = tutorDashboardDb(db).collection("class_sessions");
          const row = await classes.findOne({ id: request.classId }, { session });
          if (!row || row.status !== "SCHEDULED") {
            throw new DashboardError(409, "Only a scheduled class can be rescheduled.");
          }
          const group = await db.collection("batches").findOne({ id: row.batchId }, { session });
          if (!group || group.status === "DRAFT") {
            throw new DashboardError(409, "Class batch is unavailable.");
          }
          const startsAt = indiaSlot(request.requestedDay, request.requestedTime);
          const endsAt = new Date(+startsAt + (+new Date(row.endsAt) - +new Date(row.startsAt)));
          if (startsAt <= new Date() || indiaDay(endsAt) !== request.requestedDay) {
            throw new DashboardError(409, "The requested slot is in the past or crosses midnight.");
          }
          if (!(await availableClassSlot(db, group, row, row.tutorId, { startsAt, endsAt }, session))) {
            throw new DashboardError(409, "The tutor or batch already has a class at this time.");
          }
          const now = new Date();
          await classes.updateOne(
            { id: row.id, revision: row.revision },
            { $set: { startsAt, endsAt, updatedAt: now }, $inc: { revision: 1 } },
            { session },
          );
          await db.collection("batches").updateOne(
            { id: group.id },
            { $inc: { scheduleRevision: 1 } },
            { session },
          );
          await db.collection("batch_class_changes").insertOne(
            {
              id: randomUUID(),
              classId: row.id,
              actor,
              at: now,
              kind: "reschedule",
              previous: { startsAt: row.startsAt, endsAt: row.endsAt, tutorId: row.tutorId },
              revision: (row.revision ?? 0) + 1,
              note: request.reason || input.decisionNote,
              notificationStatus: "SKIPPED",
            },
            { session },
          );
          await writeWorkflow(
            db,
            { id: randomUUID(), action: "CLASS_RESCHEDULED", actorUserId: actor, targetId: row.id, occurredAt: now },
            { session },
          );
        }
      }
      if(request.builderRevision)await decide(db,session,{id:request.id,tutorId:request.tutorId,builderRevision:request.builderRevision},input.status==="APPROVED",input.decisionNote,request.requireReviewChecks === true || input.requireBuilderChecks || Boolean(input.publishGrades),input.publishGrades);
      return input.id;
    });
  }
  if (name === "assignments") {
    const input = z.object({ batchId: id, courseId: id, status: z.enum(["ACTIVE","INACTIVE"]) }).strict().parse(body);
    return change(actor, "ASSIGNMENT_" + input.status, async (db, session) => {
      const group = await db.collection("batches").findOne({ id: input.batchId }, { session });
      if (!group) throw new DashboardError(404, "Batch unavailable.");
      if (group.scheduleManaged) throw new DashboardError(409, "Manage this course link through Batches and schedule.");
      if (input.status === "ACTIVE") {
        if ((await generatedSchoolIds(db, session)).includes(group.schoolId)) {
          throw new DashboardError(409, "Select a verified school batch.");
        }
        await requireTutor(db, session, group.tutorId);
        const offering = await db.collection("courses").findOne({ id: input.courseId, status: "ACTIVE" }, { session });
        if (!offering || group.status === "COMPLETED") throw new DashboardError(409, "Course or batch unavailable.");
      }
      const key = input.batchId + ":" + input.courseId;
      const rows = db.collection<{ _id: string; batchId: string; courseId: string; status: string; id: string }>("batch_course_assignments");
      await rows.updateOne({ batchId: input.batchId, courseId: input.courseId },
        { $set: { status: input.status }, $setOnInsert: { _id: key, id: key } }, { upsert: true, session });
      return key;
    });
  }
  if (name === "courses") {
    const input = z.object({ id, price, expectedPrice: z.number().positive() }).strict().parse(body);
    return change(actor, "COURSE_REPRICED", async (db, session) => {
      const result = await db.collection("courses").updateOne({ id: input.id, builderTutor:{$exists:false}, price: input.expectedPrice },
        { $set: { ...pricing(input.price), updatedAt: new Date() } }, { session });
      if (!result.matchedCount) throw new DashboardError(409, "Reload the current course price.");
      return input.id;
    });
  }
  if (name === "batches") {
    const input = z.object({ id, tutorId: id, expectedTutorId: id }).strict().parse(body);
    return change(actor, "BATCH_REASSIGNED", async (db, session) => {
      await lockClassSchedule(db,session);
      await requireTutor(db, session, input.tutorId);
      const result = await db.collection("batches").updateOne({ id: input.id, tutorId: input.expectedTutorId,
        schoolId: { $nin: await generatedSchoolIds(db, session) }, scheduleManaged:{$ne:true}, status: { $ne: "COMPLETED" } }, { $set: { tutorId: input.tutorId } }, { session });
      if (!result.matchedCount) throw new DashboardError(409, "Batch changed or unavailable.");
      const classes = tutorDashboardDb(db).collection("class_sessions");
      const scope = { batchId: input.id, tutorId: input.expectedTutorId };
      const now = new Date();
      if (await classes.findOne({ ...scope, $or: [{ status: "ONGOING" },
        { status: "SCHEDULED", startsAt: { $lte: now }, endsAt: { $gt: now } }] }, { session })) {
        throw new DashboardError(409, "Finish the current class before reassigning.");
      }
      await classes.updateMany({ ...scope, status: "SCHEDULED", startsAt: { $gt: now } },
        { $set: { tutorId: input.tutorId, updatedAt: now }, $inc: { revision: 1 } }, { session });
      return input.id;
    });
  }
  if (name === "schools" || name === "tutors") {
    const input = name === "schools"
      ? z.object({ id, status: z.enum(["ACTIVE","PENDING","ARCHIVED"]), expectedStatus: z.literal("PENDING").optional() }).strict().parse(body)
      : z.object({ id, status: z.enum(["ACTIVE","INACTIVE"]), expectedStatus: z.literal("INACTIVE").optional(), backgroundVerified: z.boolean() })
        .strict().refine(row => row.status !== "ACTIVE" || row.backgroundVerified).parse(body);
    if (name === "tutors" && input.status === "ACTIVE") {
      const profile = await database("schools").withDatabase(db => db.collection("tutors").findOne(
        { id: input.id }, { projection: { userId: 1, email: 1 } }));
      const linked = profile?.userId && await database("commerce").withDatabase(db => db.collection("users").findOne(
        { id: profile.userId, email: profile.email, role: "TUTOR" }, { projection: { id: 1 } }));
      if (!linked) throw new DashboardError(409, "Link a matching tutor login before approval.");
    }
    const target = input.id;
    const expected = "expectedStatus" in input ? input.expectedStatus : undefined;
    const fields = "backgroundVerified" in input
      ? { status: input.status, backgroundVerified: input.backgroundVerified }
      : { status: input.status };
    return change(actor, name.toUpperCase() + "_" + input.status, async (db, session) => {
      if(name==="tutors" && input.status==="INACTIVE"){
        await lockClassSchedule(db,session);
        const assigned=await db.collection("batches").findOne({tutorId:input.id,status:{$in:["UPCOMING","RUNNING"]}},{session});
        const upcoming=await tutorDashboardDb(db).collection("class_sessions").findOne({tutorId:input.id,status:{$in:["SCHEDULED","ONGOING"]},endsAt:{$gt:new Date()}},{session});
        if(assigned||upcoming)throw new DashboardError(409,"Reassign the tutor's batches and classes before deactivation.");
      }
      const result = await db.collection(name).updateOne({
        id: target, ...(name === "schools" ? visibleSchool : {}), ...(expected ? { status: expected } : {}),
      }, { $set: fields }, { session });
      if (!result.matchedCount && expected) throw new DashboardError(409, "Status changed. Refresh the queue.");
      if (!result.matchedCount) throw new DashboardError(404, "Record unavailable.");
      return target;
    });
  }
  throw new DashboardError(405, "Update unavailable for this module.");
}
