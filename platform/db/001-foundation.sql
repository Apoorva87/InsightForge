CREATE SCHEMA edumentor_private;
REVOKE ALL ON SCHEMA edumentor_private FROM PUBLIC;
GRANT USAGE ON SCHEMA edumentor_private TO authenticated, service_role;

CREATE TABLE public.academies (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL
);

CREATE TABLE public.memberships (
  academy_id uuid NOT NULL REFERENCES public.academies,
  user_id uuid NOT NULL,
  roles text[] NOT NULL CHECK (cardinality(roles) > 0 AND roles <@ ARRAY['admin','publisher','educator','learner']),
  status text NOT NULL CHECK (status IN ('active','revoked')),
  PRIMARY KEY (academy_id, user_id)
);

CREATE TABLE public.courses (
  academy_id uuid NOT NULL REFERENCES public.academies,
  id uuid NOT NULL,
  slug text NOT NULL,
  title text NOT NULL,
  current_revision integer,
  PRIMARY KEY (academy_id, id),
  UNIQUE (academy_id, slug)
);

CREATE TABLE public.course_revisions (
  academy_id uuid NOT NULL,
  course_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  published_at timestamptz,
  PRIMARY KEY (academy_id, course_id, revision),
  FOREIGN KEY (academy_id, course_id) REFERENCES public.courses
);

ALTER TABLE public.courses ADD FOREIGN KEY (academy_id, id, current_revision)
  REFERENCES public.course_revisions;

CREATE TABLE public.lessons (
  academy_id uuid NOT NULL REFERENCES public.academies,
  id text NOT NULL,
  PRIMARY KEY (academy_id, id)
);

CREATE TABLE public.lesson_revisions (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  title text NOT NULL,
  language text NOT NULL,
  youtube_id text NOT NULL,
  duration_s double precision NOT NULL CHECK (duration_s > 0),
  summary text NOT NULL,
  published_at timestamptz,
  PRIMARY KEY (academy_id, lesson_id, revision),
  UNIQUE (academy_id, digest),
  FOREIGN KEY (academy_id, lesson_id) REFERENCES public.lessons
);

CREATE TABLE public.course_lessons (
  academy_id uuid NOT NULL,
  course_id uuid NOT NULL,
  course_revision integer NOT NULL,
  lesson_id text NOT NULL,
  lesson_revision integer NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (academy_id, course_id, course_revision, lesson_id),
  UNIQUE (academy_id, course_id, course_revision, position),
  UNIQUE (academy_id, course_id, course_revision, lesson_id, lesson_revision),
  FOREIGN KEY (academy_id, course_id, course_revision) REFERENCES public.course_revisions,
  FOREIGN KEY (academy_id, lesson_id, lesson_revision) REFERENCES public.lesson_revisions
);

CREATE INDEX course_lessons_lesson_idx
  ON public.course_lessons (academy_id, lesson_id, lesson_revision);

CREATE TABLE public.enrollments (
  academy_id uuid NOT NULL,
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  course_revision integer NOT NULL,
  PRIMARY KEY (academy_id, user_id, course_id),
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships,
  FOREIGN KEY (academy_id, course_id, course_revision) REFERENCES public.course_revisions
);

CREATE TABLE public.cues (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  lesson_revision integer NOT NULL,
  id text NOT NULL,
  start_s double precision NOT NULL CHECK (start_s >= 0),
  end_s double precision NOT NULL CHECK (end_s > start_s),
  text text NOT NULL,
  PRIMARY KEY (academy_id, lesson_id, lesson_revision, id),
  FOREIGN KEY (academy_id, lesson_id, lesson_revision) REFERENCES public.lesson_revisions
);

CREATE INDEX cues_playback_idx ON public.cues (academy_id, lesson_id, lesson_revision, start_s);

CREATE TABLE public.chapters (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  lesson_revision integer NOT NULL,
  id text NOT NULL,
  heading text NOT NULL,
  first_cue_id text NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (academy_id, lesson_id, lesson_revision, id),
  UNIQUE (academy_id, lesson_id, lesson_revision, position),
  FOREIGN KEY (academy_id, lesson_id, lesson_revision, first_cue_id) REFERENCES public.cues
);

CREATE TABLE public.publication_events (
  academy_id uuid NOT NULL,
  course_id uuid NOT NULL,
  course_revision integer NOT NULL,
  lesson_id text NOT NULL,
  lesson_revision integer NOT NULL,
  actor_id uuid NOT NULL,
  published_at timestamptz NOT NULL,
  PRIMARY KEY (academy_id, course_id, course_revision),
  FOREIGN KEY (academy_id, course_id, course_revision, lesson_id, lesson_revision)
    REFERENCES public.course_lessons (academy_id, course_id, course_revision, lesson_id, lesson_revision),
  FOREIGN KEY (academy_id, actor_id) REFERENCES public.memberships
);

CREATE TABLE public.progress (
  academy_id uuid NOT NULL,
  user_id uuid NOT NULL,
  lesson_id text NOT NULL,
  lesson_revision integer NOT NULL,
  resume_s double precision NOT NULL CHECK (resume_s >= 0),
  watched nummultirange NOT NULL DEFAULT '{}',
  event_time timestamptz NOT NULL,
  PRIMARY KEY (academy_id, user_id, lesson_id, lesson_revision),
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships,
  FOREIGN KEY (academy_id, lesson_id, lesson_revision) REFERENCES public.lesson_revisions
);

