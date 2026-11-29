-- M2 access grants, groups, live lesson revisions and progress keyed by video.

-- 1. People ---------------------------------------------------------------------------------

CREATE TABLE public.users (
  id uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (btrim(display_name) <> '' AND char_length(display_name) <= 120)
);
INSERT INTO public.users SELECT DISTINCT user_id, 'Member' FROM public.memberships;
ALTER TABLE public.memberships ADD FOREIGN KEY (user_id) REFERENCES public.users;

-- 2. Groups ---------------------------------------------------------------------------------

CREATE TABLE public.groups (
  academy_id uuid NOT NULL REFERENCES public.academies,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  PRIMARY KEY (academy_id, id),
  UNIQUE (academy_id, name)
);

CREATE TABLE public.group_learners (
  academy_id uuid NOT NULL,
  group_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (academy_id, group_id, user_id),
  FOREIGN KEY (academy_id, group_id) REFERENCES public.groups ON DELETE CASCADE,
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships
);
CREATE INDEX group_learners_user_idx ON public.group_learners (academy_id, user_id);

CREATE TABLE public.group_educators (
  academy_id uuid NOT NULL,
  group_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (academy_id, group_id, user_id),
  FOREIGN KEY (academy_id, group_id) REFERENCES public.groups ON DELETE CASCADE,
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships
);
CREATE INDEX group_educators_user_idx ON public.group_educators (academy_id, user_id);

-- 3. Courses and playlists share one table; grants replace enrollments as the authority ----

ALTER TABLE public.courses
  ADD COLUMN kind text NOT NULL DEFAULT 'course' CHECK (kind IN ('course', 'playlist')),
  ADD COLUMN level text CHECK (level IN ('foundation', 'intermediate', 'advanced')),
  ADD COLUMN everyone boolean NOT NULL DEFAULT false;
ALTER TABLE public.courses DROP CONSTRAINT courses_academy_id_slug_key,
  ADD UNIQUE (academy_id, kind, slug);
UPDATE public.courses SET level = 'foundation';
ALTER TABLE public.courses ADD CONSTRAINT courses_level_by_kind CHECK ((kind = 'course') = (level IS NOT NULL));

CREATE TABLE public.course_member_grants (
  academy_id uuid NOT NULL,
  course_id uuid NOT NULL,
  user_id uuid NOT NULL,
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  PRIMARY KEY (academy_id, course_id, user_id),
  FOREIGN KEY (academy_id, course_id) REFERENCES public.courses,
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships,
  FOREIGN KEY (academy_id, granted_by) REFERENCES public.memberships
);
CREATE INDEX course_member_grants_user_idx ON public.course_member_grants (academy_id, user_id);

CREATE TABLE public.course_group_grants (
  academy_id uuid NOT NULL,
  course_id uuid NOT NULL,
  group_id uuid NOT NULL,
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  PRIMARY KEY (academy_id, course_id, group_id),
  FOREIGN KEY (academy_id, course_id) REFERENCES public.courses,
  FOREIGN KEY (academy_id, group_id) REFERENCES public.groups ON DELETE CASCADE,
  FOREIGN KEY (academy_id, granted_by) REFERENCES public.memberships
);
CREATE INDEX course_group_grants_group_idx ON public.course_group_grants (academy_id, group_id);

-- M1 backfill: every enrollment becomes a direct grant. public.enrollments is no longer read.
INSERT INTO public.course_member_grants (academy_id, course_id, user_id)
  SELECT academy_id, course_id, user_id FROM public.enrollments;

-- One draft outline per course. A draft is a course_revisions row with published_at IS NULL.
CREATE UNIQUE INDEX course_revisions_one_draft ON public.course_revisions (academy_id, course_id)
  WHERE published_at IS NULL;

-- 4. The video a lesson revision plays -----------------------------------------------------

CREATE TABLE public.lesson_media (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  epoch integer NOT NULL CHECK (epoch > 0),
  youtube_id text NOT NULL,
  duration_s double precision NOT NULL CHECK (duration_s > 0),
  PRIMARY KEY (academy_id, lesson_id, epoch),
  FOREIGN KEY (academy_id, lesson_id) REFERENCES public.lessons
);

