import type { Db } from "mongodb";
import type { JobExecutionLog } from "../cron/types";

// Never store handler payloads, contacts, provider responses or exception text.
export type RunSummary = Omit<JobExecutionLog, "error">;
type History = { _id: string; runs: RunSummary[] };

export function summarizeRun(log: JobExecutionLog): RunSummary {
  const { id, jobId, startedAt, finishedAt, durationMs, status, recordsProcessed, failedDeliveries } = log;
  return { id, jobId, startedAt, finishedAt, durationMs, status, recordsProcessed, failedDeliveries };
}

export async function recordJobRun(db: Db, log: JobExecutionLog) {
  await db.collection<History>("cron_run_history").updateOne(
    { _id: log.jobId },
    { $push: { runs: { $each: [summarizeRun(log)], $sort: { startedAt: -1 }, $slice: 10 } } },
    { upsert: true, timeoutMS: 2000 },
  );
}

export async function persistJobRun(log: JobExecutionLog) {
  try {
    const { dbRouter } = await import("../database/router/db-router");
    if (dbRouter.getDriverForDomain("commerce").dialect !== "mongodb") return;
    const { database } = await import("../admin/access");
    await database("commerce").withDatabase(db => recordJobRun(db, log));
  } catch {
    // A monitoring write must never cause a second payment or notification.
    console.warn("[Cron] Could not persist run summary", log.jobId);
  }
}

export async function readRunHistory(db: Db, ids: string[]) {
  const rows = await db.collection<History>("cron_run_history")
    .find({ _id: { $in: ids } }, { timeoutMS: 2000 }).toArray();
  return new Map(rows.map(row => [row._id, row.runs]));
}
