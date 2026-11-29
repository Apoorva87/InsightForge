ALTER TABLE public.progress ADD COLUMN received_at timestamptz NOT NULL DEFAULT '-infinity';

CREATE OR REPLACE FUNCTION edumentor_private.merge_progress()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.received_at := pg_catalog.transaction_timestamp();
  IF TG_OP = 'UPDATE' THEN
    NEW.watched := OLD.watched + NEW.watched;
    IF NEW.received_at < OLD.received_at THEN
      NEW.resume_s := OLD.resume_s;
      NEW.event_time := OLD.event_time;
      NEW.received_at := OLD.received_at;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER merge_progress ON public.progress;
CREATE TRIGGER merge_progress BEFORE INSERT OR UPDATE ON public.progress
  FOR EACH ROW EXECUTE FUNCTION edumentor_private.merge_progress();
