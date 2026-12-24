import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MongoClient } from "mongodb";

const fixture = vi.hoisted(() => ({ client: undefined as MongoClient | undefined, commerce: "learning_browser_commerce" }));
vi.mock("@backend/admin/access", () => ({ database: () => ({ withDatabase: (run: (db: ReturnType<MongoClient["db"]>) => Promise<unknown>) => run(fixture.client!.db(fixture.commerce)) }) }));
import { drainLearningProjections } from "../backend/learning/projection";
import { learningPool } from "../backend/learning/repository";

const target = process.env.THINKOVA_LEARNING_TEST_URI;
const mongo = process.env.THINKOVA_LEARNING_PROJECTION_TEST_URI;
const recoveryStudent = process.env.THINKOVA_LEARNING_RECOVERY_STUDENT;
const recoveryNamespace = process.env.THINKOVA_LEARNING_RECOVERY_NAMESPACE;
if (target && mongo) {
  const url = new URL(target);
  const expectedDatabase = recoveryNamespace ? `/thinkova_learning_recovery_${recoveryNamespace}` : "/thinkova_learning_browser";
  if (recoveryNamespace && (!/^\d{17}$/.test(recoveryNamespace) || !/^browser-student-[a-f\d]{8}$/.test(recoveryStudent ?? ""))) throw new Error("Use the timestamped isolated recovery databases and browser identity only.");
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "55440" || url.pathname !== expectedDatabase || mongo !== "mongodb://127.0.0.1:55442/?directConnection=true") throw new Error("Use the dedicated local fixture databases only.");
}

describe.skipIf(!target || !mongo)("isolated two-database learning projection", () => {
  beforeAll(async () => {
    vi.stubEnv("LEARNING_DATABASE_URL", target!);
    fixture.client = new MongoClient(mongo!, { serverSelectionTimeoutMS: 5000 });
    await fixture.client.connect();
    if (recoveryNamespace) fixture.commerce = `learning_recovery_${recoveryNamespace}_commerce`;
  });
  afterAll(async () => { await fixture.client?.close(); await learningPool().end(); vi.unstubAllEnvs(); });
  it.skipIf(recoveryNamespace)("reconciles PostgreSQL completions into a separate MongoDB projection and safely repeats", async () => {
    const { rows } = await learningPool().query("SELECT a.id,a.revision,a.student_id,x.amount FROM learning_attempts a JOIN learning_xp_transactions x ON x.attempt_id=a.id WHERE a.completed_at IS NOT NULL AND ($1::text IS NULL OR a.student_id=$1) ORDER BY a.updated_at DESC LIMIT 1", [recoveryStudent ?? null]);
    expect(rows.length).toBe(1);
    for (let i = 0; i < 100; i++) if ((await drainLearningProjections()) === 0) break;
    const row = rows[0]!;
    const projected = await fixture.client!.db("learning_browser_commerce").collection<{ _id: string }>("learning_progress_projections").findOne({ _id: row.id });
    expect(projected).toMatchObject({ revision: row.revision, studentId: row.student_id, step: 5, xp: row.amount });
    expect(await drainLearningProjections()).toBe(0);
    expect(await fixture.client!.db("learning_browser_commerce").collection<{ _id: string }>("learning_progress_projections").countDocuments({ _id: row.id })).toBe(1);
  });

  it.skipIf(!recoveryNamespace)("restores both snapshots and repairs one lost projection without duplicating a reward", async () => {
    const pg = learningPool();
    const commerce = fixture.client!.db(fixture.commerce);
    const schools = fixture.client!.db(`learning_recovery_${recoveryNamespace}_schools`);
    const projections = commerce.collection<{ _id: string; revision: number; xp: number }>("learning_progress_projections");
    const enrolment = await commerce.collection("enrollments").findOne({ studentId: recoveryStudent, status: "ENROLLED" });
    expect(enrolment).toBeTruthy();
    expect(await commerce.collection("students").countDocuments({ id: recoveryStudent })).toBe(1);
    expect(await schools.collection("batches").countDocuments({ id: enrolment!.cohortBatchId })).toBe(1);
    expect(await schools.collection("batch_course_assignments").countDocuments({ batchId: enrolment!.cohortBatchId, courseId: enrolment!.courseId })).toBe(1);
    const { rows } = await pg.query(`SELECT s.attempt_id,s.enrollment_id,s.course_id,s.revision,s.projection_state,
      (s.scope_intact AND s.checkpoint_intact AND s.rewards_intact AND s.completion_event_intact) IS TRUE AS intact,
      x.amount FROM learning_recovery_states s JOIN learning_xp_transactions x ON x.attempt_id=s.attempt_id
      WHERE s.student_id=$1 ORDER BY s.module_id`, [recoveryStudent]);
    expect(rows).toHaveLength(40);
    for (const row of rows) {
      expect(row).toMatchObject({ enrollment_id: enrolment!.id, course_id: enrolment!.courseId, projection_state: "acknowledged", intact: true });
      expect(await projections.findOne({ _id: row.attempt_id })).toMatchObject({ revision: row.revision, xp: row.amount, step: 5, enrollmentId: enrolment!.id });
    }
    const row = rows[0]!;
    expect((await projections.deleteOne({ _id: row.attempt_id })).deletedCount).toBe(1);
    expect(await drainLearningProjections()).toBe(0);
    expect(await projections.findOne({ _id: row.attempt_id })).toBeNull();
    await pg.query(`DELETE FROM learning_processed_events p USING learning_outbox_events e
      WHERE p.event_id=e.id AND p.consumer='mongo-learning' AND e.attempt_id=$1`, [row.attempt_id]);
    expect(await drainLearningProjections()).toBeGreaterThan(0);
    expect(await drainLearningProjections()).toBe(0);
    expect(await projections.findOne({ _id: row.attempt_id })).toMatchObject({ revision: row.revision, xp: row.amount, step: 5 });
    expect(await projections.countDocuments({ _id: row.attempt_id })).toBe(1);
    expect((await pg.query("SELECT count(*)::int AS count FROM learning_xp_transactions WHERE attempt_id=$1", [row.attempt_id])).rows[0].count).toBe(1);
    expect((await pg.query("SELECT count(*)::int AS count FROM learning_badge_transactions WHERE attempt_id=$1", [row.attempt_id])).rows[0].count).toBe(1);
  });
});
