ALTER TABLE public.lesson_revisions ADD COLUMN upload_digest text CHECK (upload_digest ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX lesson_revision_upload_digest
  ON public.lesson_revisions (academy_id, lesson_id, upload_digest) WHERE upload_digest IS NOT NULL;
