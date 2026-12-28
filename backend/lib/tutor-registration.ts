import { adminDashboardDb, writeWorkflow } from "@backend/database/admin-dashboard";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { database, DashboardError } from "@backend/admin/access";
import { PreSchemaValidator } from "@backend/database/schema/validator";
import { hashPassword } from "@backend/auth/crypto";
import type { Db } from "mongodb";
import { z } from "zod";

const email = z.string().trim().email().max(254).toLowerCase();
const credentials = z.object({ email, code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const digest = (code: string) => createHash("sha256").update(code).digest("hex");
const invites = (db: Db) =>
  adminDashboardDb(db).collection<{
    _id: string;
    id: string;
    fullName: string;
    phone: string;
    hash: string;
    expiresAt: Date;
    issuedBy: string;
    metadata?: {
      city?: string;
      tracks?: string[];
      grades?: number[];
      availabilityWindows?: { day: number; start: string; end: string }[];
    };
  }>("tutor_invites");
const identityFor = (email: string, phone: string) => ({
  $or: [{ email }, { phone: { $in: [phone, "91" + phone, "+91" + phone] } }],
});

export async function issueInvitation(actor: string, input: unknown) {
  const data = z
    .object({
      email,
      fullName: z.string().trim().min(2).max(100),
      phone: z
        .string()
        .trim()
        .regex(/^[0-9]{10}$/),
      backgroundVerified: z.literal(true),
      city: z.string().max(100).optional(),
      tracks: z.array(z.string().max(100)).max(10).optional(),
      grades: z.array(z.number().int().min(5).max(11)).optional(),
      availabilityWindows: z
        .array(z.object({ day: z.number().int().min(0).max(6), start: z.string(), end: z.string() }))
        .max(28)
        .optional(),
      note: z.string().max(500).optional(),
      whatsapp: z.boolean().optional(),
    })
    .strict()
    .parse(input);
  const identity = identityFor(data.email, data.phone);
  if (await database("commerce").withDatabase((db) => db.collection("users").findOne(identity))) {
    throw new DashboardError(409, "An account already exists. Use login or contact management.");
  }
  const schools = database("schools");
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 86400000);
  const key = "application_" + digest(data.email);
  await schools.transaction(() =>
    schools.withDatabase(async (db, session) => {
      if (!session) throw new DashboardError(503, "Transactions required.");
      const tutors = db.collection<{
        _id: string;
        id: string;
        invitePending?: boolean;
        phone: string;
        email: string;
        status: string;
      }>("tutors");
      const current = await tutors.findOne({ _id: key }, { session });
      if (
        (current && (!current.invitePending || current.status !== "INACTIVE")) ||
        (await tutors.findOne({ ...identity, _id: { $ne: key } }, { session }))
      ) {
        throw new DashboardError(409, "Tutor already exists.");
      }
      const id = current?.id ?? randomUUID();
      const profile = PreSchemaValidator.normalizeTutor({
        id,
        fullName: data.fullName,
        phone: data.phone,
        email: data.email,
        status: "INACTIVE",
        backgroundVerified: true,
      });
      const metadata = {
        city: data.city,
        tracks: data.tracks,
        grades: data.grades,
        availabilityWindows: data.availabilityWindows,
      };
      await tutors.replaceOne(
        { _id: key },
        { ...profile, ...metadata, invitePending: true },
        { session, upsert: true },
      );
      await invites(db).replaceOne(
        { _id: data.email },
        {
          id,
          fullName: data.fullName,
          phone: data.phone,
          hash: digest(code),
          expiresAt,
          issuedBy: actor,
          metadata,
        },
        { session, upsert: true },
      );
      await writeWorkflow(
        db,
        {
          id: randomUUID(),
          action: "TUTOR_INVITED",
          targetId: id,
          actorUserId: actor,
          occurredAt: new Date(),
        },
        { session },
      );
    }),
  );
  return { code, expiresAt, email: data.email };
}

export async function activateInvitation(input: unknown) {
  const data = credentials
    .extend({
      fullName: z.string().trim().max(100),
      password: z
        .string()
        .min(8)
        .max(128)
        .refine((v) => v.trim() === v),
      availability: z.string().trim().min(2).max(250),
      subject: z.string().trim().min(2).max(100),
      accepted: z.literal(true),
    })
    .strict()
    .parse(input);
  const query = { _id: data.email, hash: digest(data.code), expiresAt: { $gt: new Date() } };
  const invalid = new DashboardError(
    403,
    "Invitation expired or invalid. Request a new link from management.",
  );
  const invite = await database("schools").withDatabase((db) => invites(db).findOne(query));
  if (!invite || invite.fullName.toLowerCase() !== data.fullName.toLowerCase()) throw invalid;
  const user = {
    id: "usr_" + randomUUID(),
    fullName: invite.fullName,
    username: "tutor_" + invite.id,
    email: data.email,
    phone: invite.phone,
    role: "TUTOR" as const,
    isPhoneVerified: false,
    isEmailVerified: false,
    consentTimestamp: new Date(),
    createdAt: new Date(),
    passwordHash: await hashPassword(data.password),
  };

  // The identity and profile must commit together. Mongo sessions belong to one client.

  const commerce = database("commerce");
  const schools = database("schools");
  const account = PreSchemaValidator.normalizeUser(user);
  const tutor = PreSchemaValidator.normalizeTutor({
    id: invite.id,
    userId: account.id,
    fullName: account.fullName,
    phone: account.phone,
    email: account.email,
    status: "ACTIVE",
    backgroundVerified: true,
  });
  const schoolDb = await schools.withDatabase(async (db) => db);
  await commerce.transaction(() =>
    commerce.withDatabase(async (db, session) => {
      if (!session) throw new DashboardError(503, "Tutor registration requires transactions.");
      const cluster = (client: typeof db.client) =>
        client.options.srvHost ||
        client.options.hosts
          .map((host) => host.toString())
          .sort()
          .join(",");
      if (!cluster(db.client) || cluster(db.client) !== cluster(schoolDb.client)) {
        throw new DashboardError(503, "Tutor registration requires a shared cluster.");
      }
      const directory = db.client.db(schoolDb.databaseName);
      const profiles = directory.collection<{
        _id: string;
        id: string;
        email: string;
        phone: string;
        status: string;
        invitePending?: boolean;
      }>("tutors");
      const consumed = await invites(directory).deleteOne(
        { ...query, id: invite.id, expiresAt: { $gt: new Date() } },
        { session },
      );
      if (!consumed.deletedCount) throw invalid;
      const identity = identityFor(account.email, tutor.phone);
      const key = "application_" + digest(account.email);
      if (
        (await db.collection("users").findOne(identity, { session })) ||
        (await profiles.findOne({ ...identity, _id: { $ne: key } }, { session }))
      ) {
        throw new DashboardError(
          409,
          "A matching account or tutor profile already exists. Contact your administrator.",
        );
      }
      await db.collection<{ _id: string }>("users").insertOne({ ...account, _id: account.id }, { session });
      const profile = {
        ...tutor,
        ...invite.metadata,
        _id: key,
        subject: data.subject,
        availability: data.availability,
        agreementAcceptedAt: new Date(),
        invitedBy: invite.issuedBy,
      };
      const linked = await profiles.replaceOne(
        { _id: key, id: invite.id, status: "INACTIVE", invitePending: true },
        profile,
        { session },
      );
      if (!linked.matchedCount) throw invalid;
      await writeWorkflow(
        directory,
        {
          id: randomUUID(),
          action: "TUTOR_ACTIVATED",
          targetId: tutor.id,
          actorUserId: account.id,
          occurredAt: new Date(),
        },
        { session },
      );
    }),
  );
}
