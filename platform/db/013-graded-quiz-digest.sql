-- A grader digest may be visible through RLS. Keep its salt and computation private
-- so the digest cannot be used to test guesses about the answer key.
CREATE TABLE edumentor_private.quiz_digest_salt (salt text NOT NULL);
REVOKE ALL ON edumentor_private.quiz_digest_salt FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO edumentor_private.quiz_digest_salt VALUES (gen_random_uuid()::text || gen_random_uuid()::text);

CREATE FUNCTION edumentor_private.graded_quiz_digest(
  academy uuid, lesson text, pass_percent integer, graded jsonb, answer_key jsonb
) RETURNS bytea
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = '' AS $$
  SELECT sha256(convert_to(jsonb_build_array(academy, lesson, pass_percent, questions.items, salt)::text, 'UTF8'))
  FROM edumentor_private.quiz_digest_salt
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(jsonb_build_array(question->>'id', question->>'prompt',
      answer_key->(question->>'id')->>'answer', choices.items)
      ORDER BY (question->>'id') COLLATE "C"), '[]'::jsonb) AS items
    FROM jsonb_array_elements(graded) AS question
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_array(choice->>'id', choice->>'text')
        ORDER BY (choice->>'id') COLLATE "C") AS items
      FROM jsonb_array_elements(question->'choices') AS choice
    ) choices
  ) questions
$$;
REVOKE ALL ON FUNCTION edumentor_private.graded_quiz_digest(uuid, text, integer, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION edumentor_private.graded_quiz_digest(uuid, text, integer, jsonb, jsonb)
  TO service_role;

ALTER TABLE public.lesson_quizzes ADD COLUMN graded_digest bytea;
UPDATE public.lesson_quizzes q
SET graded_digest = edumentor_private.graded_quiz_digest(q.academy_id, q.lesson_id, q.pass_percent, q.graded, k.key)
FROM public.lesson_quiz_keys k
WHERE (k.academy_id, k.lesson_id, k.revision) = (q.academy_id, q.lesson_id, q.revision);
ALTER TABLE public.lesson_quizzes ALTER COLUMN graded_digest SET NOT NULL;

-- Copy the digest to attempts so RLS can keep historical lesson revisions private.
ALTER TABLE public.quiz_attempts ADD COLUMN graded_digest bytea;
UPDATE public.quiz_attempts a SET graded_digest = q.graded_digest
FROM public.lesson_quizzes q
WHERE (q.academy_id, q.lesson_id, q.revision) = (a.academy_id, a.lesson_id, a.revision);
ALTER TABLE public.quiz_attempts ALTER COLUMN graded_digest SET NOT NULL;
DROP INDEX public.quiz_attempts_by_revision;
CREATE INDEX quiz_attempts_by_grader
  ON public.quiz_attempts (academy_id, lesson_id, user_id, graded_digest, score DESC, attempt_number);

ALTER POLICY quiz_attempt_own ON public.quiz_attempts USING (
  user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)
);
ALTER POLICY practice_response_own ON public.practice_responses USING (
  user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id)
);

CREATE OR REPLACE FUNCTION edumentor_private.learner_lesson_status(academy uuid, learner uuid)
RETURNS TABLE (course_id uuid, lesson_id text, lesson_position integer, required boolean, status text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.id, l.lesson_id, l.position, l.required,
    CASE WHEN jsonb_array_length(q.graded) > 0 THEN
      CASE
        WHEN EXISTS (
          SELECT 1 FROM public.quiz_attempts a
          WHERE (a.academy_id, a.lesson_id, a.graded_digest, a.user_id) =
            (c.academy_id, v.lesson_id, q.graded_digest, learner) AND a.passed
        ) THEN 'completed'
        WHEN p.user_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM public.quiz_attempts a
          WHERE (a.academy_id, a.lesson_id, a.graded_digest, a.user_id) =
            (c.academy_id, v.lesson_id, q.graded_digest, learner)
        ) THEN 'started'
        ELSE 'not_started'
      END
      WHEN p.user_id IS NULL THEN 'not_started'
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
  LEFT JOIN public.lesson_quizzes q ON (q.academy_id, q.lesson_id, q.revision)
    = (c.academy_id, v.lesson_id, v.revision)
  WHERE c.academy_id = academy AND r.published_at IS NOT NULL
    AND c.id IN (SELECT edumentor_private.reportable_courses(academy, learner))
$$;
