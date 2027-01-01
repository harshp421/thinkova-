import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { ROADMAP_WEEKS } from "@shared/data/roadmap-modules";
import { initialCheckpoint } from "@shared/lib/learning-checkpoint";
import { firstIncompleteWeekBefore, isWeekUnlocked, prerequisiteWeekModuleIds } from "@shared/lib/learning-progression";
import { evaluateGame, validCheckpoint } from "../backend/learning/evaluate";

const fixture = vi.hoisted(() => ({ role: "PARENT", userId: "parent-a", student: "learner-a" }));
vi.mock("@backend/lib/auth-session", () => ({ getSessionFromRequest: async () => ({ role: fixture.role, userId: fixture.userId }) }));
vi.mock("@backend/database/client", () => ({ dbManager: {
  commerce: {
    getStudentById: async (id: string) => ({ id, parentUserId: id === fixture.student ? "parent-a" : "parent-b" }),
    getEnrollmentsByStudentId: async (id: string) => [{ id: "enrollment-" + id, studentId: id, status: "ENROLLED", courseId: "ai-study-helper", cohortBatchId: "batch-a", enrolledAt: new Date() }],
  }, schools: { getBatch: async () => ({ tutorId: "tutor-a" }), getTutor: async () => ({ userId: "tutor-a", status: "ACTIVE" }) },
} }));
import { GET, POST } from "../backend/app/api/learning/games/route";
import { learningPool, saveAttempt } from "../backend/learning/repository";
import { drainLearningProjections } from "../backend/learning/projection";

const module = ROADMAP_WEEKS[0]!.modules[0]!;
const hook = module.hook.options[0]!.id;
const game = Object.fromEntries(module.play.ruleOrAiItems!.map(item => [item.id, item.answer]));
const quiz = Object.fromEntries(module.check.questions.map(question => [question.id, question.correctId]));
it("rejects skipped steps and invalid quiz completion", () => {
  expect(validCheckpoint(initialCheckpoint, { step: 5, hook, game, quiz }, module)).toBe(false);
  expect(validCheckpoint({ step: 4, hook, game, quiz: {} }, { step: 5, hook, game, quiz: {} }, module)).toBe(false);
});

it("locks week 2 and later until every module of all prior weeks is complete", () => {
  const week1Ids = ROADMAP_WEEKS[0]!.modules.map(item => item.id);
  const partialWeek1 = week1Ids.slice(0, -1);

  expect(prerequisiteWeekModuleIds(1)).toEqual([]);
  expect(prerequisiteWeekModuleIds(2)).toEqual(week1Ids);
  expect(isWeekUnlocked(1, [])).toBe(true);
  expect(isWeekUnlocked(2, [])).toBe(false);
  expect(isWeekUnlocked(2, partialWeek1)).toBe(false);
  expect(firstIncompleteWeekBefore(2, partialWeek1)).toBe(1);
  expect(isWeekUnlocked(2, week1Ids)).toBe(true);
  expect(firstIncompleteWeekBefore(2, week1Ids)).toBeNull();
  expect(isWeekUnlocked(3, week1Ids)).toBe(false);
  expect(firstIncompleteWeekBefore(3, week1Ids)).toBe(2);
  expect(isWeekUnlocked(2, [], 1)).toBe(true);
  expect(isWeekUnlocked(3, [], 1)).toBe(false);
});

it("validates the five existing game types using module-specific choices", () => {
  const [rule, training, problem, privacy, map] = ROADMAP_WEEKS[0]!.modules;
  const cases = [
    [rule!, Object.fromEntries(rule!.play.ruleOrAiItems!.map(item => [item.id,item.answer]))],
    [training!, { "card-0": "blue:circle:Blip", tested: "yes" }],
    [problem!, Object.fromEntries(problem!.play.problemGroups!.map(group => [group.id,group.choices[0]!.id]))],
    [privacy!, Object.fromEntries(privacy!.play.privacyItems!.map(item => [item.id,item.answer]))],
    [map!, Object.fromEntries(map!.play.pledgeItems!.map((_,index) => [String(index),"yes"]))],
  ] as const;
  for (const [definition, choices] of cases) {
    expect(evaluateGame(definition, choices)).toMatchObject({ valid: true, complete: true });
    expect(evaluateGame(definition, {})).toMatchObject({ complete: false });
    expect(evaluateGame(definition, { ...choices, invalid: "arbitrary" })).toMatchObject({ valid: false });
  }
});

const uri = process.env.THINKOVA_LEARNING_TEST_URI;
if (uri) {
  const target = new URL(uri);
  const disposable = target.protocol === "postgresql:" && target.hostname === "127.0.0.1" && ((target.port === "55439" && target.pathname === "/postgres") || (target.port === "55440" && target.pathname === "/thinkova_learning_browser" && target.username === "thinkova_learning_runtime"));
  if (!disposable) throw new Error("Use the isolated learning test database only.");
}

