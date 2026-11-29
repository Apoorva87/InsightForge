import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { migrate } from '../db/database.js';
import { openTestDatabase, usePostgres } from './test-database.js';
import { Academy, fixtureBundle, seedFixtures, User } from '../fixtures/data.js';
import { assetLimits, sha256, validateBundle } from '../server/bundles.js';
import { createApi, createDevSessions } from '../server/http.js';
import { checkCourseListMatrix, checkDraftListMatrix, checkMatrix, withMatrix } from './access-matrix.js';
import { addCanary, verifyCatalog } from './catalog.js';

const northCourses = '/api/a/north/courses';
const northDrafts = '/api/a/north/drafts';
const westDrafts = '/api/a/west/drafts';
const course = northCourses + '/foundations';
const lessonId = 'comparing-observations';
const lesson = course + '/lessons/' + lessonId;
const unavailable = { status: 404, body: { error: 'Unavailable' } };
const publication = { lesson_id: lessonId, revision: 1 };

function patchBundle(files, name, transform) {
  const manifest = JSON.parse(files['manifest.json']);
  const content = transform(JSON.parse(files[name]));
  const updated = JSON.stringify(content);
  manifest.assets.find(({ filename }) => filename === name).sha256 = sha256(updated);
  return { ...files, [name]: updated, 'manifest.json': JSON.stringify(manifest) };
}

function patchManifest(files, transform) {
  const manifest = JSON.parse(files['manifest.json']);
  transform(manifest);
  return { ...files, 'manifest.json': JSON.stringify(manifest) };
}

