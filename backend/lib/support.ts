import { randomUUID } from "node:crypto";
import type { Filter } from "mongodb";
import { database, DashboardError } from "@backend/admin/access";
import type { AuthSessionPayload } from "@backend/lib/auth-session";
import {
  SUPPORT_AUDIENCES,
  SUPPORT_TOPICS,
  ticketRequesterName,
  type AdminSupportOverview,
  type SupportAudience,
  type SupportSummaryCard,
  type SupportTicket,
  type SupportTopic,
} from "@shared/lib/support";
import { z } from "zod";

const COLLECTION = "support_tickets";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function emptyCard(): SupportSummaryCard {
  return { open: 0, needReply: 0, latest: null };
}

async function resolveActiveTutor(userId: string) {
  return database("schools").withDatabase(async (db) => {
    const tutor = await db
      .collection("tutors")
      .findOne(
        { userId, status: "ACTIVE" },
        { projection: { _id: 0, id: 1, fullName: 1 } },
      );
    if (!tutor?.id) {
      throw new DashboardError(403, "An active linked tutor profile is required.");
    }
    return {
      id: String(tutor.id),
      fullName: String(tutor.fullName || "Tutor"),
    };
  });
}

// ---------- Learner ----------

export async function listLearnerSupportTickets(
  user: AuthSessionPayload,
  studentId: string,
) {
  return database("commerce").withDatabase(async (db) => {
    const student = await db
      .collection("students")
      .findOne({ id: studentId, parentUserId: user.userId }, { projection: { _id: 0, id: 1 } });
    if (!student) {
      return {
        tickets: [] as SupportTicket[],
        counts: { open: 0, awaitingReply: 0, resolved: 0 },
      };
    }

    const col = db.collection<SupportTicket>(COLLECTION);
    const filter = { audience: "student" as const, studentId, parentUserId: user.userId };
    const [tickets, open, awaitingReply, resolved] = await Promise.all([
      col
        .find(filter, { projection: { _id: 0 } })
        .sort({ updatedAt: -1, createdAt: -1 })
        .limit(100)
        .toArray(),
      col.countDocuments({ ...filter, status: { $ne: "resolved" } }),
      col.countDocuments({ ...filter, status: "awaiting_user" }),
      col.countDocuments({ ...filter, status: "resolved" }),
    ]);

    return {
      tickets,
      counts: { open, awaitingReply, resolved },
    };
  });
}

export async function createLearnerSupportTicket(
  user: AuthSessionPayload,
  input: { studentId: string; topic: SupportTopic; subject: string; message: string },
) {
  return database("commerce").withDatabase(async (db) => {
    const student = await db
      .collection("students")
      .findOne(
        { id: input.studentId, parentUserId: user.userId },
        { projection: { _id: 0, id: 1, fullName: 1, currentGrade: 1 } },
      );
    if (!student) throw new DashboardError(404, "Student profile not found.");

    const now = new Date().toISOString();
    const studentName = String(student.fullName || user.fullName || "Learner");
    const ticket: SupportTicket = {
      id: randomUUID(),
      audience: "student",
      parentUserId: user.userId,
      studentId: input.studentId,
      studentName,
      studentGrade:
        typeof student.currentGrade === "number" ? student.currentGrade : undefined,
      topic: input.topic,
      subject: input.subject,
      status: "open",
      messages: [
        {
          id: randomUUID(),
          role: "student",
          name: studentName,
          at: now,
          message: input.message,
        },
      ],
      createdAt: now,
      updatedAt: now,
      revision: 0,
      resolvedBy: null,
      resolvedAt: null,
      closedAt: null,
    };

    await db.collection<SupportTicket>(COLLECTION).insertOne({ ...ticket });
    return { ticket };
  });
}

