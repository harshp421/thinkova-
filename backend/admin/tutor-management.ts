import { database, DashboardError } from "./access";
import { writeWorkflow } from "@backend/database/admin-dashboard";
import { tutorDashboardDb } from "@backend/database/tutor-dashboard";
import { generatedSchoolIds } from "@backend/lib/school-identity";
import { activeSeat } from "@backend/lib/enrolment-access";
import { lockClassSchedule, slotsAvailable } from "./batch-schedule";
import { indiaDay } from "@shared/lib/admin-learners";
import { notificationDispatcher } from "@backend/notifications/dispatcher";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Document } from "mongodb";
import { issueInvitation } from "@backend/lib/tutor-registration";
import { mail } from "@backend/lib/admin-challenge";
import { openwaClient } from "@backend/notifications/openwa";

const key = z.string().min(1).max(100);
const reject = (message: string): never => {
  throw new DashboardError(409, message);
};
const open = { status: { $in: ["UPCOMING", "RUNNING"] } };
const eligible = { status: "ACTIVE", backgroundVerified: true, userId: { $type: "string", $ne: "" } };
const minutes = (b: Document) => {
  const n = (s: string) => Number(s?.split(":")[0]) * 60 + Number(s?.split(":")[1]);
  return Math.max(0, n(b.endTime) - n(b.startTime)) || b.duration || 90;
};
export async function tutorDirectory() {
  return database("schools").withDatabase(async (schools) =>
    database("commerce").withDatabase(async (commerce) => {
      const [tutors, groups, links, courses, terms, leaves, attendance] = await Promise.all([
        schools.collection("tutors").find({}, { projection: { photo: 0 } }).sort({ fullName: 1 }).toArray(),
        schools
          .collection("batches")
          .find({ ...open, schoolId: { $nin: await generatedSchoolIds(schools) } })
          .toArray(),
        schools
          .collection("batch_course_assignments")
          .find({ status: { $in: ["ACTIVE", "DRAFT"] } })
          .toArray(),
        schools
          .collection("courses")
          .find({})
          .project({ id: 1, title: 1, trackName: 1, trackId: 1 })
          .toArray(),
        commerce
          .collection("enrollments")
          .find({ status: "ENROLLED", ...activeSeat() }, { projection: { studentId: 1, cohortBatchId: 1 } })
          .toArray(),
        (await import("@backend/database/admin-dashboard"))
          .adminDashboardDb(schools)
          .collection("admin_requests")
          .find({
            kind: "LEAVE",
            status: "APPROVED",
            startDate: { $lte: indiaDay() },
            endDate: { $gte: indiaDay() },
          })
          .toArray(),
        tutorDashboardDb(schools)
          .collection("class_attendance")
          .aggregate([
            { $match: { status: { $in: ["PRESENT", "ABSENT"] } } },
            {
              $group: {
                _id: "$tutorId",
                total: { $sum: 1 },
                present: { $sum: { $cond: [{ $eq: ["$status", "PRESENT"] }, 1, 0] } },
              },
            },
          ])
          .toArray(),
      ]);
      const batches = groups.map((b) => {
        const offerings = courses.filter((c) => links.some((l) => l.batchId === b.id && l.courseId === c.id));
        return {
          id: b.id,
          code: b.batchCode,
          tutorId: b.tutorId || "",
          course: offerings.map((c) => c.title).join(" · ") || "Unlinked course",
          tracks: offerings.map((c) => c.trackName || c.trackId).filter(Boolean),
          grades: b.gradeLevels || [],
          schedule: b.dayOfWeek + " " + b.startTime,
          seats: terms.filter((e) => e.cohortBatchId === b.id).length,
          capacity: b.maxCapacity,
          hours: minutes(b) / 60,
        };
      });
      const rows = tutors.map((t) => {
        const own = batches.filter((b) => b.tutorId === t.id);
        const marked = attendance.find((a) => a._id === t.id);
        return {
          id: t.id,
          name: t.fullName,
          email: t.email,
          phone: t.phone,
          city: t.city,
          joined: t.createdAt,
          verified: !!t.backgroundVerified,
          linked: !!t.userId,
          status: t.invitePending
            ? "Invited"
            : t.status === "ACTIVE"
              ? leaves.some((l) => l.tutorId === t.id)
                ? "On leave"
                : "Active"
              : "Inactive",
          tracks: t.tracks || [...new Set(own.flatMap((b) => b.tracks))],
          grades: t.grades || [],
          availability: t.availability || "",
          windows: t.availabilityWindows || [],
          batches: own.length,
          learners: new Set(
            terms.filter((e) => own.some((b) => b.id === e.cohortBatchId)).map((e) => e.studentId),
          ).size,
          rating: typeof t.rating === "number" && t.rating >= 1 && t.rating <= 5 ? t.rating : null,
          attendance: marked?.total ? Math.round((100 * marked.present) / marked.total) : null,
        };
      });
      return {
        rows,
        batches,
        tracks: [...new Set(courses.map((c) => c.trackName || c.trackId).filter(Boolean))],
      };
    }),
  );
}
const assignment = z.object({
  kind: z.enum(["assign", "deactivate"]),
  id: key,
  expected: z.array(key),
  selected: z.array(key).default([]),
  replacement: key.optional(),
  approveTracks: z.boolean().default(false),
  notify: z.boolean().default(true),
});
export async function changeTutor(actor: string, body: unknown) {
  const input = assignment.parse(body);
  const schools = database("schools");
  const result = await schools.transaction(() =>
    schools.withDatabase(async (db, session) => {
      await lockClassSchedule(db, session);
      const tutor = await db.collection("tutors").findOne({ id: input.id, ...eligible }, { session });
      if (!tutor) return reject("Tutor unavailable.");
      const groups = await db
        .collection("batches")
        .find({ ...open, schoolId: { $nin: await generatedSchoolIds(db, session) } }, { session })
        .toArray();
      const own = groups.filter((b) => b.tutorId === tutor.id);
      if (JSON.stringify(own.map((b) => b.id).sort()) !== JSON.stringify([...new Set(input.expected)].sort()))
        return reject("Assignments changed. Refresh first.");
      const targetId = input.kind === "deactivate" ? input.replacement : input.id;
      if (input.kind === "deactivate" && input.replacement === input.id)
        return reject("Choose another tutor.");
      const target = targetId
        ? await db.collection("tutors").findOne({ id: targetId, ...eligible }, { session })
        : null;
      if (targetId && !target) return reject("Replacement tutor unavailable.");
      const selected =
        input.kind === "deactivate" ? own : groups.filter((b) => input.selected.includes(b.id));
      if (
        input.kind === "assign" &&
        (selected.length !== new Set(input.selected).size ||
          selected.some((b) => b.tutorId && b.tutorId !== input.id))
      )
        return reject("A selected batch changed.");
      const additions =
        input.kind === "deactivate" ? selected : selected.filter((b) => b.tutorId !== input.id);
      const removals = input.kind === "deactivate" ? [] : own.filter((b) => !input.selected.includes(b.id));
      if (additions.length && !target) return reject("Choose a replacement tutor for assigned batches.");
      const classes = tutorDashboardDb(db).collection("class_sessions");
      const affected = [...additions, ...removals];
      const now = new Date();
      for (const b of affected) {
        if (
          await classes.findOne(
            {
              batchId: b.id,
              $or: [
                { status: "ONGOING" },
                { status: "SCHEDULED", startsAt: { $lte: now }, endsAt: { $gt: now } },
              ],
            },
            { session },
          )
        )
          return reject("Finish the current class before changing assignments.");
      }
      if (target) {
        const total = groups.filter((b) => b.tutorId === target.id && !removals.some((r) => r.id === b.id));
        if (
          [...total, ...additions.filter((b) => !total.some((r) => r.id === b.id))].reduce(
            (sum, b) => sum + minutes(b),
            0,
          ) > 480
        )
          return reject("Weekly workload exceeds eight hours.");
        for (const b of additions) {
          const leave = await (
            await import("@backend/database/admin-dashboard")
          )
            .adminDashboardDb(db)
            .collection("admin_requests")
            .findOne(
              {
                tutorId: target.id,
                kind: "LEAVE",
                status: "APPROVED",
                startDate: { $lte: indiaDay(new Date(b.demoDayDate || b.startDate)) },
                endDate: { $gte: indiaDay(new Date(b.startDate)) },
              },
              { session },
            );
          if (leave) return reject("Tutor has approved leave during " + b.batchCode + ".");
          const future = await classes
            .find({ batchId: b.id, status: "SCHEDULED", startsAt: { $gt: now } }, { session })
            .toArray();
          if (!(await slotsAvailable(db, b, target.id, future, session)))
            return reject("Tutor unavailable for " + b.batchCode + ".");
          const ids = await db
            .collection("batch_course_assignments")
            .distinct("courseId", { batchId: b.id, status: { $in: ["ACTIVE", "DRAFT"] } }, { session });
          const offerings = await db
            .collection("courses")
            .find({ id: { $in: ids }, status: "ACTIVE" }, { session })
            .toArray();
          if (target.grades?.length && b.gradeLevels?.some((g: number) => !target.grades.includes(g)))
            return reject("Tutor grade qualification does not match " + b.batchCode + ".");
          if (
            target.tracks?.length &&
            offerings.some((c) => !target.tracks.includes(c.trackName || c.trackId)) &&
            !input.approveTracks
          )
            return reject("Approve the track exception first.");
          await db
            .collection("batches")
            .updateOne({ id: b.id }, { $set: { tutorId: target.id } }, { session });
          await db
            .collection("batch_course_assignments")
            .updateMany({ batchId: b.id, status: "DRAFT" }, { $set: { status: "ACTIVE" } }, { session });
          await classes.updateMany(
            { batchId: b.id, status: "SCHEDULED", startsAt: { $gt: now }, tutorId: b.tutorId || "" },
            { $set: { tutorId: target.id, updatedAt: now }, $inc: { revision: 1 } },
            { session },
          );
        }
      }
      for (const b of removals) {
        await db.collection("batches").updateOne({ id: b.id }, { $set: { tutorId: "" } }, { session });
        await db
          .collection("batch_course_assignments")
          .updateMany({ batchId: b.id, status: "ACTIVE" }, { $set: { status: "DRAFT" } }, { session });
        await classes.updateMany(
          { batchId: b.id, status: "SCHEDULED", startsAt: { $gt: now }, tutorId: input.id },
          { $set: { tutorId: "", updatedAt: now }, $inc: { revision: 1 } },
          { session },
        );
      }
      if (input.kind === "deactivate") {
        if (
          await classes.findOne(
            { tutorId: input.id, status: { $in: ["SCHEDULED", "ONGOING"] }, endsAt: { $gt: now } },
            { session },
          )
        )
          return reject("Reassign remaining substitute classes first.");
        await db
          .collection("tutors")
          .updateOne(
            { id: input.id },
            { $set: { status: "INACTIVE", deactivatedAt: now, deactivatedBy: actor } },
            { session },
          );
      }
      const event = randomUUID();
      await db
        .collection("tutor_assignment_actions")
        .insertOne(
          {
            id: event,
            actor,
            tutorId: input.id,
            kind: input.kind,
            added: additions.map((b) => b.id),
            removed: removals.map((b) => b.id),
            replacement: input.replacement,
            approveTracks: input.approveTracks,
            at: now,
            notificationStatus: input.notify ? "PENDING" : "SKIPPED",
          },
          { session },
        );
      await writeWorkflow(
        db,
        {
          id: event,
          action: input.kind === "deactivate" ? "TUTOR_DEACTIVATED" : "TUTOR_BATCHES_UPDATED",
          actorUserId: actor,
          targetId: input.id,
          occurredAt: now,
        },
        { session },
      );
      return {
        event,
        affected: affected.map((b) => b.id),
        contacts: [tutor.email, target?.email].filter(Boolean),
      };
    }),
  );
  let count = 0;
  if (input.notify) {
    try {
      const contacts = await database("commerce").withDatabase(async (db) => {
        const students = await db
          .collection("enrollments")
          .distinct("studentId", { status: "ENROLLED", cohortBatchId: { $in: result.affected } });
        const parents = await db.collection("students").distinct("parentUserId", { id: { $in: students } });
        return db.collection("users").distinct("email", { id: { $in: parents } });
      });
      for (const to of new Set([...contacts, ...result.contacts])) {
        const sent = await notificationDispatcher.sendEmail({
          to,
          subject: "Thinkova teaching assignment updated",
          text: "Your batch tutor assignment has changed. Check your dashboard for the latest details.",
          html: "<p>Your batch tutor assignment has changed. Check your dashboard for the latest details.</p>",
        });
        if (sent.metadata?.deliveredLive === true) count++;
      }
      await schools.withDatabase((db) =>
        db
          .collection("tutor_assignment_actions")
          .updateOne({ id: result.event }, { $set: { notificationStatus: "ATTEMPTED", delivered: count } }),
      );
    } catch {
      return { message: "Assignments saved. Notification delivery could not be confirmed." };
    }
  }
  return { message: "Assignments saved." + (input.notify ? " " + count + " emails delivered." : "") };
}
export async function sendTutorInvite(actor: string, body: unknown) {
  const data = z
    .object({
      fullName: z.string().min(2),
      email: z.string().email(),
      phone: z.string().regex(/^\d{10}$/),
      city: z.string().max(100),
      tracks: z.array(z.string().max(100)).min(1).max(10),
      grades: z.array(z.number().int().min(5).max(11)).min(1),
      days: z.array(z.number().int().min(0).max(6)).min(1),
      periods: z.array(z.enum(["Mornings", "Afternoons", "Evenings"])).min(1),
      note: z.string().max(500),
      whatsapp: z.boolean(),
      backgroundVerified: z.literal(true),
    })
    .parse(body);
  const ranges = {
    Mornings: ["08:00", "12:00"],
    Afternoons: ["12:00", "17:00"],
    Evenings: ["17:00", "21:00"],
  };
  const windows = [...new Set(data.days)].flatMap((day) =>
    [...new Set(data.periods)].map((period) => ({ day, start: ranges[period][0], end: ranges[period][1] })),
  );
  const issued = await issueInvitation(actor, {
    fullName: data.fullName,
    email: data.email,
    phone: data.phone,
    backgroundVerified: true,
    city: data.city,
    tracks: data.tracks,
    grades: data.grades,
    availabilityWindows: windows,
    note: data.note,
    whatsapp: data.whatsapp,
  });
  const origin = new URL(
    process.env.DASHBOARD_ORIGIN || process.env.NEXT_PUBLIC_SITE_URL || "https://thinkova.ai",
  ).origin;
  const url = origin + "/signup-tutor#invite=" + issued.code;
  const escape = (s: string) =>
    s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  let emailSent = false,
    whatsappSent = false;
  try {
    await mail(
      data.email,
      "Join Thinkova as a tutor",
      "<p>" +
        escape(data.fullName) +
        ", set up your tutor account within seven days.</p><p>" +
        escape(data.note) +
        '</p><a href="' +
        escape(url) +
        '">Set up account</a>',
    );
    emailSent = true;
  } catch {}
  if (data.whatsapp && openwaClient.isConfigured())
    try {
      const sent = await openwaClient.sendText("+91" + data.phone, "Join Thinkova as a tutor: " + url);
      whatsappSent = sent.status === "SENT" && !sent.isSimulation;
    } catch {}
  return {
    link: url,
    message:
      "Invitation saved. Email " +
      (emailSent ? "sent." : "delivery unavailable; copy the private link.") +
      (data.whatsapp ? " WhatsApp " + (whatsappSent ? "sent." : "delivery unavailable.") : ""),
  };
}