async function fixtureServer(t, { matrix = false, devAuth, database } = {}) {
  const db = database ?? await openTestDatabase();
  if (!database) t.after(() => db.close());
  await seedFixtures(db);
  const sessions = createDevSessions(devAuth);
  const api = createApi(db, sessions);
  const listener = createServer(matrix ? withMatrix(api, db, sessions) : api);
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const port = listener.address().port;
  const url = 'http://127.0.0.1:' + port;
  const cookies = new Map();
  async function send(user, method, path, body, headers = {}) {
    const response = await fetch(url + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(cookies.has(user) ? { Cookie: cookies.get(user) } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie') };
  }
  async function request(user, method, path, body, headers) {
    const response = await send(user, method, path, body, headers);
    return { status: response.status, body: response.body };
  }
  async function signIn(user, identity = user) {
    const res = await send(user, 'POST', '/api/dev/sign-in', { identity });
    assert.equal(res.status, 200);
    assert.match(res.cookie, /HttpOnly; SameSite=Strict/);
    cookies.set(user, res.cookie.split(';')[0]);
  }
  return { db, port, request, signIn };
}

test('migration applies from empty and rerun is a no-op; catalog fails and recovers', async (t) => {
  const db = await openTestDatabase();
  t.after(() => db.close());
  assert.equal(await migrate(db, { postgres: usePostgres }), false);
  const baseline = await verifyCatalog(db);
  assert.equal(baseline.length, 32);
  await addCanary(db);
  await assert.rejects(verifyCatalog(db), /catalog_canary missing authenticated policy/);
  t.diagnostic('Detected intentionally unprotected catalog_canary');
  await db.exec('DROP TABLE public.catalog_canary');
  assert.deepEqual(await verifyCatalog(db), baseline);
  t.diagnostic('Catalog recovered after removing canary, 32 scoped tables');
});

test('development sign-in requires opt-in, loopback host and same-origin requests', async (t) => {
  const off = await fixtureServer(t);
  assert.deepEqual(await off.request(undefined, 'POST', '/api/dev/sign-in', { identity: 'owner' }), unavailable);
  const on = await fixtureServer(t, { devAuth: true });
  assert.deepEqual(await on.request(undefined, 'POST', '/api/dev/sign-in', { identity: 'owner' },
    { Origin: 'http://other.example' }), unavailable);

  const deniedHost = await new Promise((resolve, reject) => {
    const body = JSON.stringify({ identity: 'owner' });
    const req = httpRequest({ hostname: '127.0.0.1', port: on.port, method: 'POST', path: '/api/dev/sign-in',
      headers: { Host: 'example.test', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(deniedHost, 404);
  assert.equal((await on.request(undefined, 'POST', '/api/dev/sign-in', { identity: 'constructor' })).status, 422);
  await on.signIn('owner');
  assert.equal((await on.request('owner', 'GET', '/api/academies')).body.length, 2);
});

test('Phase A publication, API isolation, progress and revocation', async (t) => {
  const { db, request, signIn } = await fixtureServer(t, { devAuth: true, matrix: true });
  for (const user of Object.keys(User)) await signIn(user);
  const [north, west] = await Promise.all([fixtureBundle('north'), fixtureBundle('west')]);
  assert.deepEqual(await request('sam', 'GET', lesson), unavailable);

  const unpublishedCourse = { slug: 'foundations', title: 'Foundations', current_revision: null };
  assert.deepEqual(await request('owner', 'GET', northDrafts), {
    status: 200, body: { drafts: [], courses: [unpublishedCourse] },
  });
  const draft = await request('owner', 'POST', northDrafts, north);
  assert.equal(draft.status, 201);
  assert.equal(draft.body.published_at, null);
  const firstDraft = { ...draft.body, title: 'Comparing observations' };
  assert.deepEqual(await request('owner', 'GET', northDrafts), {
    status: 200, body: { drafts: [firstDraft], courses: [unpublishedCourse] },
  });
  const emptyList = { status: 200, body: [] };
  assert.deepEqual(await request('owner', 'GET', northCourses), emptyList);
  assert.deepEqual(await request('sam', 'GET', northCourses), emptyList);
  assert.equal((await request('owner', 'GET', '/api/a/north/drafts/' + lessonId + '/1')).body.cues.length, 40);
  assert.deepEqual(await request('sam', 'GET', '/api/a/north/drafts/' + lessonId + '/1'), unavailable);
  assert.deepEqual(await request('sam', 'GET', lesson), unavailable);
  const reordered = patchManifest(north, () => {});
  reordered['manifest.json'] = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(reordered['manifest.json'])).reverse()));
  assert.deepEqual(await request('owner', 'POST', '/api/a/north/drafts', reordered), { status: 200, body: draft.body });
  assert.deepEqual(await request('pat', 'POST', course + '/publish', publication), unavailable);
  assert.deepEqual(await request('sam', 'POST', course + '/publish', publication), unavailable);

  const published = { status: 200, body: { course_revision: 1, lesson_revision: 1 } };
  assert.deepEqual(await request('owner', 'POST', course + '/publish', publication), published);
  assert.deepEqual(await request('owner', 'POST', course + '/publish', publication), published);
  const westDraft = await request('pat', 'POST', westDrafts, west);
  assert.equal(westDraft.status, 201);
  assert.deepEqual(await request('pat', 'POST', '/api/a/west/courses/foundations/publish', publication), published);
  assert.equal((await db.query('SELECT actor_id FROM public.publication_events WHERE academy_id = $1', [Academy.north.id])).rows[0].actor_id, User.owner);

  assert.deepEqual(await request('sam', 'GET', '/api/academies'), {
    status: 200, body: [{ slug: 'north', name: 'North Academy', roles: ['learner'] }],
  });
  assert.deepEqual(await request('sam', 'GET', course), {
    status: 200, body: { id: Academy.north.course, slug: 'foundations', title: 'Foundations', kind: 'course', level: 'foundation', revision: 1,
      lessons: [{ lesson_id: lessonId, lesson_revision: 1, position: 1, title: 'Comparing observations',
        youtube_id: 'M1Fixture01', duration_s: 320, resume_s: null, watched_s: 0 }],
    },
  });
  const live = await request('sam', 'GET', lesson);
  assert.equal(live.status, 200);
  assert.equal(live.body.cues.length, 40);
  assert.equal(live.body.chapters.length, 4);
  assert.equal(live.body.progress, null);
  assert.deepEqual(Object.keys(live.body).sort(), [
    'chapters', 'cues', 'duration_s', 'language', 'lesson_id', 'media_epoch', 'notice', 'progress', 'revision', 'summary', 'title', 'youtube_id',
  ]);
  assert.deepEqual(Object.keys(live.body.cues[0]).sort(), ['end_s', 'id', 'start_s', 'text']);
  assert.deepEqual(Object.keys(live.body.chapters[0]).sort(), ['first_cue_id', 'heading', 'id']);
  assert.match(live.body.cues[0].text, /river gauge/);
  assert.ok(live.body.cues[1].start_s > live.body.cues[0].end_s);

  const invalidCases = [
    [patchManifest(north, (m) => { m.schema_version = 2; }), 'manifest.json.schema_version'],
    [patchManifest(north, (m) => { m.extra = true; }), 'manifest.json.extra'],
    [patchManifest(north, (m) => { m.assets[0].filename = '../transcript.json'; }), 'manifest.json.assets.0.filename'],
    [patchManifest(north, (m) => { m.assets[0].filename = 'https://example.test/data'; }), 'manifest.json.assets.0.filename'],
    [patchManifest(north, (m) => { m.assets[0].sha256 = 'a'.repeat(64); }), 'manifest.json.assets.0.sha256'],
    [{ ...north, 'summary.md': 'a'.repeat(assetLimits['summary.md'] + 1) }, 'summary.md'],
    [patchBundle(north, 'transcript.json', (c) => { c[1].id = c[0].id; return c; }), 'transcript.json.1.id'],
    [patchBundle(north, 'transcript.json', (c) => { c[1].start_s = 4; return c; }), 'transcript.json.1.start_s'],
    [patchBundle(north, 'transcript.json', (c) => { [c[0], c[1]] = [c[1], c[0]]; return c; }), 'transcript.json.1.start_s'],
    [patchBundle(north, 'transcript.json', (c) => { c[0].start_s = -1; return c; }), 'transcript.json.0.start_s'],
    [patchBundle(north, 'transcript.json', (c) => { c[39].end_s = 321; return c; }), 'transcript.json.39.end_s'],
    [patchBundle(north, 'chapters.json', (c) => { c[0].first_cue_id = 'nowhere'; return c; }), 'chapters.json.0.first_cue_id'],
    [patchBundle(north, 'chapters.json', (c) => { c[1].id = c[0].id; return c; }), 'chapters.json.1.id'],
  ];
  for (const [bad, field] of invalidCases) {
    const response = await request('owner', 'POST', '/api/a/north/drafts', bad);
    assert.equal(response.status, 422, field);
    assert.equal(typeof response.body.fields[field], 'string', field);
  }
  assert.deepEqual(await request('sam', 'GET', lesson), live);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM public.lesson_revisions')).rows[0].count, 2);

  const westCourse = '/api/a/west/courses/';
  const hiddenRoutes = [
    westCourse + 'foundations', westCourse + 'missing', westCourse + 'id/' + Academy.west.course,
    westCourse + 'id/ffffffff-ffff-ffff-ffff-ffffffffffff', westCourse + 'foundations/lessons/' + lessonId,
  ];
  for (const route of hiddenRoutes) assert.deepEqual(await request('sam', 'GET', route), unavailable);
  const danaWest = await request('dana', 'GET', westCourse + 'foundations/lessons/' + lessonId);
  assert.equal(danaWest.status, 200);
  assert.match(danaWest.body.cues[0].text, /rain tank/);
  assert.equal(danaWest.body.youtube_id, live.body.youtube_id);
  assert.equal((await request('dana', 'GET', lesson)).status, 200);
  assert.deepEqual(await request('dana', 'GET', '/api/a/west/drafts/' + lessonId + '/1'), unavailable);
  assert.deepEqual(await request('dana', 'POST', westCourse + 'foundations/publish', publication), unavailable);

  const now = Date.now();
  const time = (second) => new Date(now - 10_000 + second * 1000).toISOString();
  const seek = (resume_s, second) => ({ kind: 'seek', lesson_revision: 1, resume_s, event_time: time(second) });
  const watch = (start_s, end_s, second) => ({
    ...seek(end_s, second), kind: 'watch', start_s, end_s,
  });
  const progressUrl = lesson + '/progress';
  await signIn('second-browser', 'sam');
  assert.equal((await request('sam', 'PUT', progressUrl, watch(0, 8, 1))).status, 200);
  const slow = await request('second-browser', 'PUT', progressUrl, watch(6, 12, 1 - 5 * 60));
  assert.deepEqual(slow, { status: 200, body: { revision: 1, resume_s: 12, event_time: time(1 - 5 * 60), watched_intervals: [[0, 12]] } });
  const normal = await request('sam', 'PUT', progressUrl, watch(12, 16, 2));
  assert.deepEqual(normal, { status: 200, body: { revision: 1, resume_s: 16, event_time: time(2), watched_intervals: [[0, 16]] } });
  const last = await request('second-browser', 'PUT', progressUrl, seek(80, 2 - 5 * 60));
  assert.deepEqual(last, { status: 200, body: { revision: 1, resume_s: 80, event_time: time(2 - 5 * 60), watched_intervals: [[0, 16]] } });
  const future = await request('sam', 'PUT', progressUrl, watch(200, 205, 6 * 60));
  assert.equal(future.status, 422);
  const { revision: writtenRevision, ...lastProgress } = last.body;
  assert.equal(writtenRevision, 1);
  assert.deepEqual((await request('sam', 'GET', lesson)).body.progress, lastProgress);
  t.diagnostic('Two sessions alternated writes with five minutes of skew; a future write changed neither resume nor coverage');
  assert.equal((await request('sam', 'PUT', progressUrl, { ...seek(100, 40), start_s: 80, end_s: 100 })).status, 400);
  assert.equal((await request('sam', 'PUT', progressUrl, { ...seek(100, 40), lesson_revision: 2 })).status, 409);
  assert.equal((await request('sam', 'PUT', progressUrl, seek(321, 40))).status, 422);
  const secondBrowserCourse = await request('second-browser', 'GET', course);
  assert.equal(secondBrowserCourse.body.lessons[0].resume_s, 80);
  assert.equal(secondBrowserCourse.body.lessons[0].watched_s, 16);
  assert.equal((await request('sam', 'PUT', progressUrl, watch(25, 25.04, 41))).status, 200);
  assert.equal((await request('sam', 'PUT', progressUrl, watch(35, 35.04, 42))).status, 200);
  assert.equal((await request('sam', 'GET', course)).body.lessons[0].watched_s, 16.1);
  assert.equal((await request('owner', 'GET', course)).body.lessons[0].watched_s, 0);
  assert.equal((await request('owner', 'GET', lesson)).body.progress, null);
  assert.deepEqual(await request('owner', 'PUT', progressUrl, seek(12, 1)), unavailable);
  assert.equal((await request('dana', 'PUT', westCourse + 'foundations/lessons/' + lessonId + '/progress', seek(15, 1))).status, 200);

  const listChecks = await checkCourseListMatrix(request);
  assert.equal(listChecks, 8);
  assert.deepEqual(await request('sam', 'GET', '/api/a/missing/courses'), unavailable);
  assert.deepEqual(await request(undefined, 'GET', northCourses), unavailable);
  t.diagnostic(`${listChecks} course-list checks across the same identities and academies`);
  const { rows: publicationEvents } = await db.query('SELECT academy_id, published_at FROM public.publication_events');
  const publicationTime = (academyId) =>
    publicationEvents.find(({ academy_id }) => academy_id === academyId).published_at.toISOString();
  const publishedNorthDraft = { ...firstDraft, published_at: publicationTime(Academy.north.id) };
  const draftListChecks = await checkDraftListMatrix(request, {
    north: publishedNorthDraft,
    west: { ...westDraft.body, title: 'Comparing observations', published_at: publicationTime(Academy.west.id) },
  });
  assert.equal(draftListChecks, 8);
  assert.deepEqual(await request('owner', 'GET', '/api/a/missing/drafts'), unavailable);
  assert.deepEqual(await request(undefined, 'GET', northDrafts), unavailable);
  t.diagnostic(`${draftListChecks} draft-list checks across the same identities and academies`);
  const matrixChecks = await checkMatrix(request, await verifyCatalog(db));
  assert.equal(matrixChecks, 1024);
  t.diagnostic(`${matrixChecks} HTTP CRUD checks across 4 identities, 2 academies and all 30 relations`);

  // A published correction reaches Sam and preserves progress on the same video.
  const newer = patchManifest(north, (m) => { m.revision = 2; m.title += ' revised'; });
  assert.equal((await request('owner', 'POST', '/api/a/north/drafts', newer)).status, 201);
  assert.deepEqual(await request('owner', 'POST', course + '/publish', { ...publication, revision: 2 }),
    { status: 200, body: { course_revision: 1, lesson_revision: 2 } });
  assert.equal((await request('sam', 'GET', lesson)).body.revision, 2);
  assert.equal((await request('owner', 'GET', lesson)).body.revision, 2);

  assert.equal((await request('sam', 'GET', northCourses)).body[0].revision, 1);
  assert.equal((await request('sam', 'GET', course)).body.lessons[0].watched_s, 16.1);

  const newLesson = patchManifest(north, (manifest) => {
    manifest.lesson_id = 'editor-demo';
    manifest.title = 'Editor demo';
  });
  const importedNewLesson = await request('owner', 'POST', northDrafts, newLesson);
  assert.equal(importedNewLesson.status, 201);
  const latestDrafts = await request('owner', 'GET', northDrafts);
  assert.equal(latestDrafts.status, 200);
  assert.deepEqual(latestDrafts.body.drafts.map(({ lesson_id, revision }) => [lesson_id, revision]), [
    ['editor-demo', 1], [lessonId, 2], [lessonId, 1],
  ]);
  assert.deepEqual(latestDrafts.body.drafts[0], { ...importedNewLesson.body, title: 'Editor demo' });
  assert.deepEqual(latestDrafts.body.drafts[2], publishedNorthDraft);
  assert.deepEqual(latestDrafts.body.courses, [{ ...unpublishedCourse, current_revision: 1 }]);

  const alphabetId = '20000000-0000-4000-8000-000000000099';
  await db.query(
    "INSERT INTO public.courses (academy_id, id, slug, title, level) VALUES ($1, $2, 'basics', 'Applied basics', 'foundation')",
    [Academy.north.id, alphabetId],
  );
  assert.equal((await request('owner', 'POST', northCourses + '/basics/publish', { ...publication, revision: 2 })).status, 200);
  const ownerList = await request('owner', 'GET', northCourses);
  assert.deepEqual(ownerList.body.map(({ slug }) => slug), ['basics', 'foundations']);
  for (const entry of ownerList.body) {
    const { body: { lessons, ...detail } } = await request('owner', 'GET', northCourses + '/' + entry.slug);
    assert.deepEqual(entry, { ...detail, lesson_count: lessons.length, cover_youtube_id: lessons[0]?.youtube_id ?? null });
  }
  assert.deepEqual((await request('sam', 'GET', northCourses)).body.map(({ slug }) => slug), ['foundations']);

  await db.query("UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2",
    [Academy.north.id, User.sam]);
  assert.deepEqual(await request('sam', 'GET', lesson), unavailable);
  assert.deepEqual(await request('second-browser', 'GET', course), unavailable);
  assert.deepEqual(await request('sam', 'GET', northCourses), unavailable);
  assert.deepEqual(await request('sam', 'PUT', progressUrl, seek(40, 50)), unavailable);
  assert.deepEqual((await request('sam', 'GET', '/api/academies')).body, []);

  await db.query("UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2",
    [Academy.west.id, User.pat]);
  assert.deepEqual(await request('pat', 'GET', westDrafts), unavailable);
});

test('an upgraded database preserves coverage and recovers a previously future-dated resume', async (t) => {
  const db = await openTestDatabase({ through: '001-foundation.sql' });
  t.after(() => db.close());
  const { id: academy, course: courseId } = Academy.north;
  await db.query("INSERT INTO public.academies VALUES ($1, 'north', 'North Academy')", [academy]);
  await db.query(`INSERT INTO public.memberships VALUES
    ($1, $2, '{admin,publisher}', 'active'), ($1, $3, '{learner}', 'active')`, [academy, User.owner, User.sam]);
  await db.query("INSERT INTO public.courses (academy_id, id, slug, title) VALUES ($1, $2, 'foundations', 'Foundations')",
    [academy, courseId]);
  await db.query('INSERT INTO public.course_revisions VALUES ($1, $2, 1, transaction_timestamp())', [academy, courseId]);
  await db.query('UPDATE public.courses SET current_revision = 1 WHERE academy_id = $1 AND id = $2', [academy, courseId]);
  await db.query('INSERT INTO public.lessons VALUES ($1, $2)', [academy, lessonId]);
  await db.query(`INSERT INTO public.lesson_revisions
    (academy_id, lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, published_at)
    VALUES ($1, $2, 1, repeat('a', 64), 'Comparing observations', 'en', 'M1Fixture01', 320, '', transaction_timestamp())`,
    [academy, lessonId]);
  await db.query('INSERT INTO public.course_lessons VALUES ($1, $2, 1, $3, 1, 1)', [academy, courseId, lessonId]);
  await db.query('INSERT INTO public.enrollments VALUES ($1, $2, $3, 1)', [academy, User.sam, courseId]);
  await db.query(`
    INSERT INTO public.progress VALUES ($1, $2, $3, 1, 200, '{[0,10)}', transaction_timestamp() + interval '1 year')
  `, [Academy.north.id, User.sam, lessonId]);
  assert.equal(await migrate(db, { postgres: usePostgres }), true);
  assert.equal(await migrate(db, { postgres: usePostgres }), false);

  const { request, signIn } = await fixtureServer(t, { devAuth: true, database: db });
  await signIn('owner');
  const legacyList = await request('owner', 'GET', northDrafts);
  assert.equal(legacyList.status, 200);
  assert.equal(legacyList.body.drafts[0].lesson_id, lessonId);
  assert.ok(legacyList.body.drafts[0].published_at);
  assert.equal((await db.query('SELECT imported_at FROM public.lesson_revisions')).rows[0].imported_at, null);
  await signIn('sam');
  const before = (await request('sam', 'GET', lesson)).body.progress;
  assert.equal(before.resume_s, 200);
  assert.deepEqual(before.watched_intervals, [[0, 10]]);
  const event_time = new Date().toISOString();
  assert.deepEqual(await request('sam', 'PUT', lesson + '/progress', {
    kind: 'seek', lesson_revision: 1, resume_s: 50, event_time,
  }), { status: 200, body: { revision: 1, resume_s: 50, event_time, watched_intervals: [[0, 10]] } });
});

test('10,000 cues through the membership-checked HTTP endpoint', async (t) => {
  const { request, signIn } = await fixtureServer(t, { devAuth: true });
  await signIn('owner');
  await signIn('sam');
  const fixture = await fixtureBundle('north');
  const larger = patchManifest(patchBundle(fixture, 'transcript.json', (cues) => [
    ...cues,
    ...Array.from({ length: 9960 }, (_, index) => ({
      id: 'perf-' + index, start_s: 320 + index, end_s: 321 + index, text: 'Synthetic performance cue.',
    })),
  ]), (m) => { m.duration_s = 10280; });
  assert.equal((await request('owner', 'POST', '/api/a/north/drafts', larger)).status, 201);
  assert.equal((await request('owner', 'POST', course + '/publish', publication)).status, 200);
  const times = [];
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    const res = await request('sam', 'GET', lesson);
    times.push(performance.now() - start);
    assert.equal(res.status, 200);
    assert.equal(res.body.cues.length, 10000);
    assert.equal(res.body.cues[9999].id, 'perf-9959');
  }
  t.diagnostic('10,000 cues, local HTTP elapsed incl. JSON decode: ' + times.map((ms) => ms.toFixed(1) + ' ms').join(', '));
  if (usePostgres) assert.ok(Math.max(...times) <= 500, 'Every PostgreSQL cue response must take at most 500 ms');
});