-- M1 backfill: one epoch per distinct YouTube ID of a lesson, in order of first use.
INSERT INTO public.lesson_media
  SELECT academy_id, lesson_id,
    row_number() OVER (PARTITION BY academy_id, lesson_id ORDER BY min(revision)),
    youtube_id, max(duration_s)
  FROM public.lesson_revisions GROUP BY academy_id, lesson_id, youtube_id;

ALTER TABLE public.lesson_revisions ADD COLUMN media_epoch integer;
UPDATE public.lesson_revisions v SET media_epoch = m.epoch FROM public.lesson_media m
  WHERE (m.academy_id, m.lesson_id, m.youtube_id) = (v.academy_id, v.lesson_id, v.youtube_id);
ALTER TABLE public.lesson_revisions ALTER COLUMN media_epoch SET NOT NULL;
ALTER TABLE public.lesson_revisions
  ADD FOREIGN KEY (academy_id, lesson_id, media_epoch) REFERENCES public.lesson_media;

-- Call inside the import transaction, before inserting the lesson_revisions row.
-- Same YouTube ID and a duration within 2 s of a known video of this lesson: same epoch.
-- Anything else is a new video. Returning to an earlier video returns to its epoch.
CREATE FUNCTION edumentor_private.assign_media_epoch(academy uuid, lesson text, youtube text, duration double precision)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  found integer;
BEGIN
  PERFORM 1 FROM public.lessons WHERE academy_id = academy AND id = lesson FOR UPDATE;
  SELECT m.epoch INTO found FROM public.lesson_media m
    WHERE m.academy_id = academy AND m.lesson_id = lesson AND m.youtube_id = youtube
      AND abs(m.duration_s - duration) <= 2
    ORDER BY m.epoch DESC LIMIT 1;
  IF found IS NULL THEN
    INSERT INTO public.lesson_media
      SELECT academy, lesson, COALESCE(max(m.epoch), 0) + 1, youtube, duration
      FROM public.lesson_media m WHERE m.academy_id = academy AND m.lesson_id = lesson
      RETURNING epoch INTO found;
  ELSE
    -- Keep the longest duration seen so stored progress always stays in bounds.
    UPDATE public.lesson_media m SET duration_s = GREATEST(m.duration_s, duration)
      WHERE (m.academy_id, m.lesson_id, m.epoch) = (academy, lesson, found);
  END IF;
  RETURN found;
END
$$;

-- 5. A lesson's live revision ---------------------------------------------------------------

ALTER TABLE public.lessons ADD COLUMN current_revision integer;
ALTER TABLE public.lessons
  ADD FOREIGN KEY (academy_id, id, current_revision) REFERENCES public.lesson_revisions;

-- M1 backfill: the highest revision any live course outline uses, else the highest published.
UPDATE public.lessons s SET current_revision = COALESCE(
  (SELECT max(l.lesson_revision) FROM public.course_lessons l
    JOIN public.courses c ON (c.academy_id, c.id, c.current_revision) = (l.academy_id, l.course_id, l.course_revision)
    WHERE (l.academy_id, l.lesson_id) = (s.academy_id, s.id)),
  (SELECT max(v.revision) FROM public.lesson_revisions v
    WHERE (v.academy_id, v.lesson_id) = (s.academy_id, s.id) AND v.published_at IS NOT NULL));

CREATE TABLE public.lesson_publications (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  published_at timestamptz NOT NULL,
  video_changed boolean NOT NULL DEFAULT false,
  reaches jsonb,
  PRIMARY KEY (academy_id, lesson_id, revision),
  FOREIGN KEY (academy_id, lesson_id, revision) REFERENCES public.lesson_revisions,
  FOREIGN KEY (academy_id, actor_id) REFERENCES public.memberships
);
INSERT INTO public.lesson_publications (academy_id, lesson_id, revision, actor_id, published_at)
  SELECT DISTINCT ON (academy_id, lesson_id, lesson_revision)
    academy_id, lesson_id, lesson_revision, actor_id, published_at
  FROM public.publication_events ORDER BY academy_id, lesson_id, lesson_revision, published_at;

-- 6. Outlines name lessons, not lesson revisions -------------------------------------------

