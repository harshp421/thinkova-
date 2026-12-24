CREATE TABLE IF NOT EXISTS learning_module_versions (
    course_id text NOT NULL,
    module_id text NOT NULL,
    version integer NOT NULL,
    definition jsonb NOT NULL,
    PRIMARY KEY (course_id, module_id, version)
);
CREATE TABLE IF NOT EXISTS learning_attempts (
    id uuid PRIMARY KEY,
    enrollment_id text NOT NULL,
    student_id text NOT NULL,
    course_id text NOT NULL,
    module_id text NOT NULL,
    version integer NOT NULL,
    revision integer NOT NULL DEFAULT 0,
    checkpoint jsonb NOT NULL,
    completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (enrollment_id, module_id, version),
    FOREIGN KEY (course_id, module_id, version) REFERENCES learning_module_versions
);
CREATE INDEX IF NOT EXISTS learning_attempts_student_course ON learning_attempts(student_id, course_id);
CREATE TABLE IF NOT EXISTS learning_attempt_events (
    attempt_id uuid NOT NULL REFERENCES learning_attempts(id),
    revision integer NOT NULL,
    checkpoint jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (attempt_id, revision)
);
CREATE TABLE IF NOT EXISTS learning_xp_transactions (
    attempt_id uuid PRIMARY KEY REFERENCES learning_attempts(id),
    amount integer NOT NULL CHECK (amount > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS learning_badge_transactions (
    attempt_id uuid NOT NULL REFERENCES learning_attempts(id),
    badge_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (attempt_id, badge_id)
);
