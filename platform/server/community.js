import { scopedRequest } from '../db/database.js';
import { uuid } from './academy-staff.js';
import { stableId } from './bundles.js';
import { academyId, conflict, first, RequestError, unavailable } from './library.js';

const badgeDetails = {
  first_lesson: { title: 'First lesson', criterion: 'Pass your first graded lesson quiz.' },
  perfect_score: { title: 'Perfect score', criterion: 'Answer every graded question in a lesson correctly.' },
  five_lessons: { title: 'Five lessons', criterion: 'Pass graded quizzes in five different lessons.' },
  course_complete: { title: 'Course complete', criterion: 'Pass the graded quiz in every required lesson of a course.' },
  helpful: { title: 'Helpful', criterion: 'Reply five times in the academy forum.' },
};

async function awardBadge(tx, academy, user, badge, scope = '') {
  const award = await first(tx, `
    INSERT INTO public.user_badges (academy_id, user_id, badge, scope)
    VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING badge
  `, [academy, user, badge, scope]);
  return award && { ...award, ...badgeDetails[badge] };
}

// Called after recording a passing attempt with the caller's membership row locked.
export async function awardQuizBadges(tx, academy, user, lesson, { score, total }) {
  const awards = [await awardBadge(tx, academy, user, 'first_lesson')];
  if (score === total) awards.push(await awardBadge(tx, academy, user, 'perfect_score', lesson));
  const completed = await first(tx, `
    WITH live_quizzes AS (
      SELECT q.lesson_id, q.graded_digest
      FROM public.lessons l
      JOIN public.lesson_quizzes q ON (q.academy_id, q.lesson_id, q.revision)
        = (l.academy_id, l.id, l.current_revision)
      WHERE l.academy_id = $1 AND jsonb_array_length(q.graded) > 0
    ), passed_lessons AS (
      SELECT q.lesson_id FROM live_quizzes q
      WHERE EXISTS (
        SELECT 1 FROM public.quiz_attempts a
        WHERE (a.academy_id, a.lesson_id, a.user_id, a.graded_digest)
          = ($1, q.lesson_id, $2, q.graded_digest) AND a.passed
      )
    )
    SELECT (SELECT count(*)::int FROM passed_lessons) AS lesson_count, ARRAY(
      SELECT c.id FROM public.courses c
      JOIN public.course_lessons completed
        ON (completed.academy_id, completed.course_id, completed.course_revision)
          = (c.academy_id, c.id, c.current_revision)
      WHERE c.academy_id = $1 AND c.kind = 'course' AND completed.lesson_id = $3 AND completed.required
        AND edumentor_private.enrolled_in(c.academy_id, c.id, c.current_revision)
        AND NOT EXISTS (
          SELECT 1 FROM public.course_lessons cl
          JOIN live_quizzes q ON q.lesson_id = cl.lesson_id
          LEFT JOIN passed_lessons p ON p.lesson_id = cl.lesson_id
          WHERE (cl.academy_id, cl.course_id, cl.course_revision) = (c.academy_id, c.id, c.current_revision)
            AND cl.required AND p.lesson_id IS NULL
        )
      ORDER BY c.id
    ) AS course_ids
  `, [academy, user, lesson]);
  if (completed.lesson_count >= 5) awards.push(await awardBadge(tx, academy, user, 'five_lessons'));
  for (const course of completed.course_ids) awards.push(await awardBadge(tx, academy, user, 'course_complete', course));
  return awards.filter(Boolean);
}

export function listBadges(db, user, slug) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const { rows } = await tx.query(`
      SELECT badge, scope, earned_at FROM public.user_badges
      WHERE academy_id = $1 AND user_id = auth.uid() ORDER BY earned_at DESC, badge, scope
    `, [academy]);
    return { badges: rows.map((row) => ({ ...row, ...badgeDetails[row.badge] })) };
  });
}

function forumRequest(db, user, slug, write, admin, operation) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    await tx.exec('SET LOCAL ROLE service_role');
    // The same membership lock serializes writes by this author and holds through revocation.
    const member = await first(tx, `
      SELECT roles FROM public.memberships
      WHERE academy_id = $1 AND user_id = auth.uid() AND status = 'active'
      ${write ? 'FOR NO KEY UPDATE' : 'FOR SHARE'}
    `, [academy]);
    if (!member || (admin && !member.roles.includes('admin'))) throw unavailable();
    await tx.exec('SET LOCAL ROLE authenticated');
    return operation(tx, academy, member.roles.includes('admin'));
  });
}