-- CASCADE removes the unique constraint and index that include the column, the foreign key
-- to lesson_revisions, and the publication_events foreign key that depends on that constraint.
ALTER TABLE public.course_lessons DROP COLUMN lesson_revision CASCADE;
ALTER TABLE public.course_lessons
  ADD COLUMN required boolean NOT NULL DEFAULT true,
  ADD FOREIGN KEY (academy_id, lesson_id) REFERENCES public.lessons;
CREATE INDEX course_lessons_lesson_idx ON public.course_lessons (academy_id, lesson_id);

-- publication_events now records outline publishes. Its M1 rows keep their lesson columns.
ALTER TABLE public.publication_events
  ALTER COLUMN lesson_id DROP NOT NULL,
  ALTER COLUMN lesson_revision DROP NOT NULL,
  ADD FOREIGN KEY (academy_id, course_id, course_revision) REFERENCES public.course_revisions,
  ADD FOREIGN KEY (academy_id, lesson_id, lesson_revision) REFERENCES public.lesson_revisions;

-- 7. Progress follows the video -------------------------------------------------------------

CREATE TEMP TABLE progress_carry ON COMMIT DROP AS
WITH keyed AS (
  SELECT p.*, v.media_epoch FROM public.progress p
  JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision) = (p.academy_id, p.lesson_id, p.lesson_revision)
), latest AS (
  SELECT DISTINCT ON (academy_id, user_id, lesson_id, media_epoch)
    academy_id, user_id, lesson_id, media_epoch, resume_s, event_time, received_at
  FROM keyed ORDER BY academy_id, user_id, lesson_id, media_epoch, received_at DESC, lesson_revision DESC
), spans AS (
  SELECT academy_id, user_id, lesson_id, media_epoch, range_agg(span) AS watched
  FROM keyed, unnest(watched) AS span GROUP BY academy_id, user_id, lesson_id, media_epoch
)
SELECT l.*, COALESCE(s.watched, '{}'::nummultirange) AS watched
FROM latest l LEFT JOIN spans s USING (academy_id, user_id, lesson_id, media_epoch);

DROP POLICY progress_read ON public.progress;
DROP POLICY progress_insert ON public.progress;
DROP POLICY progress_update ON public.progress;
DELETE FROM public.progress;
-- Dropping the column also drops the primary key and the foreign key to lesson_revisions.
ALTER TABLE public.progress DROP COLUMN lesson_revision;
ALTER TABLE public.progress
  ADD COLUMN media_epoch integer NOT NULL,
  ADD PRIMARY KEY (academy_id, user_id, lesson_id, media_epoch),
  ADD FOREIGN KEY (academy_id, lesson_id, media_epoch) REFERENCES public.lesson_media;
CREATE INDEX progress_lesson_idx ON public.progress (academy_id, lesson_id, media_epoch);

CREATE OR REPLACE FUNCTION edumentor_private.check_progress_bounds()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  duration double precision;
BEGIN
  SELECT m.duration_s INTO STRICT duration FROM public.lesson_media m
    WHERE (m.academy_id, m.lesson_id, m.epoch) = (NEW.academy_id, NEW.lesson_id, NEW.media_epoch);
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

-- Insert with triggers off so merge_progress does not overwrite received_at.
ALTER TABLE public.progress DISABLE TRIGGER USER;
INSERT INTO public.progress (academy_id, user_id, lesson_id, media_epoch, resume_s, watched, event_time, received_at)
  SELECT academy_id, user_id, lesson_id, media_epoch, resume_s, watched, event_time, received_at FROM progress_carry;
ALTER TABLE public.progress ENABLE TRIGGER USER;

-- 8. Access rules ---------------------------------------------------------------------------

-- Authoring staff. M1 named admin and publisher in each policy; M2 adds educator.
CREATE FUNCTION edumentor_private.is_author(academy uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy, ARRAY['admin', 'publisher', 'educator'])
$$;

-- True when any grant covers the caller. Callers combine it with has_role().
CREATE FUNCTION edumentor_private.has_course_grant(academy uuid, course uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.courses c
      WHERE c.academy_id = academy AND c.id = course AND c.everyone)
    OR EXISTS (SELECT 1 FROM public.course_member_grants g
      JOIN public.memberships m USING (academy_id, user_id)
      WHERE g.academy_id = academy AND g.course_id = course AND g.user_id = auth.uid() AND 'learner' = ANY(m.roles))
    OR EXISTS (SELECT 1 FROM public.course_group_grants g
      JOIN public.group_learners m ON (m.academy_id, m.group_id) = (g.academy_id, g.group_id)
      JOIN public.memberships member ON (member.academy_id, member.user_id) = (m.academy_id, m.user_id)
      WHERE g.academy_id = academy AND g.course_id = course AND m.user_id = auth.uid() AND 'learner' = ANY(member.roles))
