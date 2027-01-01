-- Apply as the owner in a maintenance window after migrations 1-3.
-- Existing application versions can still consume the outbox and write receipts.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(742031);
LOCK TABLE public.learning_outbox_events, public.learning_processed_events IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS public.learning_mongo_pending (
  event_id uuid PRIMARY KEY REFERENCES public.learning_outbox_events(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  revision integer NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_mongo_pending_order
  ON public.learning_mongo_pending (created_at, revision, event_id);

-- The trigger owner only maintains derived queue rows. No new runtime write
-- grants on the ledger or queue are necessary.
CREATE OR REPLACE FUNCTION public.learning_sync_mongo_queue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_RELID = 'public.learning_outbox_events'::regclass THEN
    INSERT INTO public.learning_mongo_pending VALUES (NEW.id, NEW.created_at, NEW.revision)
      ON CONFLICT DO NOTHING;
  ELSIF TG_RELID = 'public.learning_processed_events'::regclass THEN
    IF TG_OP <> 'INSERT' AND OLD.consumer = 'mongo-learning' THEN
      INSERT INTO public.learning_mongo_pending
        SELECT id, created_at, revision FROM public.learning_outbox_events WHERE id = OLD.event_id
        ON CONFLICT DO NOTHING;
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.consumer = 'mongo-learning' THEN
      DELETE FROM public.learning_mongo_pending WHERE event_id = NEW.event_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.learning_sync_mongo_queue() FROM PUBLIC;
DROP TRIGGER IF EXISTS learning_mongo_enqueue ON public.learning_outbox_events;
CREATE TRIGGER learning_mongo_enqueue AFTER INSERT ON public.learning_outbox_events
  FOR EACH ROW EXECUTE FUNCTION public.learning_sync_mongo_queue();
DROP TRIGGER IF EXISTS learning_mongo_receipt ON public.learning_processed_events;
CREATE TRIGGER learning_mongo_receipt AFTER INSERT OR UPDATE OR DELETE ON public.learning_processed_events
  FOR EACH ROW EXECUTE FUNCTION public.learning_sync_mongo_queue();

-- Idempotent backfill and repair after a restore.
DELETE FROM public.learning_mongo_pending q USING public.learning_processed_events p
 WHERE q.event_id = p.event_id AND p.consumer = 'mongo-learning';
INSERT INTO public.learning_mongo_pending
 SELECT e.id, e.created_at, e.revision FROM public.learning_outbox_events e
 WHERE NOT EXISTS (SELECT 1 FROM public.learning_processed_events p
                   WHERE p.event_id = e.id AND p.consumer = 'mongo-learning')
 ON CONFLICT DO NOTHING;
INSERT INTO public.learning_schema_versions(version) VALUES (4) ON CONFLICT DO NOTHING;
COMMIT;
