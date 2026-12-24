BEGIN;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='learning_badge_definition_fk' AND conrelid='learning_badge_transactions'::regclass) THEN
        ALTER TABLE learning_badge_transactions ADD CONSTRAINT learning_badge_definition_fk
            FOREIGN KEY (badge_id) REFERENCES learning_badge_definitions(badge_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='learning_outbox_checkpoint_fk' AND conrelid='learning_outbox_events'::regclass) THEN
        ALTER TABLE learning_outbox_events ADD CONSTRAINT learning_outbox_checkpoint_fk
            FOREIGN KEY (attempt_id, revision) REFERENCES learning_attempt_events(attempt_id, revision);
    END IF;
END $$;

-- Keep independent flags so a restored attempt can expose several failures at once.
CREATE OR REPLACE VIEW learning_recovery_states AS
SELECT a.id AS attempt_id,
       a.enrollment_id,
       a.student_id,
       a.course_id,
       a.module_id,
       a.version,
       a.revision,
       CASE WHEN a.completed_at IS NULL THEN 'in_progress' ELSE 'completed' END AS lifecycle_state,
       (e.enrollment_id IS NOT NULL AND v.module_id IS NOT NULL) AS scope_intact,
       (history.event_count = a.revision AND (a.revision = 0 OR (latest.revision IS NOT NULL AND latest.checkpoint = a.checkpoint))) AS checkpoint_intact,
       CASE WHEN a.completed_at IS NULL THEN x.attempt_id IS NULL AND badges.awards = 0
            ELSE x.attempt_id IS NOT NULL AND x.amount = (v.definition->>'xpReward')::integer AND badges.awards = 1 AND badges.defined = 1 END AS rewards_intact,
       CASE WHEN a.completed_at IS NULL THEN final_event.id IS NULL
            ELSE final_event.id IS NOT NULL AND final_event.revision = a.revision
              AND final_event.total = 1
              AND final_event.payload @> jsonb_build_object('studentId', a.student_id, 'enrollmentId', a.enrollment_id,
                'courseId', a.course_id, 'moduleId', a.module_id, 'step', 5, 'xp', x.amount, 'badges', badges.ids) END AS completion_event_intact,
       CASE WHEN final_event.id IS NULL THEN 'not_applicable'
            WHEN receipt.event_id IS NULL THEN 'pending' ELSE 'acknowledged' END AS projection_state
FROM learning_attempts a
LEFT JOIN learning_enrolments e ON (e.enrollment_id,e.student_id,e.course_id) = (a.enrollment_id,a.student_id,a.course_id)
LEFT JOIN learning_module_versions v ON (v.course_id,v.module_id,v.version) = (a.course_id,a.module_id,a.version)
LEFT JOIN learning_xp_transactions x ON x.attempt_id=a.id
LEFT JOIN learning_attempt_events latest ON latest.attempt_id=a.id AND latest.revision=a.revision
LEFT JOIN LATERAL (SELECT count(*) AS event_count FROM learning_attempt_events h WHERE h.attempt_id=a.id) history ON true
LEFT JOIN LATERAL (SELECT count(*) AS awards, count(d.badge_id) AS defined, COALESCE(jsonb_agg(b.badge_id), '[]'::jsonb) AS ids
                   FROM learning_badge_transactions b LEFT JOIN learning_badge_definitions d USING (badge_id) WHERE b.attempt_id=a.id) badges ON true
LEFT JOIN LATERAL (SELECT id,revision,payload,count(*) OVER () AS total FROM learning_outbox_events o WHERE o.attempt_id=a.id AND o.event_type='module_completed' ORDER BY revision DESC LIMIT 1) final_event ON true
LEFT JOIN learning_processed_events receipt ON receipt.event_id=final_event.id AND receipt.consumer='mongo-learning';

CREATE OR REPLACE VIEW learning_recovery_summary AS
SELECT lifecycle_state, scope_intact, checkpoint_intact, rewards_intact, completion_event_intact, projection_state, count(*) AS attempts
FROM learning_recovery_states
GROUP BY lifecycle_state, scope_intact, checkpoint_intact, rewards_intact, completion_event_intact, projection_state;

INSERT INTO learning_schema_versions(version) VALUES (3) ON CONFLICT DO NOTHING;
COMMIT;
