import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { seedFixtures, User } from '../fixtures/data.js';
import { createApi, createDevSessions } from '../server/http.js';
import { videoId } from '../server/studio.js';
import { openTestDatabase } from './test-database.js';

const studio = '/api/a/north/studio';
const outline = { executive_summary: 'About tides.', sections: [{ heading: 'One', start_cue: 0, summary: 'S.', key_points: ['a', 'b'] }] };
const quizDraft = { pass_percent: 75, practice: [], graded: [] };
const source = { youtube_id: 'abcdefghijk', title: 'How Tides Work', duration_seconds: 60, cues: [{ start: 0, end: 5, text: 'Hi.' }] };

async function start(t) {
  const db = await openTestDatabase();
  t.after(() => db.close());
  await seedFixtures(db);
  const server = createServer(createApi(db, createDevSessions(true), { oauth: { handle: async () => false } }));
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const cookies = new Map();
  for (const identity of Object.keys(User)) {
    const response = await fetch(origin + '/api/dev/sign-in', {
      method: 'POST', body: JSON.stringify({ identity }), headers: { 'Content-Type': 'application/json' } });
    cookies.set(identity, response.headers.get('set-cookie').split(';')[0]);
    await response.arrayBuffer();
  }
  async function send(headers, method, path, payload) {
    const response = await fetch(origin + path, { method, headers: {
      ...headers, ...(payload !== undefined && { 'Content-Type': 'application/json' }) }, body: JSON.stringify(payload) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  return {
    call: (user, method, path, payload) => send(user ? { Cookie: cookies.get(user) } : {}, method, path, payload),
    work: (token, method, path, payload) => send(token ? { Authorization: 'Bearer ' + token } : {}, method, path, payload),
  };
}

async function expect(pending, status) {
  const result = await pending;
  assert.equal(result.status, status, JSON.stringify(result.body).slice(0, 400));
  return result.body;
}

test('a YouTube link is read in every common form, and nothing else is accepted', () => {
  for (const link of ['abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk&t=30s', 'https://youtu.be/abcdefghijk?si=x',
    'https://www.youtube.com/shorts/abcdefghijk', 'https://m.youtube.com/watch?feature=share&v=abcdefghijk',
    'https://www.youtube.com/embed/abcdefghijk']) {
    assert.equal(videoId(link), 'abcdefghijk', link);
  }
  for (const link of ['', 'not a link', 'https://example.com/watch?v=abcdefghijk', 'javascript:alert(1)',
    'https://www.youtube.com/watch?v=short', 'https://notyoutube.com/watch?v=abcdefghijk', 42, null]) {
    assert.equal(videoId(link), null, String(link));
  }
});

test('an admin queues a link, a keyed worker drafts it, the admin edits and builds it', async (t) => {
  const { call, work } = await start(t);

  // Only an admin of this academy reaches Studio. Sam learns here; Pat publishes in West only.
  for (const user of ['sam', 'dana', 'pat', null]) await expect(call(user, 'GET', studio), 404);
  await expect(call('owner', 'POST', studio + '/lessons', { url: 'https://example.com/video' }), 422);

  const key = await expect(call('owner', 'POST', studio + '/keys', { name: 'My laptop' }), 201);
  assert.match(key.token, /^ifw_[A-Za-z0-9_-]{43}$/);
  const listed = await expect(call('owner', 'GET', studio), 200);
  assert.deepEqual(listed.keys.map((k) => Object.keys(k).sort()), [['created_at', 'id', 'last_seen_at', 'name']]);
  assert.equal(listed.worker.online, false);

  // No key, a malformed key and an unknown key all look the same.
  for (const token of [null, 'nope', 'ifw_' + 'A'.repeat(43)]) await expect(work(token, 'POST', '/api/studio-worker/claim'), 404);
  await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 204);
  assert.equal((await expect(call('owner', 'GET', studio), 200)).worker.online, true);

  const queued = await expect(call('owner', 'POST', studio + '/lessons', { url: 'https://youtu.be/abcdefghijk' }), 201);
  assert.deepEqual([queued.status, queued.job_kind, queued.youtube_id], ['queued', 'draft', 'abcdefghijk']);
  const lesson = studio + '/lessons/' + queued.id;
  // While the worker has the draft, the admin cannot change it.
  await expect(call('owner', 'PUT', lesson, { version: queued.version, outline, quiz_draft: quizDraft }), 409);

  const job = await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 200);
  assert.deepEqual([job.id, job.job.kind, job.youtube_id], [queued.id, 'draft', 'abcdefghijk']);
  await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 204);
  const result = '/api/studio-worker/jobs/' + job.id + '/result';
  await expect(work(key.token, 'POST', result, { version: job.version, ok: true, outline, quiz_draft: quizDraft }), 422);
  await expect(work(key.token, 'POST', result, { version: job.version, ok: true, source, outline, quiz_draft: quizDraft }), 204);
  // A result can be given once.
  await expect(work(key.token, 'POST', result, { version: job.version, ok: true, source, outline, quiz_draft: quizDraft }), 404);

  let draft = await expect(call('owner', 'GET', lesson), 200);
  assert.deepEqual([draft.status, draft.title, draft.section_count, draft.source.cues.length], ['ready', 'How Tides Work', 1, 1]);

  // Edits are saved against the version the admin saw.
  const edited = { ...outline, sections: [{ ...outline.sections[0], heading: 'Why tides happen' }] };
  await expect(call('owner', 'PUT', lesson, { version: draft.version - 1, outline: edited, quiz_draft: quizDraft }), 409);
  await expect(call('owner', 'PUT', lesson, { version: draft.version, outline: { sections: 'no' }, quiz_draft: quizDraft }), 422);
  const saved = await expect(call('owner', 'PUT', lesson, { version: draft.version, outline: edited, quiz_draft: quizDraft }), 200);
  assert.equal(saved.version, draft.version + 1);

  // Ask the AI for a change: the worker receives the current draft and the instruction.
  await expect(call('owner', 'POST', lesson + '/revise', { version: saved.version, instruction: ' ' }), 422);
  const revising = await expect(call('owner', 'POST', lesson + '/revise', { version: saved.version, instruction: 'Add a question.' }), 202);
  const revise = await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 200);
  assert.deepEqual([revise.job, revise.outline.sections[0].heading], [{ kind: 'revise', instruction: 'Add a question.' }, 'Why tides happen']);
  // A result for a version the admin has since replaced is dropped.
  await expect(work(key.token, 'POST', result, { version: revising.version - 1, ok: true, outline, quiz_draft: quizDraft }), 404);
  await expect(work(key.token, 'POST', result, { version: revise.version, ok: false, message: 'The model gave no answer.' }), 204);
  draft = await expect(call('owner', 'GET', lesson), 200);
  assert.deepEqual([draft.status, draft.message, draft.outline.sections[0].heading], ['failed', 'The model gave no answer.', 'Why tides happen']);

  // Build: findings come back for the admin to fix, or a package they then upload under their own session.
  await expect(call('owner', 'GET', lesson + '/built'), 404);
  await expect(call('owner', 'POST', lesson + '/build', { version: draft.version }), 202);
  let build = await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 200);
  const finding = { code: 'quality.quiz_missing', path: '/quiz', message: 'No questions.' };
  await expect(work(key.token, 'POST', result, { version: build.version, ok: true, findings: [finding] }), 204);
  draft = await expect(call('owner', 'GET', lesson), 200);
  assert.deepEqual([draft.status, draft.built, draft.findings], ['ready', false, [finding]]);
  await expect(call('owner', 'POST', lesson + '/build', { version: draft.version }), 202);
  build = await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 200);
  const built = { lesson: { schema: 'insightforge.lesson/1' }, quiz: { schema: 'insightforge.quiz/1' }, report: { ok: true } };
  await expect(work(key.token, 'POST', result, { version: build.version, ok: true, built }), 204);
  const package_ = await expect(call('owner', 'GET', lesson + '/built'), 200);
  assert.deepEqual([package_.lesson, package_.quiz], [built.lesson, built.quiz]);
  // Editing after a build discards it, so a stale package can never be uploaded as the current draft.
  draft = await expect(call('owner', 'GET', lesson), 200);
  await expect(call('owner', 'PUT', lesson, { version: draft.version, outline: edited, quiz_draft: quizDraft }), 200);
  await expect(call('owner', 'GET', lesson + '/built'), 404);

  // A revoked key stops working at once; a deleted draft is gone.
  await expect(call('owner', 'DELETE', studio + '/keys/' + key.id), 204);
  await expect(work(key.token, 'POST', '/api/studio-worker/claim'), 404);
  await expect(call('owner', 'DELETE', lesson), 204);
  await expect(call('owner', 'GET', lesson), 404);
});

test('a worker key reaches only its own academy', async (t) => {
  const { call, work } = await start(t);
  const northKey = await expect(call('owner', 'POST', studio + '/keys', { name: 'North' }), 201);
  const westKey = await expect(call('owner', 'POST', '/api/a/west/studio/keys', { name: 'West' }), 201);
  const queued = await expect(call('owner', 'POST', studio + '/lessons', { url: 'abcdefghijk' }), 201);
  await expect(work(westKey.token, 'POST', '/api/studio-worker/claim'), 204);
  const job = await expect(work(northKey.token, 'POST', '/api/studio-worker/claim'), 200);
  await expect(work(westKey.token, 'POST', '/api/studio-worker/jobs/' + job.id + '/result',
    { version: job.version, ok: true, source, outline, quiz_draft: quizDraft }), 404);
  assert.equal((await expect(call('owner', 'GET', studio + '/lessons/' + queued.id), 200)).status, 'working');
  // Pat is an admin of West, not North, and sees none of North's drafts.
  await expect(call('pat', 'GET', studio + '/lessons/' + queued.id), 404);
});