export async function mutateLearnerSupportTicket(
  user: AuthSessionPayload,
  input: {
    action: "followup" | "resolve" | "reopen";
    ticketId: string;
    studentId: string;
    message?: string;
    revision: number;
  },
) {
  return database("commerce").withDatabase(async (db) => {
    const student = await db
      .collection("students")
      .findOne(
        { id: input.studentId, parentUserId: user.userId },
        { projection: { _id: 0, id: 1, fullName: 1 } },
      );
    if (!student) throw new DashboardError(404, "Student profile not found.");

    const col = db.collection<SupportTicket>(COLLECTION);
    const existing = await col.findOne({
      id: input.ticketId,
      audience: "student",
      studentId: input.studentId,
      parentUserId: user.userId,
    });
    if (!existing) throw new DashboardError(404, "Support thread not found.");

    const conflict = () =>
      new DashboardError(409, "This conversation changed. Please refresh to see the latest messages.");

    const currentRevision = existing.revision ?? 0;
    if (input.revision !== currentRevision) throw conflict();

    const valid =
      input.action === "followup"
        ? existing.status !== "resolved"
        : input.action === "resolve"
          ? existing.status !== "resolved"
          : existing.status === "resolved";
    if (!valid) throw conflict();

    const now = new Date().toISOString();
    const actorName = String(student.fullName || existing.studentName || "Learner");
    const messages = [...(existing.messages ?? [])];

    if (input.action === "followup" && input.message) {
      if (messages.length >= 500) {
        throw new DashboardError(409, "This thread has reached its message limit. Start a new thread.");
      }
      messages.push({
        id: randomUUID(),
        role: "student",
        name: actorName,
        at: now,
        message: input.message,
      });
    }

    const changes: Partial<SupportTicket> = {
      updatedAt: now,
      messages,
      status: input.action === "resolve" ? "resolved" : "open",
      resolvedBy: input.action === "resolve" ? actorName : null,
      resolvedAt: input.action === "resolve" ? now : null,
      closedAt: input.action === "resolve" ? now : null,
    };

    const updated = await col.findOneAndUpdate(
      { _id: existing._id, status: existing.status, revision: existing.revision ?? { $exists: false } },
      { $set: changes, $inc: { revision: 1 } },
      { returnDocument: "after", projection: { _id: 0 } },
    );

    if (!updated) throw conflict();
    return { ticket: updated };
  });
}

// ---------- Tutor ----------

export async function listTutorSupportTickets(userId: string) {
  const tutor = await resolveActiveTutor(userId);
  return database("commerce").withDatabase(async (db) => {
    const col = db.collection<SupportTicket>(COLLECTION);
    const filter = { audience: "tutor" as const, tutorId: tutor.id, tutorUserId: userId };
    const [tickets, open, awaitingReply, resolved] = await Promise.all([
      col
        .find(filter, { projection: { _id: 0 } })
        .sort({ updatedAt: -1, createdAt: -1 })
        .limit(100)
        .toArray(),
      col.countDocuments({ ...filter, status: { $ne: "resolved" } }),
      col.countDocuments({ ...filter, status: "awaiting_user" }),
      col.countDocuments({ ...filter, status: "resolved" }),
    ]);

    return {
      tickets,
      counts: { open, awaitingReply, resolved },
      tutorName: tutor.fullName,
    };
  });
}

export async function createTutorSupportTicket(
  userId: string,
  input: { topic: SupportTopic; subject: string; message: string },
) {
  const tutor = await resolveActiveTutor(userId);
  return database("commerce").withDatabase(async (db) => {
    const now = new Date().toISOString();
    const ticket: SupportTicket = {
      id: randomUUID(),
      audience: "tutor",
      tutorUserId: userId,
      tutorId: tutor.id,
      tutorName: tutor.fullName,
      topic: input.topic,
      subject: input.subject,
      status: "open",
      messages: [
        {
          id: randomUUID(),
          role: "tutor",
          name: tutor.fullName,
          at: now,
          message: input.message,
        },
      ],
      createdAt: now,
      updatedAt: now,
      revision: 0,
      resolvedBy: null,
      resolvedAt: null,
      closedAt: null,
    };

    await db.collection<SupportTicket>(COLLECTION).insertOne({ ...ticket });
    return { ticket };
  });
}