$$;

-- Same signatures as M1, so the M1 policies that call them keep working unchanged.
CREATE OR REPLACE FUNCTION edumentor_private.enrolled_in(academy uuid, course uuid, version integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy)
    AND edumentor_private.has_course_grant(academy, course)
    AND EXISTS (
      SELECT 1 FROM public.courses c
      JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision) = (c.academy_id, c.id, c.current_revision)
      WHERE c.academy_id = academy AND c.id = course AND r.published_at IS NOT NULL
        AND (version IS NULL OR r.revision = version)
    )
$$;

-- The caller can study this lesson: a granted course's live outline contains it, and the
-- revision asked for is the lesson's live one. With epoch set, the live revision must also
-- play that video.
CREATE FUNCTION edumentor_private.can_study(academy uuid, lesson text, version integer, epoch integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy)
    AND EXISTS (
      SELECT 1 FROM public.courses c
      JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision) = (c.academy_id, c.id, c.current_revision)
      JOIN public.course_lessons l ON (l.academy_id, l.course_id, l.course_revision) = (r.academy_id, r.course_id, r.revision)
      JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
      JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision) = (s.academy_id, s.id, s.current_revision)
      WHERE c.academy_id = academy AND l.lesson_id = lesson
        AND r.published_at IS NOT NULL AND v.published_at IS NOT NULL
        AND (version IS NULL OR v.revision = version)
        AND (epoch IS NULL OR v.media_epoch = epoch)
        AND edumentor_private.has_course_grant(academy, c.id)
    )
$$;

