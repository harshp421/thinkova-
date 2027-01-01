import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { ROADMAP_WEEKS, type RoadmapModule } from "@shared/data/roadmap-modules";
import { initialCheckpoint, learningCourseId, pilotModuleId, type LearningAttempt, type LearningCheckpoint } from "@shared/lib/learning-checkpoint";
import { firstIncompleteWeekBefore, prerequisiteWeekModuleIds } from "@shared/lib/learning-progression";
import { evaluateGame, validCheckpoint } from "./evaluate";

let pool: Pool | undefined;
export function learningPoolConfig() {
  const max = Number(process.env.LEARNING_POOL_MAX ?? 20);
  if (!Number.isInteger(max) || max < 1 || max > 100) throw new Error("Invalid LEARNING_POOL_MAX");
  const connectionTimeoutMillis = Number(process.env.LEARNING_POOL_CONNECTION_TIMEOUT_MS ?? 5000);
  if (!Number.isInteger(connectionTimeoutMillis) || connectionTimeoutMillis < 1000 || connectionTimeoutMillis > 30000) {
    throw new Error("Invalid LEARNING_POOL_CONNECTION_TIMEOUT_MS");
  }
  return { max, connectionTimeoutMillis, idleTimeoutMillis: 30_000 };
}

export function learningPool() {
  const connectionString = process.env.LEARNING_DATABASE_URL;
  if (!connectionString) throw new Error("Learning database unavailable");
  if (pool) return pool;
  pool = new Pool({ connectionString, ...learningPoolConfig() });
  pool.on("error", () => console.warn("[Learning] Idle database connection lost"));
  return pool;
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
  return {
    ...attempt,
    gameCorrect: game.correct,
    gameTotal: game.total,
    quizCorrect: module.check.questions.filter(question => attempt.checkpoint.quiz[question.id] === question.correctId).length,
    quizTotal: module.check.questions.length,
  };
}

type ModuleSnapshot = {
  attempt: LearningAttempt | null;
  definition: RoadmapModule | undefined;
  blockingWeek: number | null;
};
type SnapshotRequest = {
  scope: LearningScope;
  resolve: (state: ModuleSnapshot) => void;
  reject: (error: unknown) => void;
};
const snapshots = new Map<string, SnapshotRequest[]>();

// Group requests for the same module during one event-loop turn. Use an
// ordinal for each pair, never independent IN lists for students and terms.
async function fetchSnapshots(moduleId: string, group: SnapshotRequest[]) {
  const fallback = definitions.get(moduleId);
  const week = fallback?.weekNumber ?? 1;
  const { rows } = await learningPool().query<{
    attempt: Omit<AttemptRow, "definition"> | null; definition: RoadmapModule | null; completed: string[];
  }>(`SELECT
    (SELECT row_to_json(a0) FROM (
      SELECT a.id, a.module_id AS "moduleId", a.revision, a.checkpoint,
        a.completed_at IS NOT NULL AS completed, COALESCE(x.amount, 0) AS xp,
        ARRAY(SELECT badge_id FROM learning_badge_transactions WHERE attempt_id=a.id) AS badges
      FROM learning_attempts a LEFT JOIN learning_xp_transactions x ON x.attempt_id=a.id
      WHERE a.enrollment_id=r.term AND a.student_id=r.student AND a.course_id=$3
        AND a.module_id=$4 AND a.version=$5) a0) AS attempt,
    (SELECT definition FROM learning_module_versions WHERE course_id=$3 AND module_id=$4 AND version=$5) AS definition,
    ARRAY(SELECT module_id FROM learning_attempts WHERE enrollment_id=r.term AND student_id=r.student
      AND course_id=$3 AND version=$5 AND completed_at IS NOT NULL AND module_id=ANY($6::text[])) AS completed
    FROM unnest($1::text[], $2::text[]) WITH ORDINALITY r(term,student,ord) ORDER BY r.ord`,
    [group.map(r => r.scope.enrollmentId), group.map(r => r.scope.studentId),
      learningCourseId, moduleId, version, prerequisiteWeekModuleIds(week)]);
  if (rows.length !== group.length) throw Error("Incomplete module snapshot");
  rows.forEach((row, i) => {
    const definition = row.definition ?? fallback;
    group[i]!.resolve({
      attempt: row.attempt && row.definition ? toAttempt({ ...row.attempt, definition: row.definition }) : null,
      definition,
      blockingWeek: week > 1 ? firstIncompleteWeekBefore(week, row.completed) : null,
    });
  });
}