export async function mutateTutorSupportTicket(
  userId: string,
  input: {
    action: "followup" | "resolve" | "reopen";
    ticketId: string;
    message?: string;
    revision: number;
  },
) {
  const tutor = await resolveActiveTutor(userId);
  return database("commerce").withDatabase(async (db) => {
    const col = db.collection<SupportTicket>(COLLECTION);
    const existing = await col.findOne({
      id: input.ticketId,
      audience: "tutor",
      tutorId: tutor.id,
      tutorUserId: userId,
    });
    if (!existing) throw new DashboardError(404, "Support thread not found.");

    const conflict = () =>
      new DashboardError(409, "This conversation changed. Please refresh to see the latest messages.");

    const currentRevision = existing.revision ?? 0;
    if (input.revision !== currentRevision) throw conflict();

    const valid =
      input.action === "followup"
        ? existing.status !== "resolved"
        : input.action === "resolve"
          ? existing.status !== "resolved"
          : existing.status === "resolved";
    if (!valid) throw conflict();

    const now = new Date().toISOString();
    const actorName = tutor.fullName;
    const messages = [...(existing.messages ?? [])];

    if (input.action === "followup" && input.message) {
      if (messages.length >= 500) {
        throw new DashboardError(409, "This thread has reached its message limit. Start a new thread.");
      }
      messages.push({
        id: randomUUID(),
        role: "tutor",
        name: actorName,
        at: now,
        message: input.message,
      });
    }

    const changes: Partial<SupportTicket> = {
      updatedAt: now,
      messages,
      status: input.action === "resolve" ? "resolved" : "open",
      resolvedBy: input.action === "resolve" ? actorName : null,
      resolvedAt: input.action === "resolve" ? now : null,
      closedAt: input.action === "resolve" ? now : null,
    };

    const updated = await col.findOneAndUpdate(
      { _id: existing._id, status: existing.status, revision: existing.revision ?? { $exists: false } },
      { $set: changes, $inc: { revision: 1 } },
      { returnDocument: "after", projection: { _id: 0 } },
    );

    if (!updated) throw conflict();
    return { ticket: updated };
  });
}

// ---------- Admin ----------

async function audienceSummary(audience: SupportAudience): Promise<SupportSummaryCard> {
  return database("commerce")
    .withDatabase(async (db): Promise<SupportSummaryCard> => {
      const col = db.collection<SupportTicket>(COLLECTION);
      const [open, needReply, latestOpen] = await Promise.all([
        col.countDocuments({ audience, status: { $ne: "resolved" } }),
        col.countDocuments({ audience, status: "open" }),
        col.findOne(
          { audience, status: { $ne: "resolved" } },
          {
            projection: { _id: 0, id: 1, audience: 1, studentName: 1, tutorName: 1, subject: 1, updatedAt: 1 },
            sort: { updatedAt: -1 },
          },
        ),
      ]);
      const latestDoc =
        latestOpen ??
        (await col.findOne(
          { audience },
          {
            projection: { _id: 0, id: 1, audience: 1, studentName: 1, tutorName: 1, subject: 1, updatedAt: 1 },
            sort: { updatedAt: -1 },
          },
        ));
      return {
        open,
        needReply,
        latest: latestDoc
          ? {
              id: latestDoc.id,
              name: ticketRequesterName(latestDoc),
              subject: latestDoc.subject,
              updatedAt: latestDoc.updatedAt,
            }
          : null,
      };
    })
    .catch(() => emptyCard());
}

export async function adminSupportOverview(): Promise<AdminSupportOverview> {
  const [student, tutor] = await Promise.all([
    audienceSummary("student"),
    audienceSummary("tutor"),
  ]);
  return { student, tutor };
}