CREATE OR REPLACE FUNCTION edumentor_private.enrolled_for_lesson(academy uuid, lesson text, version integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.can_study(academy, lesson, version, NULL)
$$;

-- Educator reach. Losing the educator role ends it at once, whatever group_educators says.
CREATE FUNCTION edumentor_private.staffs_group(academy uuid, target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.has_role(academy, ARRAY['educator'])
    AND EXISTS (SELECT 1 FROM public.group_educators e
      WHERE e.academy_id = academy AND e.group_id = target AND e.user_id = auth.uid())
$$;

CREATE FUNCTION edumentor_private.can_report_on_group(academy uuid, target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT edumentor_private.staffs_group(academy, target)
    OR (edumentor_private.has_role(academy, ARRAY['admin'])
      AND EXISTS (SELECT 1 FROM public.groups g WHERE g.academy_id = academy AND g.id = target))
$$;

CREATE FUNCTION edumentor_private.can_report_on_learner(academy uuid, learner uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (edumentor_private.has_role(academy, ARRAY['admin'])
      AND EXISTS (SELECT 1 FROM public.memberships m
        WHERE m.academy_id = academy AND m.user_id = learner AND 'learner' = ANY (m.roles)))
    OR (edumentor_private.has_role(academy, ARRAY['educator'])
      AND EXISTS (SELECT 1 FROM public.group_educators e
        JOIN public.group_learners l ON (l.academy_id, l.group_id) = (e.academy_id, e.group_id)
        WHERE e.academy_id = academy AND e.user_id = auth.uid() AND l.user_id = learner))
$$;

-- A name is visible to its owner and to staff who may report on that person somewhere.
CREATE FUNCTION edumentor_private.can_see_user(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT target = auth.uid() OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.user_id = target AND edumentor_private.can_report_on_learner(m.academy_id, target))
$$;

-- Service-role helpers for reports and publish receipts. Not callable by signed-in users.

-- Every active member a grant covers. Must agree with has_course_grant().
CREATE FUNCTION edumentor_private.course_audience(academy uuid, course uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT m.user_id FROM public.memberships m
  WHERE m.academy_id = academy AND m.status = 'active' AND (
    EXISTS (SELECT 1 FROM public.courses c WHERE c.academy_id = academy AND c.id = course AND c.everyone)
    OR EXISTS (SELECT 1 FROM public.course_member_grants g
      WHERE g.academy_id = academy AND g.course_id = course AND g.user_id = m.user_id AND 'learner' = ANY(m.roles))
    OR EXISTS (SELECT 1 FROM public.course_group_grants g
      JOIN public.group_learners l ON (l.academy_id, l.group_id) = (g.academy_id, g.group_id)
      WHERE g.academy_id = academy AND g.course_id = course AND l.user_id = m.user_id AND 'learner' = ANY(m.roles)))
$$;

-- The courses the caller may see in a report on this learner. Reads the caller from
-- auth.uid(), so call it inside the request transaction after switching to service_role.
-- Admin: every course a grant gives the learner. Educator: only courses the learner has through
-- "everyone", a direct grant, or a group this educator teaches. Anyone else: none.
CREATE FUNCTION edumentor_private.reportable_courses(academy uuid, learner uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.id FROM public.courses c
  WHERE c.academy_id = academy
    AND edumentor_private.can_report_on_learner(academy, learner)
    AND learner IN (SELECT edumentor_private.course_audience(academy, c.id))
    AND (edumentor_private.has_role(academy, ARRAY['admin'])
      OR (edumentor_private.has_role(academy, ARRAY['educator']) AND (
        c.everyone
        OR EXISTS (SELECT 1 FROM public.course_member_grants g
          WHERE g.academy_id = academy AND g.course_id = c.id AND g.user_id = learner)
        OR EXISTS (SELECT 1 FROM public.course_group_grants g
          JOIN public.group_learners l ON (l.academy_id, l.group_id) = (g.academy_id, g.group_id)
          JOIN public.group_educators e ON (e.academy_id, e.group_id) = (g.academy_id, g.group_id)
          WHERE g.academy_id = academy AND g.course_id = c.id
            AND l.user_id = learner AND e.user_id = auth.uid()))))
$$;

-- One row per lesson of every live course in reportable_courses(). Status only: no positions.
-- The API still checks can_report_on_learner() first, as the caller.
CREATE FUNCTION edumentor_private.learner_lesson_status(academy uuid, learner uuid)
RETURNS TABLE (course_id uuid, lesson_id text, lesson_position integer, required boolean, status text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.id, l.lesson_id, l.position, l.required,
    CASE WHEN p.user_id IS NULL THEN 'not_started'
      WHEN (SELECT COALESCE(sum(upper(span) - lower(span)), 0) FROM unnest(p.watched) AS span)
        >= 0.9 * v.duration_s::numeric THEN 'completed'
      ELSE 'started' END
  FROM public.courses c
  JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision) = (c.academy_id, c.id, c.current_revision)
  JOIN public.course_lessons l ON (l.academy_id, l.course_id, l.course_revision) = (r.academy_id, r.course_id, r.revision)
  JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
  JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision) = (s.academy_id, s.id, s.current_revision)
  LEFT JOIN public.progress p ON (p.academy_id, p.user_id, p.lesson_id, p.media_epoch)
    = (c.academy_id, learner, v.lesson_id, v.media_epoch)
  WHERE c.academy_id = academy AND r.published_at IS NOT NULL
    AND c.id IN (SELECT edumentor_private.reportable_courses(academy, learner))
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA edumentor_private FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA edumentor_private TO service_role;
GRANT EXECUTE ON FUNCTION
  edumentor_private.is_author(uuid),
  edumentor_private.has_course_grant(uuid, uuid),
  edumentor_private.can_study(uuid, text, integer, integer),
  edumentor_private.staffs_group(uuid, uuid),
  edumentor_private.can_report_on_group(uuid, uuid),
  edumentor_private.can_report_on_learner(uuid, uuid),
  edumentor_private.can_see_user(uuid)
  TO authenticated;
REVOKE EXECUTE ON FUNCTION
  edumentor_private.assign_media_epoch(uuid, text, text, double precision),
  edumentor_private.course_audience(uuid, uuid),
  edumentor_private.reportable_courses(uuid, uuid),
  edumentor_private.learner_lesson_status(uuid, uuid)
  FROM authenticated;

-- 9. Policies -------------------------------------------------------------------------------

ALTER POLICY course_access ON public.courses
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_in(academy_id, id, NULL));
ALTER POLICY course_revision_access ON public.course_revisions
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_in(academy_id, course_id, revision));
ALTER POLICY course_lesson_access ON public.course_lessons
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_in(academy_id, course_id, course_revision));
ALTER POLICY lesson_access ON public.lessons
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, id, NULL));
ALTER POLICY lesson_revision_access ON public.lesson_revisions
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, revision));
ALTER POLICY cue_access ON public.cues
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
ALTER POLICY chapter_access ON public.chapters
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.enrolled_for_lesson(academy_id, lesson_id, lesson_revision));
ALTER POLICY audit_access ON public.publication_events
  USING (edumentor_private.is_author(academy_id));

