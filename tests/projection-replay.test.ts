import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MongoClient } from "mongodb";
import { Pool } from "pg";
import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";
import { initialCheckpoint } from "@shared/lib/learning-checkpoint";
import { drainLearningProjections } from "@backend/learning/projection";
import { learningPool, readModuleState, saveAttempt } from "@backend/learning/repository";

const fixture = vi.hoisted(() => ({ client: undefined as MongoClient | undefined, name: "" }));
vi.mock("@backend/admin/access", () => ({
  database: () => ({ withDatabase: (run: (db: ReturnType<MongoClient["db"]>) => Promise<void>) =>
    run(fixture.client!.db(fixture.name)) }),
}));

const pg = process.env.THINKOVA_LEARNING_TEST_URI;
const mongo = process.env.THINKOVA_CLASS_TEST_MONGO_URI;
it.skipIf(!pg || !mongo || process.env.THINKOVA_STRESS !== "1")("replays a partially applied bulk projection after MongoDB rejects the second revision", async () => {
  if (pg !== "postgresql://postgres@127.0.0.1:55439/postgres" ||
      !mongo?.match(/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/)) throw Error("Local fixtures required");
  const name = "replay_" + randomUUID().replaceAll("-", "");
  fixture.name = name;
  fixture.client = new MongoClient(mongo);
  const db = fixture.client.db(name);
  const owner = new Pool({ connectionString: pg });
  await owner.query("CREATE DATABASE " + name);
  vi.stubEnv("LEARNING_DATABASE_URL", new URL("/" + name, pg).href);
  const pool = learningPool();
  try {
    for (const file of ["schema.sql", "002-foundation.sql", "003-recovery-integrity.sql"])
      await pool.query(readFileSync(new URL("../backend/learning/" + file, import.meta.url), "utf8"));
    const module = ROADMAP_WEEKS[0]!.modules[0]!;
    const scope = { enrollmentId: "fixture-term", studentId: "fixture-learner" };
    const hook = module.hook.options[0]!.id;
    for (const step of [1, 2]) {
      const result = await saveAttempt(scope, step - 1, { ...initialCheckpoint, step, hook }, module.id);
      expect(result.attempt?.revision).toBe(step);
    }
    const migration = readFileSync(new URL("../backend/learning/004-projection-queue.sql", import.meta.url), "utf8");
    await pool.query(migration);
    await pool.query(migration);
    const pending = async () => (await pool.query("SELECT event_id FROM learning_mongo_pending")).rowCount;
    expect(await pending()).toBe(2);
    const rows = await db.createCollection("learning_progress_projections", { validator: { revision: { $lt: 2 } } });
    expect(await drainLearningProjections()).toBe(0);
    expect((await rows.findOne({}))?.revision).toBe(1);
    expect((await pool.query("SELECT * FROM learning_processed_events")).rowCount).toBe(0);
    await db.command({ collMod: rows.collectionName, validator: {} });
    expect(await drainLearningProjections()).toBe(2);
    expect(await drainLearningProjections()).toBe(0);
    expect(await rows.countDocuments()).toBe(1);
    expect(await rows.findOne({})).toMatchObject({ revision: 2, ...scope });
    expect((await pool.query("SELECT * FROM learning_processed_events")).rowCount).toBe(2);
    expect(await pending()).toBe(0);
    await pool.query("DELETE FROM learning_processed_events WHERE consumer='mongo-learning'");
    expect(await pending()).toBe(2);
    expect(await drainLearningProjections()).toBe(2);
    expect(await pending()).toBe(0);
    expect((await rows.findOne({}))?.revision).toBe(2);
    // With the indexed queue installed, only one concurrent revision can win.
    const checkpoint = { ...initialCheckpoint, step: 2 as const, hook };
    const writes = await Promise.all([0, 1].map(() => saveAttempt(scope, 2, checkpoint, module.id)));
    expect(writes.filter(result => result.conflict)).toHaveLength(1);
    expect(await pending()).toBe(1);
    expect(await drainLearningProjections()).toBe(1);
    expect((await rows.findOne({}))?.revision).toBe(3);
    const states = await Promise.all([
      readModuleState({ ...scope, enrollmentId: "other" }, module.id),
      readModuleState(scope, module.id),
      readModuleState({ ...scope, studentId: "other" }, module.id),
    ]);
    expect(states.map(state => state.attempt?.revision)).toEqual([undefined, 3, undefined]);
  } finally {
    await pool.end();
    await owner.query("DROP DATABASE " + name);
    await owner.end();
    await db.dropDatabase();
    await fixture.client.close();
    vi.unstubAllEnvs();
  }
}, 30000);