const adminListQuery = z.object({
  audience: z.enum(SUPPORT_AUDIENCES).default("student"),
  status: z.enum(["all", "active", "open", "awaiting_user", "resolved"]).default("all"),
  topic: z.enum(["all", ...SUPPORT_TOPICS]).default("all"),
  q: z.string().trim().max(120).default(""),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export async function listAdminSupportTickets(params: URLSearchParams) {
  const parsed = adminListQuery.parse({
    audience: params.get("audience") || "student",
    status: params.get("status") || "all",
    topic: params.get("topic") || "all",
    q: params.get("q") || "",
    page: params.get("page") || 1,
  });
  const pageSize = 20;

  return database("commerce").withDatabase(async (db) => {
    const col = db.collection<SupportTicket>(COLLECTION);
    const baseFilter: Filter<SupportTicket> = { audience: parsed.audience };
    const filter: Filter<SupportTicket> = { ...baseFilter };

    if (parsed.status === "active") filter.status = { $ne: "resolved" };
    else if (parsed.status !== "all") filter.status = parsed.status;

    if (parsed.topic !== "all") filter.topic = parsed.topic;

    if (parsed.q) {
      const rx = new RegExp(escapeRegex(parsed.q), "i");
      filter.$or = [
        { studentName: rx },
        { tutorName: rx },
        { subject: rx },
        { "messages.message": rx },
      ];
    }

    const [
      rows,
      total,
      allCount,
      needsReplyCount,
      awaitingCount,
      resolvedCount,
      studentNeedReply,
      tutorNeedReply,
    ] = await Promise.all([
      col
        .find(filter, { projection: { _id: 0 } })
        .sort({ updatedAt: -1, createdAt: -1 })
        .skip((parsed.page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
      col.countDocuments(filter),
      col.countDocuments(baseFilter),
      col.countDocuments({ ...baseFilter, status: "open" }),
      col.countDocuments({ ...baseFilter, status: "awaiting_user" }),
      col.countDocuments({ ...baseFilter, status: "resolved" }),
      col.countDocuments({ audience: "student", status: "open" }),
      col.countDocuments({ audience: "tutor", status: "open" }),
    ]);

    return {
      audience: parsed.audience,
      rows,
      total,
      page: parsed.page,
      pageSize,
      counts: {
        all: allCount,
        open: needsReplyCount,
        awaiting_user: awaitingCount,
        active: needsReplyCount + awaitingCount,
        resolved: resolvedCount,
      },
      audienceCounts: {
        studentNeedReply,
        tutorNeedReply,
      },
    };
  });
}

export async function mutateAdminSupportTicket(
  actorUserId: string,
  input: {
    action: "reply" | "resolve" | "reopen";
    ticketId: string;
    message?: string;
    resolve?: boolean;
    revision: number;
  },
) {
  return database("commerce").withDatabase(async (db) => {
    const actor = await db
      .collection("users")
      .findOne({ id: actorUserId }, { projection: { _id: 0, fullName: 1, username: 1 } });
    const adminName = String(actor?.fullName || actor?.username || "Admin");

    const col = db.collection<SupportTicket>(COLLECTION);
    const existing = await col.findOne({ id: input.ticketId });
    if (!existing) throw new DashboardError(404, "Support ticket not found.");

    const conflict = () =>
      new DashboardError(409, "This ticket changed. Please refresh to see the latest messages.");

    const currentRevision = existing.revision ?? 0;
    if (input.revision !== currentRevision) throw conflict();

    const valid =
      input.action === "reply"
        ? existing.status !== "resolved"
        : input.action === "resolve"
          ? existing.status !== "resolved"
          : existing.status === "resolved";
    if (!valid) throw conflict();

    const now = new Date().toISOString();
    const messages = [...(existing.messages ?? [])];

    if (input.action === "reply" && input.message) {
      if (messages.length >= 500) {
        throw new DashboardError(409, "This thread has reached its message limit.");
      }
      messages.push({
        id: randomUUID(),
        role: "admin",
        name: adminName,
        at: now,
        message: input.message,
      });
    }

    const closing = input.action === "resolve" || (input.action === "reply" && input.resolve === true);
    const changes: Partial<SupportTicket> = {
      updatedAt: now,
      messages,
      status: closing ? "resolved" : input.action === "reply" ? "awaiting_user" : "open",
      resolvedBy: closing ? adminName : null,
      resolvedAt: closing ? now : null,
      closedAt: closing ? now : null,
    };

    const updated = await col.findOneAndUpdate(
      { _id: existing._id, status: existing.status, revision: existing.revision ?? { $exists: false } },
      { $set: changes, $inc: { revision: 1 } },
      { returnDocument: "after", projection: { _id: 0 } },
    );
    if (!updated) throw conflict();
    return { ticket: updated };
  });
}