-- A learner reads any of their own rows for a lesson they can study, including one for a
-- replaced video, so the server can tell them the video changed. Writes need the live video.
CREATE POLICY progress_read ON public.progress FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.can_study(academy_id, lesson_id, NULL, NULL));
CREATE POLICY progress_insert ON public.progress FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND edumentor_private.can_study(academy_id, lesson_id, NULL, media_epoch));
CREATE POLICY progress_update ON public.progress FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.can_study(academy_id, lesson_id, NULL, media_epoch))
  WITH CHECK (user_id = (SELECT auth.uid()) AND edumentor_private.can_study(academy_id, lesson_id, NULL, media_epoch));

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_learners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_educators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_member_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_group_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_publications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.users, public.groups, public.group_learners, public.group_educators,
  public.course_member_grants, public.course_group_grants, public.lesson_media, public.lesson_publications
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.users, public.groups, public.group_learners, public.group_educators,
  public.course_member_grants, public.course_group_grants, public.lesson_media, public.lesson_publications
  TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.groups, public.group_learners,
  public.group_educators, public.course_member_grants, public.course_group_grants,
  public.lesson_media, public.lesson_publications TO service_role;

CREATE POLICY user_access ON public.users FOR SELECT TO authenticated
  USING (edumentor_private.can_see_user(id));
CREATE POLICY group_access ON public.groups FOR SELECT TO authenticated
  USING (edumentor_private.can_report_on_group(academy_id, id));
CREATE POLICY group_learner_access ON public.group_learners FOR SELECT TO authenticated
  USING (edumentor_private.can_report_on_group(academy_id, group_id)
    OR (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)));
CREATE POLICY group_educator_access ON public.group_educators FOR SELECT TO authenticated
  USING (edumentor_private.has_role(academy_id, ARRAY['admin'])
    OR (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)));
CREATE POLICY member_grant_access ON public.course_member_grants FOR SELECT TO authenticated
  USING (edumentor_private.can_report_on_learner(academy_id, user_id)
    OR (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)));
CREATE POLICY group_grant_access ON public.course_group_grants FOR SELECT TO authenticated
  USING (edumentor_private.can_report_on_group(academy_id, group_id));
CREATE POLICY lesson_media_access ON public.lesson_media FOR SELECT TO authenticated
  USING (edumentor_private.is_author(academy_id) OR edumentor_private.can_study(academy_id, lesson_id, NULL, epoch));
CREATE POLICY lesson_publication_access ON public.lesson_publications FOR SELECT TO authenticated
  USING (edumentor_private.is_author(academy_id));
-- Review amendments to 006 (Expert-coder). Append to 006 while it is still uncommitted.

-- A. An admin must be able to read the name of every member of an academy they administer.
--    The approved version let admins see learners only, so the educator picker had no names.
CREATE OR REPLACE FUNCTION edumentor_private.can_see_user(target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT target = auth.uid() OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.user_id = target
      AND (edumentor_private.has_role(m.academy_id, ARRAY['admin'])
        OR edumentor_private.can_report_on_learner(m.academy_id, target)))
$$;

-- B. M1 let every educator read every enrollment in the academy. Nothing reads the table now,
--    but the policy would still hand an educator the M1 roster outside their groups.
ALTER POLICY enrollment_access ON public.enrollments
  USING (edumentor_private.has_role(academy_id, ARRAY['admin'])
    OR (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)));

-- C. Identities created by 004 before this migration keep their names, and every identity
--    now points at a users row.
INSERT INTO public.users (id, display_name)
  SELECT user_id, display_name FROM edumentor_local.oauth_identities
  ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name;
ALTER TABLE edumentor_local.oauth_identities ADD FOREIGN KEY (user_id) REFERENCES public.users;
