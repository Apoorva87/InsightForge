import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { scopedRequest } from '../db/database.js';
import { Academy, seedFixtures, User } from '../fixtures/data.js';
import { sha256 } from '../server/bundles.js';
import { createApi, createDevSessions } from '../server/http.js';
import { packageByteLimit, validatePackage } from '../server/insightforge-package.js';
import { loadViewerShell } from '../server/insightforge-viewer.js';
import { withMatrix } from './access-matrix.js';
import { publishReportingQuiz, reportingLesson, seedReportingCourse, submitReportingAttempts } from './reporting-fixture.js';
import { openTestDatabase } from './test-database.js';

const api = '/api/a/north';
const packages = api + '/packages';
const asset = (hash) => api + '/assets/' + hash;
const missing = JSON.stringify({ error: 'Unavailable' });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1kAAAAASUVORK5CYII=', 'base64');
const hash = sha256(png);
const still = { sha256: hash, content_type: 'image/png', bytes: png.length, role: 'still' };
const summary = 'Study **notes** for <b>one section</b>.\u2028\u2029 $& __CSP_NONCE__';

function fixture() {
  const transcript = [{ start: 0, end: 7, text: 'First cue.' }, { start: 7, end: 10, text: 'Next cue.' }];
  const section = (id, start, end) => ({ id, heading: id, summary, start, end, clip_path: null, transcript });
  return {
    schema: 'insightforge.lesson/1', player: 'youtube', youtube_id: 'LPZh9BOjkQs',
    duration_seconds: 10, title: 'Prepared lesson', channel: 'Fixture channel', executive_summary: summary,
    video_path: null, transcript, assets: [still], sections: [{
      ...section('Lesson', 0, 10),
      subsections: [
        { ...section('Start', 0, 7), frames: [{ asset: hash, content_type: 'image/png', timestamp: 1 }] },
        section('End', 6, 10),
      ],
    }],
  };
}

async function start(t) {
  const db = await openTestDatabase();
  await seedFixtures(db);
  const sessions = createDevSessions(true);
  const handler = createApi(db, sessions, {
    viewer: await loadViewerShell(),
    oauth: { handle: async () => false },
    web(req, res) {
      if (!req.url.startsWith('/a/')) return false;
      res.writeHead(200).end('SPA');
      return true;
    },
  });
  const server = createServer(withMatrix(handler, db, sessions));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  });
  const cookies = new Map();
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(user, method, path, payload, contentType) {
    const headers = cookies.has(user) ? { Cookie: cookies.get(user) } : {};
    if (payload !== undefined) headers['Content-Type'] = contentType ?? 'application/json';
    const response = await fetch(origin + path, { method, headers, redirect: 'manual',
      body: contentType ? payload : JSON.stringify(payload) });
    if (path === '/api/dev/sign-in') {
      assert.equal(response.status, 200);
      cookies.set(user, response.headers.get('set-cookie').split(';')[0]);
    }
    return response;
  }
  for (const identity of Object.keys(User)) {
    await (await request(identity, 'POST', '/api/dev/sign-in', { identity })).arrayBuffer();
  }
  return { request, db };
}

async function expect(promise, status) {
  const response = await promise;
  const body = await response.text();
  assert.equal(response.status, status, body.slice(0, 300));
  return body && JSON.parse(body);
}

async function grantSam(request, lesson) {
  const course = api + '/courses/insightforge';
  const group = await expect(request('owner', 'POST', api + '/groups', {
    name: 'Morning', learner_ids: [User.sam],
  }), 201);
  await expect(request('owner', 'POST', api + '/courses', {
    slug: 'insightforge', title: 'InsightForge', level: 'foundation',
  }), 201);
  await expect(request('owner', 'PUT', course + '/lessons', {
    lessons: [{ lesson_id: lesson, required: true }],
  }), 200);
  await expect(request('owner', 'PUT', course + '/visibility', {
    everyone: false, learner_ids: [], group_ids: [group.id],
  }), 200);
  await expect(request('owner', 'POST', course + '/publish'), 200);
  return { course, group };
}

