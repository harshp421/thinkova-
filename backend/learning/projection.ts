import { database } from "@backend/admin/access";
import { learningPool } from "./repository";

type ProjectionEvent = {
  id: string;
  attempt_id: string;
  revision: number;
  payload: { studentId: string; enrollmentId: string; courseId: string; moduleId: string; xp: number; badges: string[]; step: number };
};

async function project(event: ProjectionEvent) {
  await database("commerce").withDatabase(async db => {
    const document = { _id: event.attempt_id, ...event.payload, revision: event.revision, updatedAt: new Date() };
    await db.collection<{ _id: string; revision: number }>("learning_progress_projections").updateOne(
      { _id: event.attempt_id },
      [{ $replaceWith: { $cond: [{ $lt: [{ $ifNull: ["$revision", -1] }, event.revision] }, { $literal: document }, "$$ROOT"] } }],
      { upsert: true },
    );
  });
}

// PostgreSQL owns progress. The MongoDB projection is a disposable read model.
// Replays are safe because each projection accepts only increasing revisions.
export async function drainLearningProjections(write = project) {
  const client = await learningPool().connect();
  try {
    await client.query("BEGIN");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(742031) AS acquired");
    if (!lock.rows[0].acquired) { await client.query("ROLLBACK"); return 0; }
    const { rows } = await client.query<ProjectionEvent>(`SELECT e.id,e.attempt_id,e.revision,e.payload FROM learning_outbox_events e
      WHERE NOT EXISTS (SELECT 1 FROM learning_processed_events p WHERE p.event_id=e.id AND p.consumer='mongo-learning')
      ORDER BY e.created_at,e.revision LIMIT 20`);
    let processed = 0;
    for (const event of rows) {
      try { await write(event); }
      catch { continue; }
      await client.query("INSERT INTO learning_processed_events(event_id,consumer) VALUES ($1,'mongo-learning') ON CONFLICT DO NOTHING", [event.id]);
      processed++;
    }
    await client.query("COMMIT");
    return processed;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function startLearningProjectionWorker() {
  if (timer) return;
  const run = async () => {
    try { await drainLearningProjections(); }
    catch { console.warn("[Learning] Projection worker will retry on its next run."); }
    timer = setTimeout(run, 30_000);
    timer.unref?.();
  };
  timer = setTimeout(run, 1000);
  timer.unref?.();
}
