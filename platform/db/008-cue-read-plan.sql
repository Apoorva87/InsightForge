-- Proposed by Expert-coder. Row-level security stays the guard on cues and chapters;
-- the access rule is now evaluated once per statement instead of once per row.

-- Academies where the caller is authoring staff.
CREATE FUNCTION edumentor_private.author_academies()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.academy_id FROM public.memberships m
  WHERE m.user_id = auth.uid() AND m.status = 'active'
    AND m.roles && ARRAY['admin', 'publisher', 'educator']
$$;

-- Every lesson revision the caller can study. Must agree with can_study(a, l, v, NULL).
CREATE FUNCTION edumentor_private.studyable_lesson_revisions()
RETURNS TABLE (academy_id uuid, lesson_id text, revision integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT s.academy_id, s.id, s.current_revision
  FROM public.memberships m
  JOIN public.courses c ON c.academy_id = m.academy_id
  JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision) = (c.academy_id, c.id, c.current_revision)
  JOIN public.course_lessons l ON (l.academy_id, l.course_id, l.course_revision) = (r.academy_id, r.course_id, r.revision)
  JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
  JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision) = (s.academy_id, s.id, s.current_revision)
  WHERE m.user_id = auth.uid() AND m.status = 'active'
    AND r.published_at IS NOT NULL AND v.published_at IS NOT NULL
    AND (c.everyone OR (
      'learner' = ANY(m.roles) AND (
        EXISTS (SELECT 1 FROM public.course_member_grants g
          WHERE (g.academy_id, g.course_id, g.user_id) = (c.academy_id, c.id, m.user_id))
        OR EXISTS (SELECT 1 FROM public.course_group_grants g
          JOIN public.group_learners gl ON (gl.academy_id, gl.group_id) = (g.academy_id, g.group_id)
          WHERE (g.academy_id, g.course_id) = (c.academy_id, c.id) AND gl.user_id = m.user_id)
      )
    ))
$$;

REVOKE ALL ON FUNCTION edumentor_private.author_academies(), edumentor_private.studyable_lesson_revisions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edumentor_private.author_academies(), edumentor_private.studyable_lesson_revisions()
  TO authenticated, service_role;

-- An uncorrelated IN (SELECT ...) is planned as a hashed subplan: it runs once per statement.
ALTER POLICY cue_access ON public.cues USING (
  academy_id IN (SELECT edumentor_private.author_academies())
  OR (academy_id, lesson_id, lesson_revision) IN (
    SELECT r.academy_id, r.lesson_id, r.revision FROM edumentor_private.studyable_lesson_revisions() r));
ALTER POLICY chapter_access ON public.chapters USING (
  academy_id IN (SELECT edumentor_private.author_academies())
  OR (academy_id, lesson_id, lesson_revision) IN (
    SELECT r.academy_id, r.lesson_id, r.revision FROM edumentor_private.studyable_lesson_revisions() r));