test('package validation collects problems and preserves nested section overlaps as warnings', () => {
  const value = structuredClone(fixture());
  value.youtube_id = 'bad';
  value.sections[0].subsections[0].end = 12;
  value.sections[0].subsections[0].frames[0].asset = '1'.repeat(64);
  value.transcript[0].text = ' ';
  assert.throws(() => validatePackage(value, packageByteLimit), (error) => {
    assert.equal(error.status, 422);
    const paths = error.body.problems.map(({ path }) => path);
    for (const field of ['/youtube_id', '/sections/0/subsections/0/end', '/sections/0/subsections/0',
      '/sections/0/subsections/0/frames/0/asset', '/transcript/0/text', '/assets']) {
      assert.ok(paths.includes(field), field);
    }
    return true;
  });
  const valid = validatePackage(fixture(), 1000);
  assert.equal(valid.chapters.length, 2);
  assert.equal(valid.warnings[0].code, 'section_overlap');
  assert.equal(valid.manifest.language, 'en');
  assert.equal(validatePackage({ ...fixture(), language: 'fr-CA' }, 1000).manifest.language, 'fr-CA');
  const oversized = structuredClone(fixture());
  oversized.transcript = Array(20_001).fill(oversized.transcript[0]);
  oversized.sections[0].frames = Array(101).fill(oversized.sections[0].subsections[0].frames[0]);
  oversized.sections[0].subsections = Array(500).fill(oversized.sections[0].subsections[0]);
  assert.throws(() => validatePackage(oversized, 1000), (error) => {
    assert.equal(error.status, 422);
    assert.deepEqual(error.body.problems.slice(0, 3).map(({ path }) => path),
      ['/transcript', '/sections/0/frames', '/sections/0/subsections']);
    return true;
  });
});

test('lesson packages preserve declared study notes and validate supporting links', () => {
  const input = { ...fixture(), content_mode: 'study_guide', documentation_url: 'https://example.org/guide' };
  const { document } = validatePackage(input, 1000);
  assert.equal(document.content_mode, 'study_guide');
  assert.equal(document.documentation_url, input.documentation_url);
  for (const invalid of [{ content_mode: 'summary' }, { documentation_url: 'javascript:alert(1)' },
    { documentation_url: 'https://user@private.invalid/guide' }]) {
    assert.throws(() => validatePackage({ ...input, ...invalid }, 1000));
  }
});

