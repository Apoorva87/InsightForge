-- Lesson Studio: an admin gives a YouTube link, a worker on the admin's own machine drafts the sections and
-- questions, and the admin edits the draft here before it becomes a lesson through the normal upload path.
-- The site never fetches from YouTube or calls a model. It only holds the draft and the worker's queue.
CREATE TABLE public.studio_lessons (
  academy_id uuid NOT NULL REFERENCES public.academies (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  youtube_id text NOT NULL CHECK (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  title text NOT NULL DEFAULT '',
  -- queued: a job waits for the worker. working: the worker has it. ready: the admin may edit. failed: the last job failed.
  status text NOT NULL CHECK (status IN ('queued', 'working', 'ready', 'failed')),
  job jsonb CHECK (job IS NULL OR jsonb_typeof(job) = 'object'),
  job_claimed_at timestamptz,
  message text NOT NULL DEFAULT '',
  source jsonb,
  outline jsonb,
  quiz_draft jsonb,
  built jsonb,
  findings jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (academy_id, id),
  CHECK ((status IN ('queued', 'working')) = (job IS NOT NULL))
);

CREATE INDEX studio_lessons_queue ON public.studio_lessons (academy_id, updated_at) WHERE job IS NOT NULL;

-- A worker signs in with a key the admin creates. Only its SHA-256 is stored.
CREATE TABLE public.studio_worker_keys (
  academy_id uuid NOT NULL REFERENCES public.academies (id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (academy_id, id)
);

-- The server reads and writes these tables as service_role after checking that the caller is an admin of the
-- academy, or holds a live worker key. Signed-in users are granted nothing here. The policies state who the rows
-- belong to, an academy's admins, so a later grant could not expose one academy's drafts or keys to another.
ALTER TABLE public.studio_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_worker_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY studio_lesson_admin_read ON public.studio_lessons FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin']));
CREATE POLICY studio_worker_key_admin_read ON public.studio_worker_keys FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin']));
REVOKE ALL ON public.studio_lessons, public.studio_worker_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.studio_lessons, public.studio_worker_keys TO service_role;
