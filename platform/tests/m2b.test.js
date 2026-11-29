import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Academy, User, seedFixtures } from '../fixtures/data.js';
import { createApi, createDevSessions } from '../server/http.js';
import { acceptInvitation, ensureIdentityMode, googleIssuer, inviteFirstAdmin, pendingInvitations, resolveIdentity } from '../server/identity.js';
import { openTestDatabase, usePostgres } from './test-database.js';

const north = '/api/a/north';
const captions = 'WEBVTT\n\nfirst\n00:00.000 --> 00:09.000\nFirst cue\n';
const asset = { lesson_id: 'field-observation', title: 'Field observation', youtube_id: 'M7lc1UVf-VE',
  duration_s: 10, captions_vtt: captions };
const publishPath = (revision) => north + '/lessons/' + asset.lesson_id + '/revisions/' + revision + '/publish';
const collectionPath = (kind, slug) => north + '/' + kind + 's/' + slug;
const denied = { status: 404, body: { error: 'Unavailable' } };

async function start(t) {
  const db = await openTestDatabase();
  await seedFixtures(db);
  const server = createServer(createApi(db, createDevSessions(true)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  });
  const port = server.address().port;
  const cookies = new Map();
  async function request(user, method, path, body) {
    const response = await fetch('http://127.0.0.1:' + port + path, {
      method,
      headers: { ...(cookies.has(user) ? { Cookie: cookies.get(user) } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (path === '/api/dev/sign-in') cookies.set(user, response.headers.get('set-cookie').split(';')[0]);
    return { status: response.status, body: await response.json() };
  }
  for (const identity of Object.keys(User)) await request(identity, 'POST', '/api/dev/sign-in', { identity });
  return { db, request, port, cookies };
}

async function expectStatus(promise, status) {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}

async function newCollection(request, kind, slug, lesson = asset.lesson_id, required = true) {
  const path = collectionPath(kind, slug);
  const payload = { slug, title: slug, ...(kind === 'course' ? { level: 'intermediate' } : {}) };
  await expectStatus(request('dana', 'POST', north + '/' + kind + 's', payload), 201);
  const draft = await expectStatus(request('dana', 'PUT', path + '/lessons', {
    lessons: [{ lesson_id: lesson, required }],
  }), 200);
  assert.equal(draft.published_revision, null);
  assert.equal(draft.has_unpublished_changes, true);
  return path;
}

test('authoring, scoped grants, corrections and group rollups agree through the HTTP API', async (t) => {
  const { db, request } = await start(t);
  const northId = Academy.north.id;
  const lee = '30000000-0000-4000-8000-000000000055';
  await db.query("INSERT INTO public.users VALUES ($1, 'Lee')", [lee]);
  await db.query("INSERT INTO public.memberships VALUES ($1, $2, '{learner}', 'active')", [northId, lee]);

  const create = { name: 'Morning', learner_ids: [User.sam, lee], educator_ids: [User.dana] };
  assert.deepEqual(await request('dana', 'POST', north + '/groups', create), denied);
  await expectStatus(request('owner', 'POST', north + '/groups', { ...create, educator_ids: [User.sam] }), 422);
  const group = await expectStatus(request('owner', 'POST', north + '/groups', create), 201);
  const outside = await expectStatus(request('owner', 'POST', north + '/groups', { name: 'Evening', learner_ids: [User.sam] }), 201);
  assert.deepEqual(await request('dana', 'GET', north + '/reports/groups/' + outside.id), denied);
  const grantable = (await expectStatus(request('dana', 'GET', north + '/authoring'), 200)).grantable;
  assert.deepEqual(grantable, { everyone: false, learner_ids: [lee, User.sam], group_ids: [group.id] });

  await expectStatus(request('dana', 'POST', north + '/lessons', asset), 201);
  const course = await newCollection(request, 'course', 'field', asset.lesson_id, false);
  const playlist = await newCollection(request, 'playlist', 'field');
  await expectStatus(request('dana', 'POST', course + '/publish'), 409);
  assert.deepEqual(await request('sam', 'GET', course), denied);
  await expectStatus(request('dana', 'POST', publishPath(1)), 200);
  for (const path of [course, playlist]) {
    assert.equal((await expectStatus(request('dana', 'POST', path + '/publish'), 200)).published_revision, 1);
    await expectStatus(request('dana', 'POST', path + '/publish'), 409);
  }

  const visibility = (everyone, learner_ids = [], group_ids = []) => ({ everyone, learner_ids, group_ids });
  await expectStatus(request('owner', 'PUT', course + '/visibility', visibility(false, [User.sam], [outside.id])), 200);
  const groupGrant = await expectStatus(request('dana', 'PUT', course + '/visibility', visibility(false, [], [group.id])), 200);
  assert.deepEqual(groupGrant, { ...visibility(false, [], [group.id]), others: 1 });
  await expectStatus(request('dana', 'PUT', course + '/visibility', visibility(false, [], [outside.id])), 422);
  await expectStatus(request('dana', 'PUT', course + '/visibility', visibility(true, [], [group.id])), 422);
  await expectStatus(request('dana', 'PUT', playlist + '/visibility', visibility(false, [User.sam])), 200);
  assert.deepEqual((await expectStatus(request('sam', 'GET', north + '/courses'), 200)).map(({ kind }) => kind), ['course', 'playlist']);
  assert.equal((await expectStatus(request('sam', 'GET', course), 200)).kind, 'course');
  assert.equal((await expectStatus(request('sam', 'GET', playlist), 200)).kind, 'playlist');

  const lesson = course + '/lessons/' + asset.lesson_id;
  const initial = await expectStatus(request('sam', 'GET', lesson), 200);
  const watch = { kind: 'watch', media_epoch: initial.media_epoch, start_s: 0, end_s: 9,
    resume_s: 9, event_time: new Date().toISOString() };
  await expectStatus(request('sam', 'PUT', lesson + '/progress', watch), 200);
  const learnerReport = north + '/reports/learners/' + User.sam;
  const groupReport = north + '/reports/groups/' + group.id;
  const individual = await expectStatus(request('dana', 'GET', learnerReport), 200);
  assert.deepEqual(individual.courses.map(({ kind }) => kind), ['course', 'playlist']);
  const report = await expectStatus(request('dana', 'GET', groupReport), 200);
  assert.equal(report.learner_count, 2);
  assert.equal(report.courses.length, 1);
  assert.deepEqual(report.courses[0].lessons, [{
    lesson_id: asset.lesson_id, title: asset.title, completed: 1, started: 0, not_started: 1, quiz: null,
  }]);
  assert.equal(report.courses[0].learners_completed, 1);
  assert.deepEqual(report.learners.map((person) => person.courses), [
    [{ slug: 'field', kind: 'course', lessons_completed: 0, lessons_total: 1 }],
    [{ slug: 'field', kind: 'course', lessons_completed: 1, lessons_total: 1 }],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /resume_s|watched_intervals|event_time/);
  assert.deepEqual(await request('sam', 'GET', groupReport), denied);

  // A revoked learner's direct grant is suspended and omitted from visibility counts.
  await db.query("UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2", [northId, User.sam]);
  const revoked = await expectStatus(request('owner', 'PUT', playlist + '/visibility', visibility(false)), 200);
  assert.deepEqual(revoked, { ...visibility(false), others: 0 });
  assert.deepEqual(await request('sam', 'GET', playlist), denied);
  await db.query("UPDATE public.memberships SET status = 'active' WHERE academy_id = $1 AND user_id = $2", [northId, User.sam]);
  assert.equal((await expectStatus(request('sam', 'GET', playlist), 200)).lessons[0].resume_s, 9);

  await expectStatus(request('dana', 'POST', north + '/lessons', { ...asset, title: 'Corrected', duration_s: 10.4 }), 201);
  const receipt = await expectStatus(request('dana', 'POST', publishPath(2)), 200);
  assert.deepEqual(receipt.reaches, { courses: 1, playlists: 1, learners: 2 });
  const corrected = await expectStatus(request('sam', 'GET', lesson), 200);
  assert.equal(corrected.revision, 2);
  assert.equal(corrected.media_epoch, initial.media_epoch);
  assert.equal(corrected.progress.resume_s, 9);
  assert.equal((await expectStatus(request('sam', 'PUT', lesson + '/progress', watch), 200)).revision, 2);

  await expectStatus(request('owner', 'PUT', course + '/visibility', visibility(false)), 200);
  assert.deepEqual(await request('sam', 'GET', lesson), denied);
  assert.deepEqual(await expectStatus(request('dana', 'POST', publishPath(2)), 200), receipt);
  await expectStatus(request('dana', 'PUT', course + '/visibility', visibility(false, [], [group.id])), 200);
  await expectStatus(request('dana', 'POST', north + '/lessons', { ...asset, youtube_id: 'Y8uXUs6M2Tg' }), 201);
  await expectStatus(request('dana', 'POST', publishPath(3)), 200);
  const changed = await expectStatus(request('sam', 'GET', lesson), 200);
  assert.notEqual(changed.media_epoch, initial.media_epoch);
  assert.deepEqual(changed.notice, { kind: 'video-changed' });
  assert.equal(changed.progress, null);
  await expectStatus(request('sam', 'PUT', lesson + '/progress', watch), 409);
  const resetReport = await expectStatus(request('dana', 'GET', groupReport), 200);
  assert.equal(resetReport.courses[0].learners_completed, 0);
  assert.equal(resetReport.courses[0].lessons[0].not_started, 2);

  // Sharing with another group Dana teaches adds the playlist to Sam's individual report only.
  await expectStatus(request('owner', 'PUT', north + '/groups/' + outside.id + '/educators', { educator_ids: [User.dana] }), 200);
  await expectStatus(request('owner', 'PUT', playlist + '/visibility', visibility(false, [], [outside.id])), 200);
  assert.deepEqual((await expectStatus(request('dana', 'GET', learnerReport), 200)).courses.map(({ kind }) => kind), ['course', 'playlist']);
  assert.deepEqual((await expectStatus(request('dana', 'GET', groupReport), 200)).courses.map(({ kind }) => kind), ['course']);
  // Only the selected group or everyone grants count in group statistics.
  await expectStatus(request('owner', 'PUT', playlist + '/visibility', visibility(true, [User.sam])), 200);
  const broad = await expectStatus(request('dana', 'GET', groupReport), 200);
  assert.deepEqual(broad.courses.map(({ kind, learner_count }) => [kind, learner_count]), [['course', 2], ['playlist', 2]]);
});

test('a partial upload body holds no database transaction and invalid bodies preserve access responses', async (t) => {
  const { request, port, cookies } = await start(t);
  const slow = httpRequest({ hostname: '127.0.0.1', port, method: 'POST', path: north + '/lessons',
    headers: { Cookie: cookies.get('dana'), 'Content-Type': 'application/json', 'Content-Length': '2' } });
  let aborted;
  const response = new Promise((resolve, reject) => {
    slow.once('response', (result) => { result.resume(); resolve(result.statusCode); });
    slow.once('error', (error) => { if (!aborted) reject(error); });
  });
  try {
    await new Promise((resolve, reject) => slow.write('{', (error) => error ? reject(error) : resolve()));
    await expectStatus(Promise.race([
      request('owner', 'GET', north + '/authoring'),
      delay(1200).then(() => { throw new Error('An unrelated read was blocked by the partial body.'); }),
    ]), 200);
    slow.end('}');
    assert.equal(await response, 422);
  } finally {
    aborted = true;
    slow.destroy();
  }
  const bad = (identity) => fetch('http://127.0.0.1:' + port + north + '/lessons', {
    method: 'POST', body: '{', headers: { Cookie: cookies.get(identity), 'Content-Type': 'application/json' },
  });
  assert.equal((await bad('sam')).status, 404);
  assert.equal((await bad('dana')).status, 400);
});

test('first-admin invite and database modes are isolated', async (t) => {
  const google = await openTestDatabase();
  t.after(() => google.close());
  const invitation = await inviteFirstAdmin(google, 'ADMIN@example.test');
  assert.equal((await inviteFirstAdmin(google, 'admin@example.test')).id, invitation.id);
  await assert.rejects(inviteFirstAdmin(google, 'second@example.test'), /already pending/);
  await assert.rejects(ensureIdentityMode(google, 'fixtures'), /initialized for google/);
  const user = await resolveIdentity(google, googleIssuer, 'admin-subject', 'Owner');
  const info = { user, issuer: googleIssuer, email: 'admin@example.test' };
  assert.equal((await pendingInvitations(google, info))[0].id, invitation.id);
  assert.equal((await pendingInvitations(google, { ...info, issuer: 'https://fixture.test' })).length, 0);
  assert.equal((await pendingInvitations(google, { ...info, email: 'other@example.test' })).length, 0);
  assert.deepEqual(await acceptInvitation(google, info, invitation.id), { academy: 'edumentor' });
  assert.deepEqual(await acceptInvitation(google, info, invitation.id), { academy: 'edumentor' });
  await assert.rejects(inviteFirstAdmin(google, 'admin@example.test'), /already has an active admin/);
  const fixtures = await openTestDatabase();
  t.after(() => fixtures.close());
  await seedFixtures(fixtures);
  await assert.rejects(ensureIdentityMode(fixtures, 'google'), /different sign-in mode/);
  await ensureIdentityMode(fixtures, 'fixtures');
  await assert.rejects(inviteFirstAdmin(fixtures, 'admin@example.test'), /initialized for fixtures/);
});

async function blockedOn(db, sqlPattern, count = 1) {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const { rows } = await db.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND query LIKE $1 AND cardinality(pg_blocking_pids(pid)) > 0',
      [sqlPattern]);
    if (rows.length >= count) return;
    await delay(10);
  }
  throw new Error('The concurrent request never waited for the lesson lock.');
}

test('PostgreSQL serializes two publishes of the same revision', { skip: !usePostgres }, async (t) => {
  const { db, request } = await start(t);
  await expectStatus(request('dana', 'POST', north + '/lessons', asset), 201);
  let both;
  await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM public.lessons WHERE id = $1 FOR UPDATE', [asset.lesson_id]);
    both = Promise.all([request('dana', 'POST', publishPath(1)), request('owner', 'POST', publishPath(1))]);
    await blockedOn(db, '%SELECT current_revision FROM public.lessons%FOR UPDATE%', 2);
  });
  const results = await both;
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].status, 200);
  const { rows } = await db.query('SELECT count(*)::int AS count FROM public.lesson_publications');
  assert.equal(rows[0].count, 1);
});

