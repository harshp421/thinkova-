import { writeWorkflow } from "@backend/database/admin-dashboard";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { database, DashboardError } from "@backend/admin/access";
import { PreSchemaValidator } from "@backend/database/schema/validator";
import type { SchoolEntity } from "@backend/database/types";

export const registrationCode = z.string().trim().regex(/^[\w-]{1,100}$/);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const location = (name: string, city: string) => hash([normalize(name), normalize(city)]);

export function resolveRegistrationKey(header?: string | null, body?: string) {
  const parsed = registrationCode.optional().safeParse(header ?? body);
  if (!parsed.success) throw new DashboardError(400, "Invalid registration key.");
  const value = parsed.data;
  if (body !== undefined && value !== body) throw new DashboardError(400, "Conflicting registration keys.");
  return value ?? null;
}

type Profile = Pick<SchoolEntity, "officialName" | "city" | "state" | "board" | "labCapacity" | "partnerCommissionPct">;
export async function registerSchool(input: Profile, actor: string, key?: string | null, registrationKey?: string, leadId?: string) {
  const schoolUid = "TH-" + randomUUID().slice(0, 8).toUpperCase();
  const school = PreSchemaValidator.normalizeSchool({ ...input, id: randomUUID(), schoolUid, status: "PENDING" });
  const supplied = resolveRegistrationKey(key, registrationKey);
  const identity = [input.officialName, input.city, input.state, input.board].map(normalize);
  const fingerprint = hash({ ...input, officialName: identity[0], city: identity[1], state: identity[2] });
  const identityId = "school:" + hash(identity);
  const retryId = supplied && "retry:" + hash([actor, supplied]);
  const driver = database("schools");
  return driver.transaction(() => driver.withDatabase(async (db, session) => {
    if (!session) throw new DashboardError(503, "Transactions required.");
    // Unique Mongo _ids serialize both school identities and actor-scoped retry keys.
    const registrations = db.collection<{ _id: string; fingerprint: string; id: string; schoolUid: string }>("school_registrations");
    const saved = await registrations.findOneAndUpdate({ _id: identityId },
      { $setOnInsert: { fingerprint, id: school.id, schoolUid } }, { upsert: true, returnDocument: "after", session });
    if (!saved || (saved.fingerprint !== fingerprint && saved.fingerprint !== hash(input))) throw new DashboardError(409, "School already registered with different details.");
    if (retryId) {
      const binding = await registrations.findOneAndUpdate({ _id: retryId },
        { $setOnInsert: { fingerprint, id: saved.id, schoolUid: saved.schoolUid } },
        { upsert: true, returnDocument: "after", session });
      if (binding?.id !== saved.id) throw new DashboardError(409, "Registration key already used.");
    }
    if (saved.id === school.id) {
      const schools = db.collection<{ _id: string }>("schools");
      const { officialName, city, state, board } = input;
      if (await schools.findOne({ officialName, city, state, board }, { session, collation: { locale: "en", strength: 2 } })) {
        throw new DashboardError(409, "School already exists.");
      }
      await schools.insertOne({ ...school, _id: schoolUid }, { session });
      await writeWorkflow(db, { id: randomUUID(), action: "SCHOOL_CREATED",
        actorUserId: actor, targetId: school.id, occurredAt: new Date() }, { session });
    }
    if (leadId) {
      const linked = await db.collection("school_leads").updateOne({
        id: leadId, locationKey: location(input.officialName, input.city),
        $or: [{ status: "PENDING" }, { schoolId: saved.id }],
      }, { $set: { status: "LINKED", schoolId: saved.id } }, { session });
      if (!linked.matchedCount) throw new DashboardError(409, "Check the callback request and school location.");
    }
    return { success: true, id: saved.id, schoolUid: saved.schoolUid };
  }));
}

type Callback = { name: string; role: string; phone: string; email: string; schoolName: string; city: string };
type Lead = Callback & {
  _id: string; id: string; locationKey: string; status: "PENDING" | "LINKED"; schoolId?: string; createdAt: Date;
};

// A callback is a lead, never authority to create or edit an institutional profile.
export async function registerCallback(input: Callback, key: string | null) {
  const locationKey = location(input.schoolName, input.city);
  const fingerprint = hash([locationKey, normalize(input.name), normalize(input.role), input.phone, normalize(input.email)]);
  const retry = key === null ? null : "callback:" + hash(registrationCode.parse(key));
  const leadId = "sch_lead_" + randomUUID();
  const driver = database("schools");
  return driver.transaction(() => driver.withDatabase(async (db, session) => {
    if (!session) throw new DashboardError(503, "Transactions required.");
    const keys = db.collection<{ _id: string; fingerprint: string; leadId: string }>("school_registrations");
    const saved = await keys.findOneAndUpdate({ _id: "lead:" + fingerprint },
      { $setOnInsert: { fingerprint, leadId } }, { session, upsert: true, returnDocument: "after" });
    if (!saved) throw new DashboardError(503, "Registration unavailable.");
    if (retry) {
      const bound = await keys.findOneAndUpdate({ _id: retry },
        { $setOnInsert: { fingerprint, leadId: saved.leadId } }, { session, upsert: true, returnDocument: "after" });
      if (bound?.fingerprint !== fingerprint) throw new DashboardError(409, "Registration key already used.");
    }
    if (saved.leadId !== leadId) return { leadId: saved.leadId, created: false };
    await db.collection<Lead>("school_leads").insertOne({
      _id: leadId, id: leadId, ...input, locationKey, status: "PENDING", createdAt: new Date(),
    }, { session });
    return { leadId, created: true };
  }));
}

export async function flagUnknownSchool(schoolUid: string) {
  const driver = database("schools");
  const id = "review_" + hash(schoolUid);
  await driver.withDatabase(async db => {
    await db.collection<{ _id: string }>("school_code_reviews").updateOne({ _id: id },
      { $setOnInsert: { id, schoolUid, status: "PENDING", createdAt: new Date() } }, { upsert: true });
  });
}

// Commit the claim before contacting a provider. Only confirmed failures are retryable.
// An ambiguous send (timeout, crash or lost acknowledgement) requires manual reconciliation.
export async function deliverCallback(leadId: string, channel: "principal" | "team" | "webhook",
  first: boolean, send: () => Promise<boolean>) {
  const driver = database("schools");
  const field = "delivery." + channel;
  return driver.withDatabase(async db => {
    const leads = db.collection<{ _id: string }>("school_leads");
    const claim = await leads.updateOne({ _id: leadId,
      [field]: first ? { $exists: false } : "FAILED",
      ["attempts." + channel]: { $not: { $gte: 3 } },
    }, { $set: { [field]: "SENDING" }, $inc: { ["attempts." + channel]: 1 } });
    if (!claim.modifiedCount) return "SKIPPED";
    let status: "SENT" | "FAILED" | "UNKNOWN";
    try { status = await send() ? "SENT" : "FAILED"; }
    catch { status = "UNKNOWN"; }
    await leads.updateOne({ _id: leadId }, { $set: { [field]: status } });
    return status;
  });
}
