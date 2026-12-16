import type { ClientSession, Db } from "mongodb";

// Use the same MongoClient for every operation in the schools transaction.
// Isolated databases (tests and sandboxes) never write production admin data.
export function adminDashboardDb(schools: Db) {
  const name = schools.databaseName === "thinkova_schools" ? "thinkova_admin" : schools.databaseName + "_admin";
  return schools.client.db(name);
}

type WorkflowEvent = {
  id: string; action: string; targetId: string; actorUserId: string; occurredAt: Date; revision?: number;
};

export async function writeWorkflow(db: Db, event: WorkflowEvent, options: { session?: ClientSession }) {
  if (!options.session?.inTransaction()) throw new Error("Workflow writes require a transaction.");
  await db.collection("audit_events").insertOne({ ...event }, options);
  await adminDashboardDb(db).collection("workflow_events").insertOne({ ...event }, options);
}