test('InsightForge package staging, publication, revisions and protected assets agree with RLS', async (t) => {
  const { request, db } = await start(t);
  const upload = (user, payload) => request(user, 'POST', packages, payload);
  const revise = (revision) => api + '/lessons/study/revisions/' + revision + '/publish';
  const view = '/a/north/lessons/study/view';
  const value = { lesson_id: 'study', package: fixture() };

  for (const user of [undefined, 'sam', 'dana']) {
    assert.deepEqual(await expect(upload(user, value), 404), JSON.parse(missing));
  }
  const redirect = await request(undefined, 'GET', view + '?revision=1');
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('location'),
    '/api/auth/sign-in?return_to=' + encodeURIComponent(view + '?revision=1'));
  const staged = await expect(upload('owner', value), 201);
  assert.deepEqual(staged, {
    lesson_id: 'study', revision: 1, cue_count: 2, section_count: 2, still_count: 1, quiz: null,
    missing_assets: [hash],
    warnings: [{ code: 'section_overlap', path: '/sections/0/subsections/1', message: 'Sections overlap from 6 s to 7 s.' }],
  });
  assert.deepEqual(await expect(upload('owner', value), 200), staged);
  assert.deepEqual(await expect(request('owner', 'GET', packages), 200), []);
  await expect(request('owner', 'POST', revise(1)), 409);
  await expect(request('dana', 'POST', revise(1)), 404);
  await expect(request('owner', 'GET', asset(hash)), 404);
  await expect(request('sam', 'PUT', asset(hash), png, 'image/png'), 404);
  await expect(request('owner', 'PUT', asset(hash), png, 'image/jpeg'), 415);
  await expect(request('owner', 'PUT', asset(hash), png.subarray(1), 'image/png'), 422);
  const wrongHash = Buffer.from(png);
  wrongHash[30] ^= 1;
  await expect(request('owner', 'PUT', asset(hash), wrongHash, 'image/png'), 422);
  await expect(request('owner', 'PUT', asset(hash), png, 'image/png'), 204);
  await expect(request('owner', 'PUT', asset(hash), png, 'image/png'), 204);
  assert.deepEqual((await expect(upload('owner', value), 200)).missing_assets, []);
  const west = await expect(request('owner', 'POST', '/api/a/west/packages', value), 201);
  assert.deepEqual(west.missing_assets, [hash]);
  await expect(request('owner', 'GET', '/api/a/west/assets/' + hash), 404);

  const draft = await request('owner', 'GET', view + '?revision=1');
  assert.equal(draft.status, 200);
  const policy = draft.headers.get('content-security-policy');
  const nonce = policy.match(/'nonce-([^']+)'/)[1];
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /media-src 'self'/);
  assert.equal(draft.headers.get('cache-control'), 'no-store');
  const page = await draft.text();
  assert.ok(page.includes('nonce="' + nonce + '"'));
  assert.ok(page.includes('/if-viewer/static/'));
  const json = page.match(/<script\b[^>]*id="lesson-data"[^>]*>([\s\S]*?)<\/script>/)[1];
  assert.ok(!json.includes('<') && !json.includes('\u2028') && !json.includes('\u2029'));
  const document = JSON.parse(json);
  assert.equal(document.executive_summary, summary);
  assert.equal(document.asset_base, api + '/assets/');
  const license = await request('owner', 'GET', '/if-viewer/static/licenses/huggingface-course.txt');
  assert.equal(license.status, 200);
  assert.match(license.headers.get('content-type'), /^text\/plain/);
  assert.match(await license.text(), /Apache License/);
  for (const path of ['/if-viewer/static/purify.min.js', '/if-viewer/static/katex/katex.min.css']) {
    const response = await request(undefined, 'GET', path);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }

  await expect(request('owner', 'POST', revise(1)), 200);
  assert.deepEqual(await expect(request('sam', 'GET', packages), 200), []);
  const { course, group } = await grantSam(request, 'study');
  assert.deepEqual(await expect(request('sam', 'GET', packages), 200), [{
    lesson_id: 'study', revision: 1, title: 'Prepared lesson', youtube_id: 'LPZh9BOjkQs', duration_s: 10,
    channel: 'Fixture channel', quiz: null,
  }]);
  const live = await request('sam', 'GET', view);
  assert.equal(live.status, 200);
  assert.notEqual(live.headers.get('content-security-policy'), policy);
  await live.arrayBuffer();
  assert.deepEqual(await expect(request('sam', 'GET', view + '?revision=1'), 404), JSON.parse(missing));
  const stillResponse = await request('sam', 'GET', asset(hash));
  assert.equal(stillResponse.status, 200);
  assert.equal(stillResponse.headers.get('content-type'), 'image/png');
  assert.equal(stillResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(stillResponse.headers.get('cache-control'), 'private, max-age=3600');
  assert.equal(stillResponse.headers.get('vary'), 'Cookie');
  assert.deepEqual(Buffer.from(await stillResponse.arrayBuffer()), png);

  for (const [user, path] of [[undefined, asset(hash)], ['pat', asset(hash)], ['pat', view], ['sam', asset('a'.repeat(64))],
    ['sam', '/a/north/lessons/unknown/view'], ['sam', '/a/west/lessons/study/view']]) {
    assert.deepEqual(await expect(request(user, 'GET', path), 404), JSON.parse(missing));
  }
  for (const table of ['lesson_packages', 'lesson_package_assets', 'package_assets']) {
    for (const user of ['owner', 'sam', 'dana', 'pat']) {
      const path = '/__matrix/north/' + table;
      assert.deepEqual(await expect(request(user, 'GET', path), 200), { count: user === 'pat' ? 0 : 1 });
      for (const verb of ['POST', 'PATCH', 'DELETE']) await expect(request(user, verb, path), 403);
    }
  }

  const correction = { ...value, package: { ...value.package, executive_summary: 'Corrected notes.' } };
  const corrected = await expect(upload('owner', correction), 201);
  assert.equal(corrected.revision, 2);
  assert.deepEqual(corrected.missing_assets, []);
  const retiredHash = 'b'.repeat(64);
  const a = structuredClone(value);
  a.package.assets[0].bytes += 1;
  await expect(upload('owner', a), 409);
  assert.equal((await expect(request('owner', 'POST', revise(2)), 200)).reaches.learners, 1);
  const { rows } = await db.query(`
    SELECT media_epoch FROM public.lesson_revisions
    WHERE academy_id = $1 AND lesson_id = 'study' ORDER BY revision
  `, [Academy.north.id]);
  assert.deepEqual(rows.map(({ media_epoch }) => media_epoch), [1, 1]);
  assert.equal((await expect(request('sam', 'GET', packages), 200))[0].revision, 2);
  await expect(request('owner', 'PUT', asset(retiredHash), png, 'image/png'), 404);

  await expect(request('owner', 'PUT', api + '/groups/' + group.id + '/members', { learner_ids: [] }), 200);
  assert.deepEqual(await expect(request('sam', 'GET', packages), 200), []);
  await expect(request('sam', 'GET', view), 404);
  await expect(request('sam', 'GET', asset(hash)), 404);
  await expect(request('sam', 'GET', course), 404);
});

