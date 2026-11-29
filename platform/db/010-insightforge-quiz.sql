CREATE TABLE public.lesson_quizzes (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  pass_percent integer NOT NULL CHECK (pass_percent BETWEEN 1 AND 100),
  practice jsonb NOT NULL CHECK (jsonb_typeof(practice) = 'array' AND jsonb_array_length(practice) <= 12),
  graded jsonb NOT NULL CHECK (jsonb_typeof(graded) = 'array' AND jsonb_array_length(graded) <= 20),
  PRIMARY KEY (academy_id, lesson_id, revision),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_packages (academy_id, lesson_id, revision) ON DELETE CASCADE
);

CREATE TABLE public.lesson_quiz_keys (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  key jsonb NOT NULL CHECK (jsonb_typeof(key) = 'object'),
  PRIMARY KEY (academy_id, lesson_id, revision),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_quizzes (academy_id, lesson_id, revision) ON DELETE CASCADE
);

CREATE TABLE public.quiz_attempts (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  user_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  correct_ids text[] NOT NULL,
  score integer NOT NULL CHECK (score BETWEEN 0 AND total),
  total integer NOT NULL CHECK (total BETWEEN 1 AND 20),
  passed boolean NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (academy_id, user_id, lesson_id, attempt_number),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_quizzes (academy_id, lesson_id, revision) ON DELETE CASCADE,
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships (academy_id, user_id)
);

CREATE INDEX quiz_attempts_by_revision
  ON public.quiz_attempts (academy_id, lesson_id, revision, user_id, score DESC, attempt_number);

CREATE TABLE public.practice_responses (
  academy_id uuid NOT NULL,
  lesson_id text NOT NULL,
  revision integer NOT NULL,
  user_id uuid NOT NULL,
  question_id text NOT NULL,
  choice_id text NOT NULL,
  correct boolean NOT NULL,
  answered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (academy_id, lesson_id, revision, user_id, question_id),
  FOREIGN KEY (academy_id, lesson_id, revision)
    REFERENCES public.lesson_quizzes (academy_id, lesson_id, revision) ON DELETE CASCADE,
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships (academy_id, user_id)
);

ALTER TABLE public.lesson_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_quiz_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practice_responses ENABLE ROW LEVEL SECURITY;

CREATE POLICY lesson_quiz_read ON public.lesson_quizzes FOR SELECT TO authenticated USING (
  EXISTS (
    SELECT 1 FROM public.lesson_packages p
    WHERE (p.academy_id, p.lesson_id, p.revision) =
      (lesson_quizzes.academy_id, lesson_quizzes.lesson_id, lesson_quizzes.revision)
  )
);

CREATE POLICY quiz_attempt_own ON public.quiz_attempts FOR SELECT TO authenticated USING (
  user_id = auth.uid() AND edumentor_private.has_role(academy_id)
);

CREATE POLICY practice_response_own ON public.practice_responses FOR SELECT TO authenticated USING (
  user_id = auth.uid() AND edumentor_private.has_role(academy_id)
);

REVOKE ALL ON public.lesson_quizzes, public.lesson_quiz_keys, public.quiz_attempts, public.practice_responses
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lesson_quizzes, public.quiz_attempts, public.practice_responses TO authenticated;
GRANT SELECT, INSERT ON public.lesson_quizzes, public.lesson_quiz_keys, public.quiz_attempts, public.practice_responses
  TO service_role;

CREATE OR REPLACE FUNCTION edumentor_private.learner_lesson_status(academy uuid, learner uuid)
RETURNS TABLE (course_id uuid, lesson_id text, lesson_position integer, required boolean, status text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.id, l.lesson_id, l.position, l.required,
    CASE WHEN jsonb_array_length(q.graded) > 0 THEN
      CASE
        WHEN EXISTS (
          SELECT 1 FROM public.quiz_attempts a
          WHERE (a.academy_id, a.lesson_id, a.revision, a.user_id) =
            (c.academy_id, v.lesson_id, v.revision, learner) AND a.passed
        ) THEN 'completed'
        WHEN p.user_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM public.quiz_attempts a
          WHERE (a.academy_id, a.lesson_id, a.revision, a.user_id) =
            (c.academy_id, v.lesson_id, v.revision, learner)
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
