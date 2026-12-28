import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { ROADMAP_WEEKS, type RoadmapModule } from "@shared/data/roadmap-modules";
import { initialCheckpoint, learningCourseId, pilotModuleId, type LearningAttempt, type LearningCheckpoint } from "@shared/lib/learning-checkpoint";
import { firstIncompleteWeekBefore, prerequisiteWeekModuleIds } from "@shared/lib/learning-progression";
import { evaluateGame, validCheckpoint } from "./evaluate";

let pool: Pool | undefined;
export function learningPool() {
  const connectionString = process.env.LEARNING_DATABASE_URL;
  if (!connectionString) throw new Error("Learning database unavailable");
  return pool ??= new Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000 });
}

export type LearningScope = { enrollmentId: string; studentId: string };
const definitions = new Map(ROADMAP_WEEKS.flatMap(week => week.modules).map(module => [module.id, module]));
const version = 1;
export function managedModuleIds() {
  const configured = process.env.LEARNING_MANAGED_MODULES?.split(",").map(id => id.trim()).filter(Boolean) ?? [pilotModuleId];
  return configured.includes("all") ? [...definitions.keys()] : configured.filter(id => definitions.has(id));
}

export async function readModuleDefinition(moduleId: string): Promise<RoadmapModule | undefined> {
  const { rows } = await learningPool().query("SELECT definition FROM learning_module_versions WHERE course_id=$1 AND module_id=$2 AND version=$3", [learningCourseId, moduleId, version]);
  return rows[0]?.definition ?? definitions.get(moduleId);
}

type AttemptRow = Omit<LearningAttempt, "gameCorrect" | "gameTotal" | "quizCorrect" | "quizTotal"> & { definition: RoadmapModule };
const attemptSelect = `SELECT a.id, a.module_id AS "moduleId", a.revision, a.checkpoint,
    a.completed_at IS NOT NULL AS completed, COALESCE(x.amount, 0) AS xp,
    ARRAY(SELECT badge_id FROM learning_badge_transactions WHERE attempt_id=a.id) AS badges
    , v.definition FROM learning_attempts a JOIN learning_module_versions v USING(course_id,module_id,version)
    LEFT JOIN learning_xp_transactions x ON x.attempt_id=a.id`;

function toAttempt({ definition: module, ...attempt }: AttemptRow): LearningAttempt {
  const game = evaluateGame(module, attempt.checkpoint.game);
  return { ...attempt,
    gameCorrect: game.correct,
    gameTotal: game.total,
    quizCorrect: module.check.questions.filter(question => attempt.checkpoint.quiz[question.id] === question.correctId).length,
    quizTotal: module.check.questions.length,
  };
}

async function view(client: PoolClient, id: string): Promise<LearningAttempt> {
  const { rows } = await client.query<AttemptRow>(`${attemptSelect} WHERE a.id=$1`, [id]);
  return toAttempt(rows[0]!);
}

export async function readAttempt(scope: LearningScope, moduleId = pilotModuleId): Promise<LearningAttempt | null> {
  const client = await learningPool().connect();
  try {
    const { rows } = await client.query<AttemptRow>(`${attemptSelect} WHERE a.enrollment_id=$1 AND a.student_id=$2 AND a.course_id=$3 AND a.module_id=$4 AND a.version=$5`, [scope.enrollmentId, scope.studentId, learningCourseId, moduleId, version]);
    return rows[0] ? toAttempt(rows[0]) : null;
  } finally { client.release(); }
}

export async function readAttempts(scope: LearningScope): Promise<LearningAttempt[]> {
  const client = await learningPool().connect();
  try {
    const { rows } = await client.query<AttemptRow>(`${attemptSelect} WHERE a.enrollment_id=$1 AND a.student_id=$2 AND a.course_id=$3 AND a.version=$4 ORDER BY a.module_id`, [scope.enrollmentId, scope.studentId, learningCourseId, version]);
    return rows.map(toAttempt);
  } finally { client.release(); }
}

async function findBlockingWeek(client: PoolClient, scope: LearningScope, weekNumber: number): Promise<number | null> {
  const prereqIds = prerequisiteWeekModuleIds(weekNumber);
  if (!prereqIds.length) return null;
  const { rows } = await client.query<{ module_id: string }>(
    `SELECT module_id FROM learning_attempts
     WHERE enrollment_id=$1 AND student_id=$2 AND course_id=$3 AND version=$4
       AND module_id = ANY($5::text[]) AND completed_at IS NOT NULL`,
    [scope.enrollmentId, scope.studentId, learningCourseId, version, prereqIds],
  );
  return firstIncompleteWeekBefore(weekNumber, rows.map(row => row.module_id));
}