test('the authoring index reports whether the latest revision has an InsightForge package', async (t) => {
  const { request } = await start(t);
  const lesson_id = 'authoring-format';
  const captions = {
    lesson_id, title: 'Caption lesson', youtube_id: 'LPZh9BOjkQs', duration_s: 10,
    captions_vtt: 'WEBVTT\n\n00:00.000 --> 00:09.000\nFirst cue\n',
  };
  async function assertFormat(revision, liveRevision, isPackage) {
    const { lessons } = await expect(request('dana', 'GET', api + '/authoring'), 200);
    const lesson = lessons.find((row) => row.lesson_id === lesson_id);
    assert.deepEqual(
      { revision: lesson.revision, live_revision: lesson.live_revision, package: lesson.package },
      { revision, live_revision: liveRevision, package: isPackage },
    );
  }

  await expect(request('dana', 'POST', api + '/lessons', captions), 201);
  const revisions = api + '/lessons/' + lesson_id + '/revisions/';
  await expect(request('dana', 'POST', revisions + '1/publish'), 200);
  await assertFormat(1, 1, false);

  await expect(request('owner', 'POST', packages, { lesson_id, package: fixture() }), 201);
  await assertFormat(2, 1, true);
  await expect(request('dana', 'POST', revisions + '2/publish'), 404);

  await expect(request('dana', 'POST', api + '/lessons', { ...captions, title: 'Revised caption lesson' }), 201);
  await assertFormat(3, 1, false);
  await expect(request('dana', 'POST', revisions + '3/publish'), 200);
});

const realPackage = process.env.EDUMENTOR_TEST_IF_PACKAGE;
test('real InsightForge LLM export stages, uploads all stills, publishes and loads behind sign-in', {
  skip: !realPackage,
}, async (t) => {
  const { request } = await start(t);
  const value = JSON.parse(await readFile(join(realPackage, 'lesson.json'), 'utf8'));
  const files = await readdir(join(realPackage, 'assets'));
  const receipt = await expect(request('owner', 'POST', packages, value), 201);
  assert.deepEqual([receipt.cue_count, receipt.section_count, receipt.still_count], [110, 2, 6]);
  assert.equal(receipt.warnings[0].message, 'Sections overlap from 342.36 s to 367 s.');
  assert.equal(receipt.lesson_id, 'if-LPZh9BOjkQs');
  assert.equal(files.length, 6);
  for (const { sha256: digest, content_type: type } of value.assets) {
    const file = files.find((name) => name.startsWith(digest + '.'));
    assert.ok(file);
    await expect(request('owner', 'PUT', asset(digest), await readFile(join(realPackage, 'assets', file)), type), 204);
  }
  await expect(request('owner', 'POST', api + '/lessons/' + receipt.lesson_id + '/revisions/1/publish'), 200);
  await grantSam(request, receipt.lesson_id);
  const view = '/a/north/lessons/' + receipt.lesson_id + '/view';
  const response = await request('sam', 'GET', view);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /219\.08/);
  assert.match(html, /342\.36/);
  assert.match(html, /"chat":\{"enabled":false\}/);
  await expect(request('pat', 'GET', view), 404);
  for (const digest of receipt.missing_assets) {
    await expect(request('pat', 'GET', asset(digest)), 404);
    const stillResponse = await request('sam', 'GET', asset(digest));
    assert.equal(stillResponse.status, 200);
    assert.equal(sha256(Buffer.from(await stillResponse.arrayBuffer())), digest);
  }
});