export function readModuleState(scope: LearningScope, moduleId: string): Promise<ModuleSnapshot> {
  let group = snapshots.get(moduleId);
  if (!group || group.length >= 32) {
    const next: SnapshotRequest[] = [];
    snapshots.set(moduleId, next);
    group = next;
    setImmediate(() => {
      if (snapshots.get(moduleId) === next) snapshots.delete(moduleId);
      fetchSnapshots(moduleId, next).catch(error => next.forEach(request => request.reject(error)));
    });
  }
  return new Promise((resolve, reject) => group.push({ scope, resolve, reject }));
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

type LockedAttempt = Pick<LearningAttempt, "id" | "checkpoint" | "revision"> & {
  completed_at: Date | null;
  definition: RoadmapModule;
};

async function lockAttempt(client: PoolClient, scope: LearningScope, moduleId: string) {
  const { rows } = await client.query<LockedAttempt>(`SELECT a.id,a.checkpoint,a.revision,a.completed_at,v.definition
    FROM learning_attempts a JOIN learning_module_versions v USING(course_id,module_id,version)
    JOIN learning_enrolments e ON (e.enrollment_id,e.student_id,e.course_id,e.course_version) =
      (a.enrollment_id,a.student_id,a.course_id,a.version)
    WHERE a.enrollment_id=$1 AND a.student_id=$2 AND a.course_id=$3 AND a.module_id=$4 AND a.version=$5 FOR UPDATE OF a`,
    [scope.enrollmentId, scope.studentId, learningCourseId, moduleId, version]);
  return rows[0];
}

export async function saveAttempt(scope: LearningScope, revision: number, checkpoint: LearningCheckpoint, moduleId = pilotModuleId) {
  const definition = definitions.get(moduleId);
  if (!definition) throw new Error("Unknown module");
  // For existing in-progress attempts, compare-and-set the validated revision.
  // History and the outbox commit in that same statement. Keep the locked
  // path below for first saves, races, version mismatches and all rewards.
  if (revision > 0 && checkpoint.step < 5) {
    const state = await readModuleState(scope, moduleId);
    const current = state.attempt;
    if (current && state.definition && !state.blockingWeek && !current.completed &&
        current.revision === revision && validCheckpoint(current.checkpoint, checkpoint, state.definition)) {
      const result = toAttempt({ id: current.id, moduleId, definition: state.definition,
        checkpoint, revision: revision + 1, completed: false, xp: 0, badges: [] });
      const saved = await learningPool().query(`WITH saved AS (
          UPDATE learning_attempts a SET checkpoint=$2,revision=a.revision+1,updated_at=now()
          FROM learning_enrolments e
          WHERE a.id=$1 AND a.revision=$3 AND a.completed_at IS NULL
            AND a.enrollment_id=$4 AND a.student_id=$5 AND a.course_id=$6 AND a.module_id=$7 AND a.version=$8
            AND (e.enrollment_id,e.student_id,e.course_id,e.course_version) =
                (a.enrollment_id,a.student_id,a.course_id,a.version)
          RETURNING a.id,a.revision,a.checkpoint
        ), history AS (
          INSERT INTO learning_attempt_events(attempt_id,revision,checkpoint)
          SELECT id,revision,checkpoint FROM saved RETURNING attempt_id,revision
        )
        INSERT INTO learning_outbox_events(attempt_id,revision,event_type,payload)
        SELECT attempt_id,revision,'checkpoint_saved',$9 FROM history`,
        [current.id, JSON.stringify(checkpoint), revision, scope.enrollmentId, scope.studentId, learningCourseId,
          moduleId, version, JSON.stringify({ ...scope, courseId: learningCourseId, moduleId, xp: 0, badges: [], step: checkpoint.step })]);
      if (saved.rowCount === 1) return { attempt: result };
    }
  }
  const client = await learningPool().connect();
  try {
    await client.query("BEGIN");
    const blockingWeek = await findBlockingWeek(client, scope, definition.weekNumber);
    if (blockingWeek !== null) {
      await client.query("ROLLBACK");
      return { locked: true as const, blockingWeek };
    }
    let row = await lockAttempt(client, scope, moduleId);
    if (!row) {
      await client.query(`WITH course AS (
          INSERT INTO learning_course_versions(course_id,version,title)
          VALUES ($4,$6,'AI for Young Creators') ON CONFLICT DO NOTHING
        ), enrolment AS (
          INSERT INTO learning_enrolments(enrollment_id,student_id,course_id,course_version)
          VALUES ($2,$3,$4,$6) ON CONFLICT DO NOTHING
        ), module AS (
          INSERT INTO learning_module_versions(course_id,module_id,version,definition)
          VALUES ($4,$5,$6,$8) ON CONFLICT DO NOTHING
        )
        INSERT INTO learning_attempts(id,enrollment_id,student_id,course_id,module_id,version,checkpoint)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [randomUUID(), scope.enrollmentId, scope.studentId, learningCourseId, moduleId, version,
        JSON.stringify(initialCheckpoint), JSON.stringify(definition)]);
      row = await lockAttempt(client, scope, moduleId);
    }
    if (!row) throw new Error("Invalid learning scope");
    if (row.completed_at) {
      const result = await view(client, row.id);
      await client.query("COMMIT");
      return { attempt: result };
    }
    if (row.revision !== revision || !validCheckpoint(row.checkpoint, checkpoint, row.definition)) {
      const result = await view(client, row.id);
      await client.query("ROLLBACK");
      return { attempt: result, conflict: true };
    }
    const completed = checkpoint.step === 5;
    const xp = completed ? row.definition.xpReward : 0;
    const badgeId = moduleId === pilotModuleId ? "rule-or-ai-completed-v1" : `module-${moduleId}-completed-v${version}`;
    const badges = completed ? [badgeId] : [];
    if (completed) {
      await client.query("INSERT INTO learning_badge_definitions(badge_id,title,criteria) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [badgeId, `${row.definition.title} completion badge`, JSON.stringify({ moduleId, version, requiresCompletion: true })]);
    }
    const result = toAttempt({
      id: row.id, moduleId, definition: row.definition, checkpoint,
      revision: revision + 1, completed, xp, badges,
    });
    await client.query(`WITH saved AS (
        UPDATE learning_attempts SET checkpoint=$2,revision=revision+1,updated_at=now(),
          completed_at=CASE WHEN $3::boolean THEN now() ELSE NULL END WHERE id=$1
        RETURNING id,revision,checkpoint
      ), history AS (
        INSERT INTO learning_attempt_events(attempt_id,revision,checkpoint) SELECT id,revision,checkpoint FROM saved
        RETURNING attempt_id,revision
      ), xp_award AS (
        INSERT INTO learning_xp_transactions(attempt_id,amount) SELECT id,$4 FROM saved WHERE $3
      ), badge_award AS (
        INSERT INTO learning_badge_transactions(attempt_id,badge_id) SELECT id,$5 FROM saved WHERE $3
      )
      INSERT INTO learning_outbox_events(attempt_id,revision,event_type,payload)
      SELECT attempt_id,revision,$6,$7 FROM history`,
      [row.id, JSON.stringify(checkpoint), completed, xp, badgeId, completed ? "module_completed" : "checkpoint_saved",
      JSON.stringify({ studentId: scope.studentId, enrollmentId: scope.enrollmentId, courseId: learningCourseId, moduleId, xp, badges, step: checkpoint.step })]);
    await client.query("COMMIT");
    return { attempt: result };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
