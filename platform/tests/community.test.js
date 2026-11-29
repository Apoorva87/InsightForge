import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { migrate, scopedRequest } from '../db/database.js';
import { Academy, seedFixtures, User } from '../fixtures/data.js';
import { awardQuizBadges } from '../server/community.js';
import { createApi, createDevSessions } from '../server/http.js';
import { storeQuiz } from '../server/insightforge-quiz.js';
import { openTestDatabase, usePostgres } from './test-database.js';

const north = '/api/a/north';
const topics = north + '/forum/topics';
const badges = north + '/badges';
const unavailable = { error: 'Unavailable' };

async function start(t) {
  const db = await openTestDatabase();
  t.after(() => db.close());
  await seedFixtures(db);
  const sessions = createDevSessions(true);
  const server = createServer(createApi(db, sessions, { oauth: { handle: async () => false } }));
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const cookies = new Map();
  for (const identity of Object.keys(User)) {
    const response = await fetch(origin + '/api/dev/sign-in', {
      method: 'POST', body: JSON.stringify({ identity }), headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(response.status, 200);
    cookies.set(identity, response.headers.get('set-cookie').split(';')[0]);
    await response.arrayBuffer();
  }
  return {
    db,
    async call(user, method, path, payload) {
      const response = await fetch(origin + path, { method, headers: {
        ...(user && { Cookie: cookies.get(user) }),
        ...(payload !== undefined && { 'Content-Type': 'application/json' }),
      }, body: JSON.stringify(payload) });
      return { status: response.status, body: await response.json() };
    },
  };
}

async function expect(pending, status) {
  const result = await pending;
  assert.equal(result.status, status, JSON.stringify(result.body).slice(0, 500));
  return result.body;
}

test('academy forum enforces moderation, private badge shelves and a concurrent per-author rate limit', async (t) => {
  const { db, call } = await start(t);
  const openingText = '<strong>Opening text</strong> & more';
  const forbidden = await expect(call('sam', 'POST', topics, { title: 'Invisible', body: openingText }), 404);
  assert.deepEqual(forbidden, unavailable);
  const topic = await expect(call('owner', 'POST', topics, { title: 'Discussion', body: openingText }), 201);
  assert.equal(topic.status, 'open');
  assert.equal(topic.author_name, 'Owner');
  assert.equal(topic.post_count, 1);
  const path = topics + '/' + topic.id;
  const initial = await expect(call('sam', 'GET', path), 200);
  const opening = initial.posts[0];
  assert.equal(opening.body, openingText);
  assert.equal(opening.parent_id, null);
  assert.deepEqual(await expect(call('sam', 'GET', topics), 200), { topics: [topic] });
  assert.deepEqual(await expect(call('pat', 'GET', path), 404), unavailable);
  assert.deepEqual(await expect(call('pat', 'GET', topics + '/' + randomUUID()), 404), unavailable);
  assert.deepEqual(await expect(call('pat', 'GET', '/api/a/west/forum/topics/' + topic.id), 404), unavailable);
  assert.deepEqual(await expect(call('pat', 'POST', path + '/posts', { body: 'Outsider' }), 404), unavailable);
  assert.deepEqual(await expect(call(null, 'GET', badges), 404), unavailable);

  const other = await expect(call('owner', 'POST', topics, { title: 'Other topic', body: 'Welcome' }), 201);
  const unrelated = (await expect(call('owner', 'GET', topics + '/' + other.id), 200)).posts[0];
  assert.deepEqual(await expect(call('sam', 'POST', path + '/posts', { body: 'Wrong topic', parent_id: unrelated.id }), 404),
    unavailable);
  const reply = await expect(call('sam', 'POST', path + '/posts', { body: 'My reply', parent_id: opening.id }), 201);
  assert.equal(reply.author_name, 'Sam');
  assert.equal(reply.parent_id, opening.id);
  const moderate = path + '/posts/' + opening.id;
  const hidden = { hidden: true, reason: 'Moderator notes' };
  await expect(call('sam', 'PATCH', moderate, hidden), 404);
  await expect(call('owner', 'PATCH', moderate, { hidden: true, reason: '' }), 422);
  const removed = await expect(call('owner', 'PATCH', moderate, hidden), 200);
  assert.equal(removed.hidden, true);
  assert.equal(removed.body, null);
  assert.equal(removed.hidden_reason, hidden.reason);
  const learnerView = await expect(call('sam', 'GET', path), 200);
  assert.equal(learnerView.posts[0].hidden, true);
  assert.equal(learnerView.posts[0].hidden_reason, null);
  assert.equal(learnerView.posts[0].body, null);
  assert.equal(learnerView.posts[1].parent_id, opening.id);
  for (const user of [User.sam, User.owner]) {
    await scopedRequest(db, user, async (tx) => {
      const keys = [Academy.north.id, opening.id, reply.id];
      assert.deepEqual((await tx.query(`
        SELECT id FROM public.forum_posts WHERE academy_id = $1 AND id IN ($2, $3)
      `, keys)).rows, [{ id: reply.id }]);
    });
  }
  assert.deepEqual(await expect(call('sam', 'PATCH', path, { status: 'locked' }), 404), unavailable);
  for (const status of ['locked', 'closed']) {
    assert.equal((await expect(call('owner', 'PATCH', path, { status }), 200)).status, status);
    await expect(call('sam', 'POST', path + '/posts', { body: 'Locked' }), 409);
  }
  assert.equal((await expect(call('owner', 'PATCH', path, { status: 'open' }), 200)).status, 'open');

  const submissions = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    call('sam', 'POST', path + '/posts', { body: 'Reply ' + (i + 2) })));
  assert.deepEqual(submissions.map(({ status }) => status).sort(), [201, 201, 201, 201, 201, 201, 201, 201, 201, 429]);
  const throttled = submissions.find(({ status }) => status === 429).body;
  assert.ok(throttled.retry_after > 0 && throttled.retry_after <= 60);
  const ownBadges = await expect(call('sam', 'GET', badges), 200);
  assert.equal(ownBadges.badges.length, 1);
  const [helpful] = ownBadges.badges;
  assert.equal(helpful.badge, 'helpful');
  assert.equal(helpful.scope, '');
  assert.equal(helpful.title, 'Helpful');
  assert.match(helpful.criterion, /five/);
  assert.ok(Number.isFinite(Date.parse(helpful.earned_at)));
  assert.deepEqual(await expect(call('owner', 'GET', badges), 200), { badges: [] });
  assert.deepEqual(await expect(call('pat', 'GET', badges), 404), unavailable);
  await scopedRequest(db, User.owner, async (tx) => {
    const { rows } = await tx.query('SELECT badge FROM public.user_badges WHERE user_id = $1', [User.sam]);
    assert.deepEqual(rows, []);
  });

  // Set older fixture posts directly to verify cursor behavior without spending a minute on each page.
  await db.query(`
    INSERT INTO public.forum_posts (academy_id, topic_id, author_id, body, created_at)
    SELECT $1, $2, $3, 'Old reply ' || n, clock_timestamp() - interval '2 minutes' - n * interval '1 second'
    FROM generate_series(1, 50) AS n
  `, [Academy.north.id, topic.id, User.sam]);
  const latest = await expect(call('sam', 'GET', path), 200);
  assert.equal(latest.posts.length, 51);
  assert.equal(latest.posts[0].id, opening.id);
  const older = await expect(call('sam', 'GET', path + '?before=' + latest.next_before), 200);
  assert.equal(older.posts.length, 11);
  assert.equal(older.posts[0].id, opening.id);
  assert.equal(new Set([...latest.posts, ...older.posts].map(({ id }) => id)).size, 61);

  await db.query(`
    UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2
  `, [Academy.north.id, User.sam]);
  assert.deepEqual(await expect(call('sam', 'GET', path), 404), unavailable);
  assert.deepEqual(await expect(call('sam', 'GET', badges), 404), unavailable);
});