test('graded attempts bind to the live revision, keep answers private, and complete the lesson once', async (t) => {
  const { request, db } = await start(t);
  const lesson_id = 'assessment';
  const lessonApi = api + '/lessons/' + lesson_id;
  const quizApi = lessonApi + '/quiz';
  const view = '/a/north/lessons/' + lesson_id + '/view';
  const secretExplanation = 'This reference explanation belongs to the graded key.';
  const choices = [{ id: 'first-option', text: 'First choice' }, { id: 'second-option', text: 'Second choice' }];
  const question = { section_id: 'Start', choices, prompt: 'What was the point?', rewatch_seconds: 1 };
  const quiz = { schema: 'insightforge.quiz/1', pass_percent: 75,
    practice: [{ ...question, id: 'p1', at_seconds: 5, answer: 'second-option', explanation: 'Practice explanation.' }],
    graded: [{ ...question, id: 'g1', answer: 'first-option', explanation: secretExplanation }],
  };
  const upload = { lesson_id, package: fixture(), quiz };
  const invalid = structuredClone(upload);
  invalid.quiz.graded[0].rewatch_seconds = 50;
  const validation = await expect(request('owner', 'POST', packages, invalid), 422);
  assert.deepEqual(validation.problems.map(({ path }) => path), ['/quiz/graded/0/rewatch_seconds']);
  const draft = await expect(request('owner', 'POST', packages, upload), 201);
  assert.deepEqual(draft.quiz, { practice_count: 1, graded_count: 1 });
  assert.equal((await expect(request('owner', 'POST', packages, upload), 200)).revision, 1);
  const corrected = structuredClone(upload);
  corrected.quiz.graded[0].answer = 'second-option';
  assert.equal((await expect(request('owner', 'POST', packages, corrected), 201)).revision, 2);

  const readPage = async (user, path) => {
    const response = await request(user, 'GET', path);
    assert.equal(response.status, 200);
    return JSON.parse((await response.text()).match(/<script[^>]+id="lesson-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
  };
  const preview = await readPage('dana', view + '?revision=1');
  assert.equal(preview.quiz.key.g1.explanation, secretExplanation);
  assert.equal(preview.quiz_base, null);
  assert.equal(preview.nav.library_url, '/a/north');
  assert.ok(preview.nav.roles.length > 0, 'the viewer learns the roles its toolbar depends on');
  await expect(request('owner', 'PUT', asset(hash), png, 'image/png'), 204);
  await expect(request('owner', 'POST', lessonApi + '/revisions/1/publish'), 200);
  const { course, group } = await grantSam(request, lesson_id);
  const unavailable = await expect(request('sam', 'GET', '/a/north/lessons/missing/view?revision=1'), 404);
  for (const revision of [1, 2]) {
    assert.deepEqual(await expect(request('sam', 'GET', view + '?revision=' + revision), 404), unavailable);
  }
  assert.deepEqual(await expect(request('pat', 'GET', quizApi), 404), unavailable);
  assert.deepEqual(await expect(request('pat', 'POST', quizApi + '/attempts', {}), 404), unavailable);
  const live = await readPage('sam', view);
  assert.equal(live.quiz_base, quizApi);
  assert.equal(live.quiz.practice[0].explanation, 'Practice explanation.');
  assert.deepEqual(live.quiz.graded, preview.quiz.graded);
  assert.equal(Object.hasOwn(live.quiz, 'key'), false);
  assert.equal(JSON.stringify(live).includes(secretExplanation), false);
  const quizRead = await expect(request('sam', 'GET', quizApi), 200);
  assert.deepEqual(quizRead, { revision: 1, pass_percent: 75, graded: preview.quiz.graded, best: null, attempts: 0 });
  const readPackages = () => expect(request('sam', 'GET', packages), 200);
  assert.deepEqual((await readPackages())[0].quiz, { graded_count: 1, pass_percent: 75, best: null, attempts: 0 });

  const practice = (choice_id) => expect(request('sam', 'POST', quizApi + '/practice', { revision: 1, question_id: 'p1', choice_id }), 204);
  await practice('first-option');
  await practice('second-option');
  const scoped = (actor, sql) => scopedRequest(db, actor, (tx) => tx.query(sql));
  await assert.rejects(scoped(User.owner, 'SELECT key FROM public.lesson_quiz_keys'), { code: '42501' });
  await assert.rejects(scoped(User.sam, 'SELECT key FROM public.lesson_quiz_keys'), { code: '42501' });
  const { rows: responses } = await scoped(User.sam, 'SELECT choice_id, correct FROM public.practice_responses');
  assert.deepEqual(responses, [{ choice_id: 'first-option', correct: false }]);
  assert.deepEqual((await scoped(User.pat, 'SELECT * FROM public.practice_responses')).rows, []);
  const { rows: documents } = await scoped(User.sam, 'SELECT document FROM public.lesson_packages');
  assert.equal(documents[0].document.quiz, null);
  assert.equal(JSON.stringify(documents).includes(secretExplanation), false);

  const attempt = (answers, revision = 1) => request('sam', 'POST', quizApi + '/attempts', { revision, answers });
  await expect(attempt({}), 422);
  await expect(attempt({ g1: 'first-option' }, 2), 404);
  const fail = await expect(attempt({ g1: 'second-option' }), 200);
  assert.equal(fail.attempt_number, 1);
  assert.equal(fail.passed, false);
  assert.deepEqual(fail.results, [{ id: 'g1', correct: false, rewatch_seconds: 1 }]);
  assert.deepEqual(fail.awarded, []);
  const cooldown = await expect(attempt({ g1: 'first-option' }), 429);
  assert.ok(cooldown.retry_after > 0 && cooldown.retry_after <= 60);
  const report = async () => (await expect(request('owner', 'GET', api + '/reports/learners/' + User.sam), 200))
    .courses.find(({ slug }) => slug === 'insightforge').lessons[0];
  await expect(request('sam', 'PUT', course + '/lessons/' + lesson_id + '/progress', {
    kind: 'watch', media_epoch: 1, start_s: 0, end_s: 10, resume_s: 10, event_time: new Date().toISOString(),
  }), 200);
  assert.equal((await report()).status, 'started');

  const expireCooldown = () => db.query(
    "UPDATE public.quiz_attempts SET submitted_at = submitted_at - interval '60 seconds' WHERE user_id = $1", [User.sam]);
  await expireCooldown();
  const submissions = await Promise.all([attempt({ g1: 'first-option' }), attempt({ g1: 'first-option' })]);
  const results = await Promise.all(submissions.map(async (res) => ({ status: res.status, body: await res.json() })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 429]);
  const pass = results.find(({ status }) => status === 200).body;
  assert.equal(pass.attempt_number, 2);
  assert.equal(pass.passed, true);
  assert.equal(pass.results[0].explanation, secretExplanation);
  assert.deepEqual(pass.best, { score: 1, total: 1, passed: true });
  assert.ok(pass.awarded.some(({ badge }) => badge === 'first_lesson'));
  assert.ok(pass.awarded.some(({ badge }) => badge === 'perfect_score'));
  assert.deepEqual(await report(), { lesson_id, title: upload.package.title, status: 'completed',
    quiz: { best_score: 1, total: 1, passed: true, attempts: 2, passed_attempt: 2 } });
  const rollup = await expect(request('owner', 'GET', api + '/reports/groups/' + group.id), 200);
  assert.deepEqual(rollup.courses[0].lessons[0].quiz, { attempted: 1, passed: 1,
    questions: [{ id: 'g1', prompt: question.prompt, suppressed: true }] });
  await expireCooldown();
  assert.deepEqual((await expect(attempt({ g1: 'first-option' }), 200)).awarded, []);
  const { badges } = await expect(request('sam', 'GET', api + '/badges'), 200);
  assert.equal(badges.filter(({ badge }) => badge === 'first_lesson').length, 1);
  assert.deepEqual(await expect(request('pat', 'GET', api + '/badges'), 404), unavailable);

  await expect(request('owner', 'POST', lessonApi + '/revisions/2/publish'), 200);
  const postQuiz = (user, action, body) => request(user, 'POST', quizApi + '/' + action, { revision: 1, ...body });
  const writes = [
    ['attempts', { answers: { g1: 'first-option' } }],
    ['practice', { question_id: 'p1', choice_id: 'first-option' }],
  ];
  for (const [action, body] of writes) {
    const stale = await expect(postQuiz('sam', action, body), 409);
    assert.deepEqual(stale, { error: 'This quiz has been updated. Reload the lesson.', revision: 2 });
    assert.deepEqual(await expect(postQuiz('dana', action, body), 404), unavailable);
  }
  assert.equal((await expect(request('sam', 'GET', quizApi), 200)).attempts, 0);
  assert.equal((await report()).status, 'started');
  for (const [action] of writes) {
    for (const payload of [null, [], 'quiz', 42]) {
      assert.deepEqual(await expect(request('sam', 'POST', quizApi + '/' + action, payload), 422),
        { error: 'Expected a JSON object.' });
      assert.deepEqual(await expect(request('dana', 'POST', quizApi + '/' + action, payload), 404), unavailable);
    }
  }

  const withoutQuiz = await expect(request('owner', 'POST', packages, {
    lesson_id, package: { ...upload.package, title: 'Lesson without a quiz' },
  }), 201);
  assert.equal(withoutQuiz.revision, 3);
  await expect(request('owner', 'POST', lessonApi + '/revisions/3/publish'), 200);
  assert.equal((await readPage('sam', view)).quiz, null);
  for (const [action, body] of writes) {
    assert.deepEqual(await expect(postQuiz('sam', action, body), 404), unavailable);
  }
});

test('a new lesson revision preserves grades only for the same graded assessment', async (t) => {
  const { request, db } = await start(t);
  const lesson_id = 'quiz-continuity';
  const lessonApi = api + '/lessons/' + lesson_id;
  const quizApi = lessonApi + '/quiz';
  const question = {
    section_id: 'Start', choices: [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }],
    answer: 'a', explanation: 'Feedback.', rewatch_seconds: 1,
  };
  const upload = { lesson_id, package: fixture(), quiz: {
    schema: 'insightforge.quiz/1', pass_percent: 75,
    graded: [
      { ...question, id: 'g1', prompt: 'Question one?' },
      { ...structuredClone(question), id: 'g2', prompt: 'Question two?' },
    ],
    practice: [{ ...question, id: 'p1', prompt: 'Practice question?', at_seconds: 1 }],
  } };
  async function publish(value, revision) {
    const receipt = await expect(request('owner', 'POST', packages, value), 201);
    assert.equal(receipt.revision, revision);
    if (revision === 1) await expect(request('owner', 'PUT', asset(hash), png, 'image/png'), 204);
    await expect(request('owner', 'POST', lessonApi + '/revisions/' + revision + '/publish'), 200);
  }
  await publish(upload, 1);
  const { group } = await grantSam(request, lesson_id);
  await expect(request('sam', 'POST', quizApi + '/attempts', { revision: 1, answers: { g1: 'a', g2: 'a' } }), 200);
  const readBadges = () => expect(request('sam', 'GET', api + '/badges'), 200);
  const earned = await readBadges();

  async function assertBest(revision, passed) {
    const best = passed ? { score: 2, total: 2, passed: true } : null;
    const attempts = Number(passed);
    const quizInfo = await expect(request('sam', 'GET', quizApi), 200);
    assert.deepEqual({ revision: quizInfo.revision, best: quizInfo.best, attempts: quizInfo.attempts },
      { revision, best, attempts });
    const [card] = await expect(request('sam', 'GET', packages), 200);
    assert.deepEqual(card.quiz, { graded_count: 2, pass_percent: quizInfo.pass_percent, best, attempts });
    const report = await expect(request('owner', 'GET', api + '/reports/learners/' + User.sam), 200);
    const item = report.courses.find(({ slug }) => slug === 'insightforge').lessons[0];
    assert.equal(item.status === 'completed', passed);
    assert.deepEqual(item.quiz, { best_score: best?.score ?? null, total: 2, passed, attempts,
      passed_attempt: passed ? 1 : null });
    const groupReport = await expect(request('owner', 'GET', api + '/reports/groups/' + group.id), 200);
    assert.equal(groupReport.courses[0].lessons[0].quiz.passed, attempts);
  }

  const revised = structuredClone(upload);
  revised.package.executive_summary = 'Corrected notes.';
  await publish(revised, 2);
  await assertBest(2, true);
  revised.quiz.graded.reverse();
  revised.quiz.graded[0].choices.reverse();
  revised.quiz.graded[0].explanation = 'Corrected feedback.';
  revised.quiz.graded[0].rewatch_seconds = 6;
  revised.quiz.graded[0].section_id = 'End';
  revised.quiz.practice[0].prompt = 'Revised practice question?';
  await publish(revised, 3);
  await assertBest(3, true);
  revised.quiz.pass_percent = 90;
  await publish(revised, 4);
  await assertBest(4, false);
  assert.deepEqual(await readBadges(), earned);

  const asSam = (sql) => scopedRequest(db, User.sam, (tx) => tx.query(sql));
  await assert.rejects(asSam('SELECT salt FROM edumentor_private.quiz_digest_salt'), { code: '42501' });
  await assert.rejects(asSam("SELECT edumentor_private.graded_quiz_digest('00000000-0000-0000-0000-000000000000', '', 75, '[]', '{}')"), { code: '42501' });
});

test('group question reports count first attempts in the current grading version and suppress small cells', async (t) => {
  const { db, request } = await start(t);
  const { group, revision } = await seedReportingCourse(db);
  const path = api + '/reports/groups/' + group.id;
  async function readGroup(user = 'dana') {
    const report = await expect(request(user, 'GET', path), 200);
    const quiz = report.courses.find(({ slug }) => slug === 'reporting').lessons[0].quiz;
    assert.doesNotMatch(JSON.stringify(report), /graded_digest|Private fixture explanation|"answer":/);
    return quiz;
  }
  const suppressed = [
    { id: 'g1', prompt: 'Which reading is unusual?', suppressed: true },
    { id: 'g2', prompt: 'Which reading is invalid?', suppressed: true },
    { id: 'g3', prompt: 'Which reading comes first?', suppressed: true },
  ];
  const expectedQuiz = (attempted, passed = 0, visible = false) => ({
    attempted, passed, questions: [
      ...suppressed.slice(0, 2),
      visible ? { ...suppressed[2], suppressed: false, answered: attempted, correct: attempted / 2 } : suppressed[2],
    ],
  });
  const retrySam = async (version, answers) => {
    await db.query(
      "UPDATE public.quiz_attempts SET submitted_at = clock_timestamp() - interval '1 minute' WHERE academy_id = $1 AND lesson_id = $2 AND user_id = $3",
      [Academy.north.id, reportingLesson, User.sam]);
    return expect(request('sam', 'POST', api + '/lessons/' + reportingLesson + '/quiz/attempts', {
      revision: version, answers,
    }), 200);
  };
  const namedQuiz = async () => {
    const report = await expect(request('dana', 'GET', api + '/reports/learners/' + User.sam), 200);
    return report.courses.find(({ slug }) => slug === 'reporting').lessons[0].quiz;
  };

  assert.deepEqual(await readGroup(), expectedQuiz(0));
  await submitReportingAttempts(db, revision, 0, 9);
  const wrong = { g1: 'a', g2: 'b', g3: 'b' };
  await retrySam(revision, wrong);
  assert.equal((await retrySam(revision, wrong)).attempt_number, 3);
  assert.deepEqual(await readGroup(), expectedQuiz(9));
  await submitReportingAttempts(db, revision, 9, 12);
  assert.deepEqual(await readGroup(), expectedQuiz(12)); // includes 1/11 and 0/12
  await submitReportingAttempts(db, revision, 12, 19);
  assert.deepEqual(await readGroup(), expectedQuiz(19)); // includes 9/10
  await submitReportingAttempts(db, revision, 19, 20);
  assert.deepEqual(await readGroup(), expectedQuiz(20, 0, true)); // includes 10/10
  await submitReportingAttempts(db, revision, 20, 36);
  assert.deepEqual(await readGroup('owner'), expectedQuiz(36, 0, true));
  assert.deepEqual(await namedQuiz(), { best_score: 1, total: 3, passed: false, attempts: 3, passed_attempt: null });

  const editorial = await publishReportingQuiz(db, { summary: 'Corrected notes.' });
  assert.equal(editorial, revision + 1);
  assert.deepEqual(await readGroup(), expectedQuiz(36, 0, true));
  assert.equal((await retrySam(editorial, { g1: 'a', g2: 'a', g3: 'a' })).passed, true);
  assert.deepEqual(await namedQuiz(), { best_score: 3, total: 3, passed: true, attempts: 4, passed_attempt: 4 });
  assert.deepEqual(await readGroup(), expectedQuiz(36, 1, true));

  const changed = await publishReportingQuiz(db, { summary: 'Corrected notes.', passPercent: 66 });
  assert.equal(changed, editorial + 1);
  assert.deepEqual(await readGroup(), expectedQuiz(0));
  await db.query(
    "UPDATE public.quiz_attempts SET submitted_at = clock_timestamp() - interval '1 minute' WHERE academy_id = $1 AND lesson_id = $2",
    [Academy.north.id, reportingLesson]);
  await submitReportingAttempts(db, changed, 1, 10);
  assert.deepEqual(await readGroup(), expectedQuiz(9));

  const other = await expect(request('owner', 'POST', api + '/groups', { name: 'Unassigned cohort' }), 201);
  const unavailable = { error: 'Unavailable' };
  assert.deepEqual(await expect(request('dana', 'GET', api + '/reports/groups/' + other.id), 404), unavailable);
  for (const user of ['sam', 'pat']) assert.deepEqual(await expect(request(user, 'GET', path), 404), unavailable);
  assert.deepEqual(await expect(request('owner', 'GET', path.replace('/north/', '/west/')), 404), unavailable);
  await db.query("UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2",
    [Academy.north.id, User.dana]);
  assert.deepEqual(await expect(request('dana', 'GET', path), 404), unavailable);
});