CREATE FUNCTION edumentor_private.has_role(academy uuid, allowed text[] DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.academy_id = academy AND m.user_id = auth.uid() AND m.status = 'active'
      AND (allowed IS NULL OR m.roles && allowed)
  )
$$;

CREATE FUNCTION edumentor_private.enrolled_in(academy uuid, course uuid, version integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy)
    AND EXISTS (
      SELECT 1 FROM public.enrollments e
      JOIN public.course_revisions r USING (academy_id, course_id)
      WHERE e.academy_id = academy AND e.user_id = auth.uid()
        AND e.course_id = course AND e.course_revision = r.revision
        AND (version IS NULL OR r.revision = version) AND r.published_at IS NOT NULL
    )
$$;

CREATE FUNCTION edumentor_private.enrolled_for_lesson(academy uuid, lesson text, version integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy)
    AND EXISTS (
      SELECT 1 FROM public.enrollments e
      JOIN public.course_revisions r USING (academy_id, course_id)
      JOIN public.course_lessons l ON (l.academy_id, l.course_id, l.course_revision)
        = (r.academy_id, r.course_id, r.revision)
      JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision)
        = (l.academy_id, l.lesson_id, l.lesson_revision)
      WHERE e.academy_id = academy AND e.user_id = auth.uid()
        AND e.course_revision = r.revision AND r.published_at IS NOT NULL
        AND l.lesson_id = lesson AND (version IS NULL OR v.revision = version)
        AND v.published_at IS NOT NULL
    )
$$;

CREATE FUNCTION edumentor_private.merge_progress()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.watched := OLD.watched + NEW.watched;
  IF NEW.event_time <= OLD.event_time THEN
    NEW.resume_s := OLD.resume_s;
    NEW.event_time := OLD.event_time;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION edumentor_private.check_progress_bounds()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  duration double precision;
BEGIN
  SELECT v.duration_s INTO STRICT duration FROM public.lesson_revisions v
    WHERE (v.academy_id, v.lesson_id, v.revision) = (NEW.academy_id, NEW.lesson_id, NEW.lesson_revision);
  IF NOT NEW.resume_s BETWEEN 0 AND duration OR NOT pg_catalog.isfinite(NEW.event_time)
    OR EXISTS (
      SELECT 1 FROM pg_catalog.unnest(NEW.watched) span
      WHERE pg_catalog.lower_inf(span) OR pg_catalog.upper_inf(span)
        OR NOT (pg_catalog.lower_inc(span) AND NOT pg_catalog.upper_inc(span))
        OR NOT (pg_catalog.lower(span) >= 0 AND pg_catalog.upper(span) <= duration::numeric)
    )
  THEN
    RAISE EXCEPTION 'Progress is outside the lesson duration or has an invalid event time' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER merge_progress BEFORE UPDATE ON public.progress
  FOR EACH ROW EXECUTE FUNCTION edumentor_private.merge_progress();
CREATE TRIGGER check_progress_bounds AFTER INSERT OR UPDATE ON public.progress
  FOR EACH ROW EXECUTE FUNCTION edumentor_private.check_progress_bounds();

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA edumentor_private FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA edumentor_private TO authenticated, service_role;

ALTER TABLE public.academies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.publication_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.progress ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.academies, public.memberships, public.courses, public.course_revisions,
  public.course_lessons, public.enrollments, public.lessons, public.lesson_revisions,
  public.cues, public.chapters, public.publication_events, public.progress FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.academies, public.memberships, public.courses, public.course_revisions,
  public.course_lessons, public.enrollments, public.lessons, public.lesson_revisions,
  public.cues, public.chapters, public.publication_events, public.progress TO authenticated;
GRANT INSERT ON public.progress TO authenticated;
GRANT UPDATE (resume_s, watched, event_time) ON public.progress TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.academies, public.memberships, public.courses,
  public.course_revisions, public.course_lessons, public.enrollments, public.lessons,
  public.lesson_revisions, public.cues, public.chapters, public.publication_events, public.progress
  TO service_role;

CREATE POLICY member_academy ON public.academies FOR SELECT TO authenticated
  USING (edumentor_private.has_role(id));
CREATE POLICY own_membership ON public.memberships FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id));
CREATE POLICY course_access ON public.courses FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_in(academy_id, id, NULL));
CREATE POLICY course_revision_access ON public.course_revisions FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_in(academy_id, course_id, revision));
CREATE POLICY course_lesson_access ON public.course_lessons FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_in(academy_id, course_id, course_revision));
CREATE POLICY enrollment_access ON public.enrollments FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','educator'])
    OR (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)));
CREATE POLICY lesson_access ON public.lessons FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_for_lesson(academy_id, id, NULL));
CREATE POLICY lesson_revision_access ON public.lesson_revisions FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, revision));
CREATE POLICY cue_access ON public.cues FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
CREATE POLICY chapter_access ON public.chapters FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher'])
    OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
CREATE POLICY audit_access ON public.publication_events FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin','publisher']));
CREATE POLICY progress_read ON public.progress FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
CREATE POLICY progress_insert ON public.progress FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
CREATE POLICY progress_update ON public.progress FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision))
  WITH CHECK (user_id = (SELECT auth.uid()) AND edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
