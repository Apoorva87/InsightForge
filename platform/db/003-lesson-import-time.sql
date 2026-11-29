-- Legacy revisions keep a null import time. Their publication time is the only recorded date.
ALTER TABLE public.lesson_revisions ADD COLUMN imported_at timestamptz;
ALTER TABLE public.lesson_revisions ALTER COLUMN imported_at SET DEFAULT transaction_timestamp();
