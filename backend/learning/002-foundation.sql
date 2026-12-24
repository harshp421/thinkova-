BEGIN;

CREATE TABLE IF NOT EXISTS learning_schema_versions (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO learning_schema_versions(version) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS learning_course_versions (
    course_id text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    title text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (course_id, version)
);
INSERT INTO learning_course_versions(course_id, version, title)
SELECT DISTINCT course_id, version, course_id FROM learning_module_versions ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS learning_enrolments (
    enrollment_id text PRIMARY KEY,
    student_id text NOT NULL,
    course_id text NOT NULL,
    course_version integer NOT NULL,
    registered_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (enrollment_id, student_id, course_id),
    FOREIGN KEY (course_id, course_version) REFERENCES learning_course_versions(course_id, version)
);
INSERT INTO learning_enrolments(enrollment_id, student_id, course_id, course_version)
SELECT DISTINCT ON (enrollment_id) enrollment_id, student_id, course_id, version
FROM learning_attempts ORDER BY enrollment_id, version ON CONFLICT DO NOTHING;

CREATE OR REPLACE VIEW learning_activity_definitions AS
SELECT course_id, module_id, version, stage.key AS activity_type, stage.value AS definition
FROM learning_module_versions CROSS JOIN LATERAL jsonb_each(definition) AS stage
WHERE stage.key IN ('hook', 'learn', 'seeIt', 'play', 'check', 'keep');

CREATE TABLE IF NOT EXISTS learning_badge_definitions (
    badge_id text PRIMARY KEY,
    title text NOT NULL,
    criteria jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO learning_badge_definitions VALUES ('rule-or-ai-completed-v1', 'Rule or AI completion badge', '{"moduleId":"w1-m1","version":1,"requiresCompletion":true}', now()) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS learning_credit_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    enrollment_id text NOT NULL REFERENCES learning_enrolments(enrollment_id),
    source_attempt_id uuid REFERENCES learning_attempts(id),
    amount integer NOT NULL CHECK (amount <> 0),
    reason text NOT NULL,
    idempotency_key text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS learning_task_submissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id uuid NOT NULL REFERENCES learning_attempts(id),
    artifact_key text NOT NULL,
    artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[a-f0-9]{64}$'),
    status text NOT NULL CHECK (status IN ('submitted', 'reviewed', 'revision_requested')),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    reviewer_id text,
    feedback text,
    UNIQUE (attempt_id, artifact_key)
);

CREATE TABLE IF NOT EXISTS learning_outbox_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id uuid NOT NULL REFERENCES learning_attempts(id),
    revision integer NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (attempt_id, revision, event_type)
);
CREATE TABLE IF NOT EXISTS learning_processed_events (
    event_id uuid NOT NULL REFERENCES learning_outbox_events(id),
    consumer text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, consumer)
);

CREATE OR REPLACE VIEW learning_module_progress AS
SELECT id AS attempt_id, enrollment_id, student_id, course_id, module_id, version,
       revision, checkpoint, completed_at, updated_at,
       CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE 'in_progress' END AS status
FROM learning_attempts;

CREATE OR REPLACE VIEW learning_student_badges AS
SELECT a.enrollment_id, a.student_id, a.course_id, b.badge_id, b.attempt_id, b.created_at
FROM learning_badge_transactions b JOIN learning_attempts a ON a.id=b.attempt_id;

CREATE OR REPLACE VIEW learning_student_summary AS
SELECT a.enrollment_id, a.student_id, a.course_id,
       count(*) FILTER (WHERE a.completed_at IS NOT NULL)::integer AS completed_modules,
       count(*)::integer AS modules_started,
       COALESCE(sum(x.amount),0)::integer AS xp,
       (SELECT count(*)::integer FROM learning_student_badges b WHERE b.enrollment_id=a.enrollment_id) AS badges,
       max(a.updated_at) AS last_activity_at
FROM learning_attempts a LEFT JOIN learning_xp_transactions x ON x.attempt_id=a.id
GROUP BY a.enrollment_id,a.student_id,a.course_id;

-- The attempt history is already append-only, including every accepted checkpoint.
CREATE OR REPLACE VIEW learning_audit_events AS
SELECT a.student_id,a.enrollment_id,a.course_id,a.module_id,a.version,e.attempt_id,e.revision,
       CASE WHEN (e.checkpoint->>'step')::integer=5 THEN 'module_completed' ELSE 'checkpoint_saved' END AS action,
       e.checkpoint,e.created_at
FROM learning_attempt_events e JOIN learning_attempts a ON a.id=e.attempt_id;

INSERT INTO learning_schema_versions(version) VALUES (2) ON CONFLICT DO NOTHING;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='learning_attempt_enrolment_scope' AND conrelid='learning_attempts'::regclass) THEN
        ALTER TABLE learning_attempts ADD CONSTRAINT learning_attempt_enrolment_scope FOREIGN KEY (enrollment_id, student_id, course_id) REFERENCES learning_enrolments(enrollment_id, student_id, course_id);
    END IF;
END $$;
COMMIT;