async function checkTopic(tx, academy, topicId) {
  const topic = await first(tx, 'SELECT id FROM public.forum_topics WHERE academy_id = $1 AND id = $2',
    [academy, topicId]);
  if (!topic) throw unavailable();
}

const topicFields = `
  t.id, t.title, t.lesson_id, t.status, t.created_at, u.display_name AS author_name,
  (SELECT count(*)::int FROM public.forum_posts p
   WHERE p.academy_id = t.academy_id AND p.topic_id = t.id) AS post_count
`;
const topicsWithAuthors = 'FROM public.forum_topics t JOIN public.users u ON u.id = t.author_id';

function topicSummary(tx, academy, topicId) {
  return first(tx, `SELECT ${topicFields} ${topicsWithAuthors} WHERE t.academy_id = $1 AND t.id = $2`,
    [academy, topicId]);
}

export function listForumTopics(db, user, slug) {
  return forumRequest(db, user, slug, false, false, async (tx, academy) => {
    const { rows: visible } = await tx.query('SELECT id FROM public.forum_topics WHERE academy_id = $1', [academy]);
    await tx.exec('SET LOCAL ROLE service_role');
    const { rows: topics } = await tx.query(`
      SELECT ${topicFields} ${topicsWithAuthors}
      WHERE t.academy_id = $1 AND t.id = ANY($2::uuid[]) ORDER BY t.created_at DESC, t.id DESC
    `, [academy, visible.map(({ id }) => id)]);
    return { topics };
  });
}

const postFields = `
  p.id, p.parent_id, u.display_name AS author_name, p.created_at, p.hidden_at IS NOT NULL AS hidden,
  CASE WHEN p.hidden_at IS NULL THEN p.body END AS body,
  CASE WHEN $3::boolean THEN p.hidden_reason END AS hidden_reason
`;
const postsWithAuthors = 'FROM public.forum_posts p JOIN public.users u ON u.id = p.author_id';

export function readForumTopic(db, user, slug, topicId, before) {
  return forumRequest(db, user, slug, false, false, async (tx, academy, admin) => {
    await checkTopic(tx, academy, topicId);
    await tx.exec('SET LOCAL ROLE service_role');
    const params = [academy, topicId, admin];
    const topic = await topicSummary(tx, academy, topicId);
    const opening = await first(tx, `
      SELECT ${postFields} ${postsWithAuthors} WHERE p.academy_id = $1 AND p.topic_id = $2 AND p.opening
    `, params);
    if (before && (!uuid.test(before) || !await first(tx, `
      SELECT 1 FROM public.forum_posts WHERE academy_id = $1 AND topic_id = $2 AND id = $3 AND NOT opening
    `, [academy, topicId, before]))) throw unavailable();
    const { rows } = await tx.query(`
      SELECT ${postFields} ${postsWithAuthors}
      WHERE p.academy_id = $1 AND p.topic_id = $2 AND NOT p.opening
        AND ($4::uuid IS NULL OR (p.created_at, p.id) < (
          SELECT created_at, id FROM public.forum_posts WHERE academy_id = $1 AND topic_id = $2 AND id = $4
        ))
      ORDER BY p.created_at DESC, p.id DESC LIMIT 51
    `, [...params, before || null]);
    const next_before = rows.length > 50 ? rows[49].id : null;
    const posts = rows.slice(0, 50).reverse();
    if (opening) posts.unshift(opening);
    return { topic, posts, ...(next_before && { next_before }) };
  });
}

const invalid = (field, message) =>
  new RequestError(422, { error: 'Check the highlighted fields.', fields: { [field]: message } });

function plainText(value, field, max) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || [...trimmed].length > max || !trimmed.isWellFormed() || trimmed.includes('\0')) {
    throw invalid(field, 'Enter between 1 and ' + max + ' characters.');
  }
  return trimmed;
}

async function checkPostRate(tx, academy, user) {
  const limit = await first(tx, `
    WITH reference AS MATERIALIZED (SELECT clock_timestamp() AS now)
    SELECT GREATEST(1, ceil(EXTRACT(epoch FROM (created_at + interval '1 minute' - reference.now))))::int
      AS retry_after
    FROM public.forum_posts CROSS JOIN reference
    WHERE academy_id = $1 AND author_id = $2 AND created_at > reference.now - interval '1 minute'
    ORDER BY created_at DESC OFFSET 9 LIMIT 1
  `, [academy, user]);
  if (limit) throw new RequestError(429, { error: 'Try posting again in a moment.', ...limit });
}