export async function readBlockingWeek(scope: LearningScope, moduleId: string): Promise<number | null> {
  const definition = definitions.get(moduleId);
  if (!definition || definition.weekNumber <= 1) return null;
  const client = await learningPool().connect();
  try {
    return await findBlockingWeek(client, scope, definition.weekNumber);
  } finally { client.release(); }
}

export async function saveAttempt(scope: LearningScope, revision: number, checkpoint: LearningCheckpoint, moduleId = pilotModuleId) {
  const definition = definitions.get(moduleId);
  if (!definition) throw new Error("Unknown module");
  const client = await learningPool().connect();
  try {
    await client.query("BEGIN");
    const blockingWeek = await findBlockingWeek(client, scope, definition.weekNumber);
    if (blockingWeek !== null) {
      await client.query("ROLLBACK");
      return { locked: true as const, blockingWeek };
    }
    await client.query("INSERT INTO learning_course_versions(course_id,version,title) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [learningCourseId, version, "AI for Young Creators"]);
    await client.query("INSERT INTO learning_enrolments(enrollment_id,student_id,course_id,course_version) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [scope.enrollmentId, scope.studentId, learningCourseId, version]);
    const match = await client.query("SELECT 1 FROM learning_enrolments WHERE enrollment_id=$1 AND student_id=$2 AND course_id=$3 AND course_version=$4", [scope.enrollmentId, scope.studentId, learningCourseId, version]);
    if (!match.rowCount) throw new Error("Invalid learning enrolment scope");
    await client.query("INSERT INTO learning_module_versions VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [learningCourseId, moduleId, version, JSON.stringify(definition)]);
    await client.query(`INSERT INTO learning_attempts(id,enrollment_id,student_id,course_id,module_id,version,checkpoint)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [randomUUID(), scope.enrollmentId, scope.studentId, learningCourseId, moduleId, version, JSON.stringify(initialCheckpoint)]);
    const { rows } = await client.query(`SELECT a.*, v.definition FROM learning_attempts a JOIN learning_module_versions v USING(course_id,module_id,version)
      WHERE enrollment_id=$1 AND student_id=$2 AND course_id=$3 AND module_id=$4 AND version=$5 FOR UPDATE OF a`, [scope.enrollmentId, scope.studentId, learningCourseId, moduleId, version]);
    const row = rows[0];
    if (!row) throw new Error("Invalid learning scope");
    if (row.completed_at) {
      const result = await view(client, row.id);
      await client.query("COMMIT");
      return { attempt: result };
    }
    if (row.revision !== revision || !validCheckpoint(row.checkpoint, checkpoint, row.definition as RoadmapModule)) {
      const result = await view(client, row.id);
      await client.query("ROLLBACK");
      return { attempt: result, conflict: true };
    }
    await client.query(`UPDATE learning_attempts SET checkpoint=$2, revision=revision+1, updated_at=now(),
      completed_at=CASE WHEN $3 THEN now() ELSE NULL END WHERE id=$1`, [row.id, JSON.stringify(checkpoint), checkpoint.step === 5]);
    await client.query("INSERT INTO learning_attempt_events(attempt_id,revision,checkpoint) VALUES ($1,$2,$3)", [row.id, revision + 1, JSON.stringify(checkpoint)]);
    if (checkpoint.step === 5) {
      await client.query("INSERT INTO learning_xp_transactions(attempt_id,amount) VALUES ($1,$2)", [row.id, row.definition.xpReward]);
      const badgeId = moduleId === pilotModuleId ? "rule-or-ai-completed-v1" : `module-${moduleId}-completed-v${version}`;
      await client.query("INSERT INTO learning_badge_definitions(badge_id,title,criteria) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [badgeId, `${row.definition.title} completion badge`, JSON.stringify({ moduleId, version, requiresCompletion: true })]);
      await client.query("INSERT INTO learning_badge_transactions(attempt_id,badge_id) VALUES ($1,$2)", [row.id, badgeId]);
    }
    const result = await view(client, row.id);
    await client.query(`INSERT INTO learning_outbox_events(attempt_id,revision,event_type,payload) VALUES ($1,$2,$3,$4)`, [row.id, result.revision, result.completed ? "module_completed" : "checkpoint_saved", JSON.stringify({ studentId: scope.studentId, enrollmentId: scope.enrollmentId, courseId: learningCourseId, moduleId, xp: result.xp, badges: result.badges, step: result.checkpoint.step })]);
    await client.query("COMMIT");
    return { attempt: result };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
