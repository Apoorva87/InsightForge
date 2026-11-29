CREATE TABLE public.lesson_packages (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  PRIMARY KEY (academy_id, lesson_id, revision),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_revisions (academy_id, lesson_id, revision) ON DELETE CASCADE
);

CREATE TABLE public.package_assets (
  academy_id uuid NOT NULL REFERENCES public.academies (id) ON DELETE CASCADE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'audio/mpeg')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  bytes bytea CHECK (octet_length(bytes) = size_bytes AND encode(sha256(bytes), 'hex') = sha256),
  PRIMARY KEY (academy_id, sha256)
);

CREATE TABLE public.lesson_package_assets (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  sha256 text NOT NULL,
  PRIMARY KEY (academy_id, lesson_id, revision, sha256),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_packages (academy_id, lesson_id, revision) ON DELETE CASCADE,
  FOREIGN KEY (academy_id, sha256) REFERENCES public.package_assets (academy_id, sha256)
);

CREATE INDEX lesson_package_assets_hash ON public.lesson_package_assets (academy_id, sha256);

ALTER TABLE public.lesson_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_package_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.package_assets ENABLE ROW LEVEL SECURITY;

CREATE POLICY lesson_package_read ON public.lesson_packages FOR SELECT TO authenticated USING (
  academy_id IN (SELECT edumentor_private.author_academies())
  OR (academy_id, lesson_id, revision) IN (
    SELECT r.academy_id, r.lesson_id, r.revision FROM edumentor_private.studyable_lesson_revisions() r)
);

CREATE POLICY lesson_package_asset_read ON public.lesson_package_assets FOR SELECT TO authenticated USING (
  academy_id IN (SELECT edumentor_private.author_academies())
  OR (academy_id, lesson_id, revision) IN (
    SELECT r.academy_id, r.lesson_id, r.revision FROM edumentor_private.studyable_lesson_revisions() r)
);

CREATE POLICY package_asset_read ON public.package_assets FOR SELECT TO authenticated USING (
  bytes IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.lesson_package_assets refs
    WHERE refs.academy_id = package_assets.academy_id AND refs.sha256 = package_assets.sha256
  )
);

REVOKE ALL ON public.lesson_packages, public.lesson_package_assets, public.package_assets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lesson_packages, public.lesson_package_assets, public.package_assets TO authenticated;
GRANT SELECT, INSERT ON public.lesson_packages, public.lesson_package_assets TO service_role;
GRANT SELECT, INSERT ON public.package_assets TO service_role;
GRANT UPDATE (bytes) ON public.package_assets TO service_role;