export function createForumTopic(db, user, slug, readBody) {
  return forumRequest(db, user, slug, true, true, async (tx, academy) => {
    const input = readBody();
    const title = plainText(input?.title, 'title', 120);
    const body = plainText(input?.body, 'body', 4000);
    const lesson = input?.lesson_id ?? null;
    if (lesson !== null && (!stableId.test(typeof lesson === 'string' ? lesson : '') || !await first(tx, `
      SELECT 1 FROM public.lessons WHERE academy_id = $1 AND id = $2
    `, [academy, lesson]))) throw unavailable();
    await tx.exec('SET LOCAL ROLE service_role');
    await checkPostRate(tx, academy, user);
    const { id } = await first(tx, `
      INSERT INTO public.forum_topics (academy_id, author_id, title, lesson_id)
      VALUES ($1, $2, $3, $4) RETURNING id
    `, [academy, user, title, lesson]);
    await tx.query(`
      INSERT INTO public.forum_posts (academy_id, topic_id, author_id, body, opening)
      VALUES ($1, $2, $3, $4, true)
    `, [academy, id, user, body]);
    return topicSummary(tx, academy, id);
  });
}

export function createForumPost(db, user, slug, topicId, readBody) {
  return forumRequest(db, user, slug, true, false, async (tx, academy, admin) => {
    await checkTopic(tx, academy, topicId);
    const input = readBody();
    const body = plainText(input?.body, 'body', 4000);
    const parent = input?.parent_id ?? null;
    await tx.exec('SET LOCAL ROLE service_role');
    const topic = await first(tx, `
      SELECT status FROM public.forum_topics WHERE academy_id = $1 AND id = $2 FOR SHARE
    `, [academy, topicId]);
    if (parent !== null && (typeof parent !== 'string' || !uuid.test(parent) || !await first(tx, `
      SELECT 1 FROM public.forum_posts WHERE academy_id = $1 AND topic_id = $2 AND id = $3
    `, [academy, topicId, parent]))) throw unavailable();
    if (topic.status !== 'open') throw conflict('This topic is closed to new replies.');
    await checkPostRate(tx, academy, user);
    const { id } = await first(tx, `
      INSERT INTO public.forum_posts (academy_id, topic_id, author_id, body, parent_id)
      VALUES ($1, $2, $3, $4, $5) RETURNING id
    `, [academy, topicId, user, body, parent]);
    const helpful = await first(tx, `
      SELECT count(*) >= 5 AS earned FROM public.forum_posts
      WHERE academy_id = $1 AND author_id = $2 AND NOT opening AND hidden_at IS NULL
    `, [academy, user]);
    if (helpful.earned) await awardBadge(tx, academy, user, 'helpful');
    return first(tx, `
      SELECT ${postFields} ${postsWithAuthors} WHERE p.academy_id = $1 AND p.id = $2
    `, [academy, id, admin]);
  });
}

export function updateForumTopic(db, user, slug, topicId, readBody) {
  return forumRequest(db, user, slug, true, true, async (tx, academy) => {
    await checkTopic(tx, academy, topicId);
    const { status } = readBody() ?? {};
    if (!['open', 'locked', 'closed'].includes(status)) throw invalid('status', 'Choose a valid topic status.');
    await tx.exec('SET LOCAL ROLE service_role');
    await tx.query('UPDATE public.forum_topics SET status = $3 WHERE academy_id = $1 AND id = $2',
      [academy, topicId, status]);
    return topicSummary(tx, academy, topicId);
  });
}

export function hideForumPost(db, user, slug, topicId, postId, readBody) {
  return forumRequest(db, user, slug, true, true, async (tx, academy) => {
    await checkTopic(tx, academy, topicId);
    await tx.exec('SET LOCAL ROLE service_role');
    const post = await first(tx, `
      SELECT 1 FROM public.forum_posts WHERE academy_id = $1 AND topic_id = $2 AND id = $3
    `, [academy, topicId, postId]);
    if (!post) throw unavailable();
    const input = readBody();
    if (input?.hidden !== true) throw invalid('hidden', 'Choose to hide the post.');
    const reason = plainText(input.reason, 'reason', 500);
    await tx.query(`
      UPDATE public.forum_posts SET hidden_reason = $3, hidden_by = $4, hidden_at = clock_timestamp()
      WHERE academy_id = $1 AND id = $2 AND hidden_at IS NULL
    `, [academy, postId, reason, user]);
    return first(tx, `
      SELECT ${postFields} ${postsWithAuthors} WHERE p.academy_id = $1 AND p.id = $2
    `, [academy, postId, true]);
  });
}