test('PostgreSQL import racing a publish commits a complete revision before it goes live', { skip: !usePostgres }, async (t) => {
  const { db, request } = await start(t);
  await expectStatus(request('dana', 'POST', north + '/lessons', asset), 201);
  await expectStatus(request('dana', 'POST', publishPath(1)), 200);
  let imported, published;
  await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM public.lessons WHERE id = $1 FOR UPDATE', [asset.lesson_id]);
    imported = request('dana', 'POST', north + '/lessons', { ...asset, title: 'Race checked' });
    await blockedOn(db, '%SELECT id FROM public.lessons%FOR UPDATE%');
    published = request('owner', 'POST', publishPath(2));
    await blockedOn(db, '%SELECT current_revision FROM public.lessons%FOR UPDATE%');
  });
  assert.equal((await expectStatus(imported, 201)).revision, 2);
  assert.equal((await expectStatus(published, 200)).revision, 2);
  const preview = await expectStatus(request('dana', 'GET', north + '/lessons/' + asset.lesson_id + '/revisions/2'), 200);
  assert.ok(preview.published_at);
  assert.equal(preview.title, 'Race checked');
  assert.equal(preview.cues[0].text, 'First cue');
});

test('PostgreSQL visibility writes coexist with foreign-key key-share locks', { skip: !usePostgres }, async (t) => {
  const { db, request } = await start(t);
  const { id, course } = Academy.north;
  await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM public.academies WHERE id = $1 FOR KEY SHARE', [id]);
    await tx.query('SELECT id FROM public.courses WHERE academy_id = $1 AND id = $2 FOR KEY SHARE', [id, course]);
    await expectStatus(Promise.race([
      request('owner', 'PUT', north + '/courses/foundations/visibility', {
        everyone: false, learner_ids: [User.sam], group_ids: [],
      }),
      delay(1000).then(() => { throw new Error('Visibility write waited on a foreign-key lock.'); }),
    ]), 200);
  });
});
