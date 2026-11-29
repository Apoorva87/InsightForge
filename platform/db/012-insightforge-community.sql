CREATE TABLE public.user_badges (
  academy_id uuid NOT NULL,
  user_id uuid NOT NULL,
  badge text NOT NULL,
  scope text NOT NULL,
  earned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (academy_id, user_id, badge, scope),
  FOREIGN KEY (academy_id, user_id) REFERENCES public.memberships,
  CHECK ((badge IN ('first_lesson', 'five_lessons', 'helpful') AND scope = '')
    OR (badge IN ('perfect_score', 'course_complete') AND scope <> ''))
);

CREATE TABLE public.forum_topics (
  academy_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  lesson_id text,
  author_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120 AND btrim(title) <> ''),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked', 'closed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (academy_id, id),
  FOREIGN KEY (academy_id, author_id) REFERENCES public.memberships,
  FOREIGN KEY (academy_id, lesson_id) REFERENCES public.lessons
);
CREATE INDEX forum_topics_recent ON public.forum_topics (academy_id, created_at DESC, id DESC);

CREATE TABLE public.forum_posts (
  academy_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  topic_id uuid NOT NULL,
  parent_id uuid,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000 AND btrim(body) <> ''),
  opening boolean NOT NULL DEFAULT false CHECK (NOT opening OR parent_id IS NULL),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hidden_at timestamptz,
  hidden_by uuid,
  hidden_reason text CHECK (char_length(hidden_reason) BETWEEN 1 AND 500 AND btrim(hidden_reason) <> ''),
  PRIMARY KEY (academy_id, id),
  UNIQUE (academy_id, topic_id, id),
  FOREIGN KEY (academy_id, topic_id) REFERENCES public.forum_topics,
  FOREIGN KEY (academy_id, topic_id, parent_id) REFERENCES public.forum_posts (academy_id, topic_id, id),
  FOREIGN KEY (academy_id, author_id) REFERENCES public.memberships,
  FOREIGN KEY (academy_id, hidden_by) REFERENCES public.memberships,
  CHECK ((hidden_at IS NULL AND hidden_by IS NULL AND hidden_reason IS NULL)
    OR (hidden_at IS NOT NULL AND hidden_by IS NOT NULL AND hidden_reason IS NOT NULL))
);
CREATE UNIQUE INDEX forum_topic_opening ON public.forum_posts (academy_id, topic_id) WHERE opening;
CREATE INDEX forum_posts_recent ON public.forum_posts (academy_id, topic_id, created_at DESC, id DESC);
CREATE INDEX forum_posts_rate ON public.forum_posts (academy_id, author_id, created_at DESC);

ALTER TABLE public.user_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forum_posts ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_badge_read ON public.user_badges FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND edumentor_private.has_role(academy_id));
CREATE POLICY forum_topic_read ON public.forum_topics FOR SELECT TO authenticated USING (
  edumentor_private.has_role(academy_id) AND (
    lesson_id IS NULL OR edumentor_private.is_author(academy_id)
      OR edumentor_private.can_study(academy_id, lesson_id, NULL, NULL))
);
CREATE POLICY forum_post_read ON public.forum_posts FOR SELECT TO authenticated USING (
  hidden_at IS NULL AND EXISTS (
    SELECT 1 FROM public.forum_topics t
    WHERE (t.academy_id, t.id) = (forum_posts.academy_id, forum_posts.topic_id)
  )
);

REVOKE ALL ON public.user_badges, public.forum_topics, public.forum_posts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_badges, public.forum_topics, public.forum_posts TO authenticated;
GRANT SELECT, INSERT ON public.user_badges, public.forum_topics, public.forum_posts TO service_role;
GRANT UPDATE (status) ON public.forum_topics TO service_role;
GRANT UPDATE (hidden_at, hidden_by, hidden_reason) ON public.forum_posts TO service_role;