test('quiz badge awards respect scoped achievements and the current required graded lessons', async (t) => {
  const db = await openTestDatabase({ through: '012-insightforge-community.sql' });
  t.after(() => db.close());
  await seedFixtures(db);
  const { id: academy, course } = Academy.north;
  const learner = User.sam;
  const lessons = ['first', 'second', 'third', 'fourth', 'fifth', 'optional', 'watch-only'];
  const graded = Array.from({ length: 4 }, (_, index) => ({
    id: 'q' + index, prompt: 'Question ' + index, choices: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }],
  }));
  const key = Object.fromEntries(graded.map(({ id }) => [id, { answer: 'a', explanation: 'Feedback.', rewatch_seconds: 1 }]));
  const { rows: entries } = await db.query(`
    INSERT INTO public.lessons (academy_id, id)
    SELECT $1, value FROM unnest($2::text[]) AS value RETURNING id
  `, [academy, lessons]);
  for (const [index, { id }] of entries.entries()) {
    await db.query(`
      INSERT INTO public.lesson_media (academy_id, lesson_id, epoch, youtube_id, duration_s)
      VALUES ($1, $2, 1, 'LPZh9BOjkQs', 10)
    `, [academy, id]);
    await db.query(`
      INSERT INTO public.lesson_revisions
        (academy_id, lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, published_at, media_epoch)
      VALUES ($1, $2, 1, $3, $2, 'en', 'LPZh9BOjkQs', 10, '', clock_timestamp(), 1)
    `, [academy, id, String(index).padStart(64, '0')]);
    await db.query('UPDATE public.lessons SET current_revision = 1 WHERE academy_id = $1 AND id = $2', [academy, id]);
    await db.query('INSERT INTO public.lesson_packages VALUES ($1, $2, 1, \'{}\')', [academy, id]);
    if (id === 'watch-only') continue;
    await db.query(
      "INSERT INTO public.lesson_quizzes VALUES ($1, $2, 1, 75, '[]', $3)", [academy, id, JSON.stringify(graded)]);
    await db.query('INSERT INTO public.lesson_quiz_keys VALUES ($1, $2, 1, $3)', [academy, id, JSON.stringify(key)]);
  }
  await db.query('INSERT INTO public.course_revisions VALUES ($1, $2, 1, clock_timestamp())', [academy, course]);
  await db.query('UPDATE public.courses SET current_revision = 1 WHERE academy_id = $1 AND id = $2', [academy, course]);
  await db.query(`
    INSERT INTO public.course_lessons (academy_id, course_id, course_revision, lesson_id, position, required)
    SELECT $1, $2, 1, item.id, item.position, item.id <> 'optional'
    FROM unnest($3::text[]) WITH ORDINALITY AS item(id, position)
  `, [academy, course, lessons]);
  // A passing attempt already stored at migration 012 must count after the upgrade.
  await db.query(`
    INSERT INTO public.quiz_attempts (academy_id, lesson_id, revision, user_id, attempt_number,
      answers, correct_ids, score, total, passed)
    VALUES ($1, 'third', 1, $2, 1, '{}', '{}', 3, 4, true)
  `, [academy, learner]);
  await migrate(db, { postgres: usePostgres });
  async function pass(lesson, attempt, score, revision = 1) {
    return scopedRequest(db, learner, async (tx) => {
      await tx.exec('SET LOCAL ROLE service_role');
      await tx.query('SELECT 1 FROM public.memberships WHERE academy_id = $1 AND user_id = $2 FOR NO KEY UPDATE',
        [academy, learner]);
      await tx.query(`
        INSERT INTO public.quiz_attempts (academy_id, lesson_id, revision, user_id, attempt_number,
          answers, correct_ids, score, total, passed, graded_digest)
        SELECT $1, $2, $3, $4, $5, '{}', '{}', $6, 4, true, graded_digest
        FROM public.lesson_quizzes WHERE (academy_id, lesson_id, revision) = ($1, $2, $3)
      `, [academy, lesson, revision, learner, attempt, score]);
      return awardQuizBadges(tx, academy, learner, lesson, { score, total: 4 });
    });
  }
  assert.deepEqual((await pass('first', 1, 4)).map(({ badge }) => badge), ['first_lesson', 'perfect_score']);
  assert.deepEqual(await pass('first', 2, 4), []);
  assert.deepEqual(await pass('second', 1, 3), []);
  await db.query(`
    INSERT INTO public.lesson_revisions
      (academy_id, lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, published_at, media_epoch)
    SELECT academy_id, lesson_id, 2, repeat('f', 64), title, language, youtube_id, duration_s, summary, clock_timestamp(), media_epoch
    FROM public.lesson_revisions WHERE academy_id = $1 AND lesson_id = 'second' AND revision = 1
  `, [academy]);
  await db.query('UPDATE public.lessons SET current_revision = 2 WHERE academy_id = $1 AND id = \'second\'', [academy]);
  await db.query('INSERT INTO public.lesson_packages VALUES ($1, \'second\', 2, \'{}\')', [academy]);
  await db.transaction(async (tx) => storeQuiz(tx, [academy, 'second', 2], {
    pass_percent: 70, graded, practice: [], key,
  }));
  const lastTwo = await Promise.all([pass('fourth', 1, 3), pass('fifth', 1, 3)]);
  assert.deepEqual(lastTwo.flat(), []);
  assert.deepEqual(await pass('fifth', 2, 3), []);
  assert.deepEqual((await pass('second', 2, 3, 2)).map(({ badge }) => badge), ['five_lessons', 'course_complete']);
  assert.deepEqual(await pass('second', 3, 3, 2), []);
  const { rows } = await db.query(`
    SELECT badge, scope FROM public.user_badges WHERE academy_id = $1 AND user_id = $2 ORDER BY badge
  `, [academy, learner]);
  assert.deepEqual(rows, [
    { badge: 'course_complete', scope: course },
    { badge: 'first_lesson', scope: '' },
    { badge: 'five_lessons', scope: '' },
    { badge: 'perfect_score', scope: 'first' },
  ]);
});
