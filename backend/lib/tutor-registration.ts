import { writeWorkflow } from "@backend/database/admin-dashboard";
import { createHash, randomUUID } from "node:crypto";
import { database, DashboardError } from "@backend/admin/access";
import { PreSchemaValidator } from "@backend/database/schema/validator";
import type { UserEntity } from "@backend/database/types";

// The identity and profile must commit together. Mongo sessions belong to one client.
export async function registerTutor(user: UserEntity) {
  const commerce = database("commerce");
  const schools = database("schools");
  const account = PreSchemaValidator.normalizeUser(user);
  const tutor = PreSchemaValidator.normalizeTutor({
    id: randomUUID(), userId: account.id, fullName: account.fullName,
    phone: account.phone, email: account.email, status: "INACTIVE", backgroundVerified: false,
  });
  const schoolDb = await schools.withDatabase(async db => db);
  await commerce.transaction(() => commerce.withDatabase(async (db, session) => {
    if (!session) throw new DashboardError(503, "Tutor registration requires transactions.");
    const cluster = (client: typeof db.client) =>
      client.options.srvHost || client.options.hosts.map(host => host.toString()).sort().join(",");
    if (!cluster(db.client) || cluster(db.client) !== cluster(schoolDb.client)) {
      throw new DashboardError(503, "Tutor registration requires a shared cluster.");
    }
    const directory = db.client.db(schoolDb.databaseName);
    const profiles = directory.collection<{ _id: string; email: string; phone: string }>("tutors");
    const identity = { $or: [{ email: account.email }, { phone: tutor.phone }] };
    if (await db.collection("users").findOne(identity, { session }) || await profiles.findOne(identity, { session })) {
      throw new DashboardError(409, "A matching account or tutor profile already exists. Contact your administrator.");
    }
    await db.collection<{ _id: string }>("users").insertOne({ ...account, _id: account.id }, { session });
    // Concurrent applications with the same normalized email cannot create two profiles.
    const key = "application_" + createHash("sha256").update(account.email).digest("hex");
    await profiles.insertOne({ ...tutor, _id: key }, { session });
    await writeWorkflow(directory, {
      id: randomUUID(), action: "TUTOR_APPLIED", targetId: tutor.id,
      actorUserId: account.id, occurredAt: new Date(),
    }, { session });
  }));
}
