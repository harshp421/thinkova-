import { database } from "@backend/admin/access";
import { learningPool } from "./repository";

const configuredSize = Number(process.env.LEARNING_PROJECTION_BATCH_SIZE ?? 20);
const batchSize = Number.isInteger(configuredSize) && configuredSize >= 1 && configuredSize <= 200 ? configuredSize : 20;
const idleDelayMs = 30_000;
const backlogDelayMs = 1_000;

type ProjectionEvent = {
  id: string;
  attempt_id: string;
  revision: number;
  payload: { studentId: string; enrollmentId: string; courseId: string; moduleId: string; xp: number; badges: string[]; step: number };
};

async function projectBatch(events: ProjectionEvent[]) {
  await database("commerce").withDatabase(async db => {
    const operations = events.map(event => {
      const document = { _id: event.attempt_id, ...event.payload, revision: event.revision, updatedAt: new Date() };
      return { updateOne: {
        filter: { _id: event.attempt_id },
        update: [{ $replaceWith: { $cond: [{ $lt: [{ $ifNull: ["$revision", -1] }, event.revision] }, { $literal: document }, "$$ROOT"] } }],
        upsert: true,
      } };
    });
    await db.collection<{ _id: string; revision: number }>("learning_progress_projections")
      .bulkWrite(operations, { ordered: true, timeoutMS: 5000 });
  });
}

// PostgreSQL owns progress. The MongoDB projection is a disposable read model.
// Replays are safe because each projection accepts only increasing revisions.
export async function drainLearningProjections(write?: (event: ProjectionEvent) => Promise<void>) {
  const client = await learningPool().connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query(`SELECT pg_try_advisory_xact_lock(742031) AS acquired,
      has_table_privilege(to_regclass('public.learning_mongo_pending'), 'SELECT') AS indexed`);
    if (!lock.rows[0].acquired) { await client.query("ROLLBACK"); return 0; }
    const { rows } = await client.query<ProjectionEvent>(lock.rows[0].indexed ? `
      SELECT e.id,e.attempt_id,e.revision,e.payload FROM (
        SELECT event_id,created_at,revision FROM public.learning_mongo_pending
        ORDER BY created_at,revision,event_id LIMIT $1
      ) q JOIN public.learning_outbox_events e ON e.id=q.event_id
      ORDER BY q.created_at,q.revision,q.event_id` : `SELECT e.id,e.attempt_id,e.revision,e.payload FROM learning_outbox_events e
      WHERE NOT EXISTS (SELECT 1 FROM learning_processed_events p WHERE p.event_id=e.id AND p.consumer='mongo-learning')
      ORDER BY e.created_at,e.revision,e.id LIMIT $1`, [batchSize]);
    let processed = 0;
    if (rows.length) {
      try {
        if (write) {
          for (const event of rows) { await write(event); processed++; }
        } else {
          await projectBatch(rows);
          processed = rows.length;
        }
      } catch {
        // Even a partially applied bulk write is replayable by revision.
        console.warn("[Learning] Projection interrupted", { pending: rows.length - processed });
      }
      if (processed) await client.query(`INSERT INTO learning_processed_events(event_id,consumer)
        SELECT unnest($1::uuid[]),'mongo-learning' ON CONFLICT DO NOTHING`,
        [rows.slice(0, processed).map(event => event.id)]);
    }
    await client.query("COMMIT");
    return processed;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let workerActive = false;
let workerTickActive = false;
let inFlight: Promise<number> | undefined;
let rerunRequested = false;

function scheduleWorker(delayMs: number) {
  if (!workerActive) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(runWorker, delayMs);
  timer.unref?.();
}

async function runWorker() {
  timer = undefined;
  workerTickActive = true;
  let delay = idleDelayMs;
  try {
    const processed = await requestLearningProjection();
    if (processed === batchSize || rerunRequested) {
      rerunRequested = false;
      delay = backlogDelayMs;
    }
  } catch {
    console.warn("[Learning] Projection worker will retry on its next run.");
  } finally {
    workerTickActive = false;
  }
  scheduleWorker(delay);
}

export function requestLearningProjection() {
  // A burst of checkpoints shares the active drain instead of queuing pool clients.
  if (inFlight) {
    rerunRequested = true;
    return inFlight;
  }
  rerunRequested = false;
  const current = drainLearningProjections().then(
    processed => {
      if (workerActive && !workerTickActive && (processed === batchSize || rerunRequested)) {
        rerunRequested = false;
        scheduleWorker(backlogDelayMs);
      }
      return processed;
    },
  ).finally(() => {
    if (inFlight === current) inFlight = undefined;
  });
  inFlight = current;
  return current;
}

export function startLearningProjectionWorker() {
  if (workerActive) return;
  workerActive = true;
  scheduleWorker(backlogDelayMs);
}