describe.skipIf(!uri)("PostgreSQL learning API lifecycle", () => {
  beforeAll(async () => {
    vi.stubEnv("LEARNING_DATABASE_URL", uri!);
    fixture.student = "learner-" + randomUUID();
    if (new URL(uri!).port === "55439") {
      await learningPool().query(readFileSync(new URL("../backend/learning/schema.sql", import.meta.url), "utf8"));
      await learningPool().query(readFileSync(new URL("../backend/learning/002-foundation.sql", import.meta.url), "utf8"));
      await learningPool().query(readFileSync(new URL("../backend/learning/003-recovery-integrity.sql", import.meta.url), "utf8"));
    }
  });
  afterAll(async () => { await learningPool().end(); vi.unstubAllEnvs(); });
  const request = (studentId = fixture.student) => new NextRequest(`http://127.0.0.1/api/learning/games?studentId=${studentId}&courseId=ai-study-helper`);
  const submit = (revision: number, step: number) => POST(new NextRequest("http://127.0.0.1/api/learning/games", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studentId: fixture.student, courseId: "ai-study-helper", revision, checkpoint: { step, hook, game: step >= 4 ? game : {}, quiz: step === 5 ? quiz : {} } }),
  }));
  it("resumes checkpoints, awards once, and isolates the learner, tutor and admin reads", async () => {
    expect((await (await GET(request())).json()).attempt).toBeNull();
    for (let step = 1; step <= 4; step++) expect((await submit(step - 1, step)).status).toBe(200);
    const checkpoint = await (await GET(request())).json();
    expect(checkpoint.attempt.checkpoint.step).toBe(4);
    const [first, retry] = await Promise.all([submit(4, 5), submit(4, 5)]);
    for (const result of [first, retry]) {
      expect(result.status).toBe(200);
      expect((await result.json()).attempt).toMatchObject({ completed: true, xp: module.xpReward, badges: ["rule-or-ai-completed-v1"], gameCorrect: module.play.ruleOrAiItems!.length, quizCorrect: module.check.questions.length });
    }
    expect((await GET(request("learner-b"))).status).toBe(404);
    fixture.role = "TUTOR"; fixture.userId = "other-tutor";
    expect((await GET(request())).status).toBe(404);
    fixture.userId = "tutor-a";
    expect((await (await GET(request())).json()).attempt.xp).toBe(module.xpReward);
    expect((await submit(5, 5)).status).toBe(403);
    fixture.role = "SUPER_ADMIN"; fixture.userId = "admin-a";
    expect((await (await GET(request())).json()).attempt.completed).toBe(true);
    expect((await (await GET(request("learner-b"))).json()).attempt).toBeNull();
    const count = await learningPool().query("SELECT count(*)::int AS count FROM learning_xp_transactions x JOIN learning_attempts a ON a.id=x.attempt_id WHERE a.student_id=$1", [fixture.student]);
    expect(count.rows[0].count).toBe(1);
    const outbox = await learningPool().query("SELECT count(*)::int AS count FROM learning_outbox_events o JOIN learning_attempts a ON a.id=o.attempt_id WHERE a.student_id=$1 AND event_type='module_completed'", [fixture.student]);
    expect(outbox.rows[0].count).toBe(1);
    const summary = await learningPool().query("SELECT completed_modules,xp,badges FROM learning_student_summary WHERE student_id=$1", [fixture.student]);
    expect(summary.rows[0]).toMatchObject({ completed_modules: 1, xp: module.xpReward, badges: 1 });
  });

  it("keeps attempts and rewards independent across every published roadmap module", async () => {
    fixture.role = "PARENT";
    fixture.userId = "parent-a";
    vi.stubEnv("LEARNING_MANAGED_MODULES", "all");
    const modules = ROADMAP_WEEKS.flatMap(week => week.modules).filter(definition => definition.id !== module.id);
    const attemptIds = new Set<string>();
    for (const definition of modules) {
      const game = definition.gameType === "train-and-test" ? { "card-0": "blue:circle:Blip", tested: "yes" }
        : definition.gameType === "rule-or-ai" ? Object.fromEntries(definition.play.ruleOrAiItems!.map(item => [item.id,item.answer]))
        : definition.gameType === "privacy-shield" ? Object.fromEntries(definition.play.privacyItems!.map(item => [item.id,item.answer]))
        : definition.gameType === "problem-picker" ? Object.fromEntries(definition.play.problemGroups!.map(group => [group.id,group.choices[0]!.id]))
        : Object.fromEntries(definition.play.pledgeItems!.map((_,index) => [String(index),"yes"]));
      const answers = Object.fromEntries(definition.check.questions.map(question => [question.id,question.correctId]));
      for (let step = 1; step <= 5; step++) {
        const result = await POST(new NextRequest("http://127.0.0.1/api/learning/games", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studentId: fixture.student, courseId: "ai-study-helper", moduleId: definition.id, revision: step - 1, checkpoint: { step, hook: definition.hook.options[0]!.id, game: step >= 4 ? game : {}, quiz: step === 5 ? answers : {} } }) }));
        expect(result.status, `${definition.id} (${definition.gameType}), step ${step}`).toBe(200);
        if (step === 5) {
          const data = await result.json();
          expect(data.attempt).toMatchObject({ moduleId: definition.id, completed: true, xp: definition.xpReward });
          expect(attemptIds.has(data.attempt.id)).toBe(false);
          attemptIds.add(data.attempt.id);
        }
      }
    }
    const result = await GET(new NextRequest(`http://127.0.0.1/api/learning/games?studentId=${fixture.student}&courseId=ai-study-helper&summary=1`));
    const summary = await result.json();
    expect(summary.attempts.filter((attempt: { completed: boolean }) => attempt.completed)).toHaveLength(modules.length + 1);
    const integrity = await learningPool().query(`SELECT count(*)::int AS count FROM learning_recovery_states
      WHERE student_id=$1 AND (scope_intact AND checkpoint_intact AND rewards_intact AND completion_event_intact) IS NOT TRUE`, [fixture.student]);
    expect(integrity.rows[0].count).toBe(0);
  });

  it.skipIf(process.env.THINKOVA_STRESS !== "1" || !uri?.includes(":55439/"))(
    "persists concurrent checkpoints and drains the outbox without duplicate rewards",
    async () => {
      const prefix = "stress-" + randomUUID();
      const learners = Number(process.env.THINKOVA_LOAD_LEARNERS ?? 48);
      if (!Number.isInteger(learners) || learners < 1 || learners > 500) throw Error("Invalid local load size");
      const scopes = Array.from({ length: learners }, (_, index) => ({
        studentId: prefix + "-" + index,
        enrollmentId: prefix + "-enrolment-" + index,
      }));
      const times: number[] = [];
      const started = performance.now();
      const attempts = await Promise.all(scopes.map(async scope => {
        const checkpoint = (step: number) => ({
          step, hook, game: step >= 4 ? game : {}, quiz: step === 5 ? quiz : {},
        });
        for (let step = 1; step <= 4; step++) {
          const start = performance.now();
          expect((await saveAttempt(scope, step - 1, checkpoint(step), module.id)).conflict).toBeUndefined();
          times.push(performance.now() - start);
        }
        const start = performance.now();
        const [finish, retry] = await Promise.all([
          saveAttempt(scope, 4, checkpoint(5), module.id),
          saveAttempt(scope, 4, checkpoint(5), module.id),
        ]);
        times.push(performance.now() - start);
        expect(finish.attempt).toMatchObject({ completed: true, xp: module.xpReward });
        expect(retry.attempt).toEqual(finish.attempt);
        if (!finish.attempt) throw new Error("Expected saved learning attempt");
        return finish.attempt;
      }));
      expect(new Set(attempts.map(attempt => attempt.id)).size).toBe(scopes.length);
      const wallMs = Math.round(performance.now() - started);
      const revisions = new Map<string, number>();
      const write: NonNullable<Parameters<typeof drainLearningProjections>[0]> = async event => {
        revisions.set(event.attempt_id, Math.max(event.revision, revisions.get(event.attempt_id) ?? 0));
      };
      let batches = 0;
      const drainStarted = performance.now();
      const maxBatches = 100 + Math.ceil(learners / 4);
      while (batches < maxBatches && await drainLearningProjections(write)) batches++;
      expect(batches).toBeLessThan(maxBatches);
      expect(await drainLearningProjections(write)).toBe(0);
      for (const attempt of attempts) expect(revisions.get(attempt.id)).toBe(5);
      const { rows } = await learningPool().query(
        `SELECT count(*)::int AS attempts,
          count(*) FILTER (WHERE (scope_intact AND checkpoint_intact AND rewards_intact AND completion_event_intact) IS NOT TRUE)::int AS violations
          FROM learning_recovery_states WHERE student_id = ANY($1::text[])`,
        [scopes.map(scope => scope.studentId)],
      );
      expect(rows[0]).toEqual({ attempts: scopes.length, violations: 0 });
      times.sort((a, b) => a - b);
      console.info("LEARNING_STRESS", {
        learners: scopes.length, wallMs, checkpointStages: times.length, duplicateCompletions: scopes.length,
        checkpointP95Ms: Math.round(times[Math.ceil(times.length * 0.95) - 1]!),
        drainBatches: batches, drainMs: Math.round(performance.now() - drainStarted),
      });
    }, 60000,
  );

  it("keeps one checkpoint when two requests create the same attempt", async () => {
    const scope = { enrollmentId: "race-" + randomUUID(), studentId: fixture.student };
    const checkpoint = { ...initialCheckpoint, step: 1, hook };
    const saves = await Promise.all([
      saveAttempt(scope, 0, checkpoint, module.id),
      saveAttempt(scope, 0, checkpoint, module.id),
    ]);
    expect(saves.filter(result => result.conflict)).toHaveLength(1);
    expect(saves[0]?.attempt).toEqual(saves[1]?.attempt);
    expect(saves[0]?.attempt).toMatchObject({ revision: 1, xp: 0, badges: [] });
    await expect(saveAttempt({ ...scope, studentId: "other-learner" }, 1, checkpoint, module.id))
      .rejects.toThrow("Invalid learning scope");
    const { rows } = await learningPool().query(
      "SELECT count(*)::int AS count FROM learning_attempt_events WHERE attempt_id=$1",
      [saves[0]?.attempt?.id],
    );
    expect(rows[0].count).toBe(1);
  });
});
