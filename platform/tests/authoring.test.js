import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkBundle, makeBundle, readUtf8, writeBundle } from '../authoring/bundle-files.js';
import { publishLocal } from '../authoring/publish.js';
import { parseWebVtt } from '../authoring/webvtt.js';
import { openTestDatabase } from './test-database.js';
import { Academy, fixtureYoutubeId, seedFixtures } from '../fixtures/data.js';
import { validateBundle } from '../server/bundles.js';
import { createApi, createDevSessions } from '../server/http.js';

const project = new URL('../', import.meta.url);
const fixture = (name) => new URL('../authoring/fixtures/' + name + '.vtt', import.meta.url);
const run = promisify(execFile);
const npm = (...args) => run('npm', ['run', ...args], { cwd: project });
const options = { youtube: fixtureYoutubeId, lessonId: 'edited-captions', title: 'Reading captions', duration: 10 };

async function tempDirectory(t) {
  const path = await mkdtemp(new URL('./.authoring-test-', import.meta.url));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('WebVTT features preserve text, timings and stable cue IDs', async () => {
  const raw = await readUtf8(fixture('features'));
  const { cues, errors } = parseWebVtt(raw);
  assert.deepEqual(errors, {});
  assert.equal(cues.length, 4);
  assert.deepEqual(cues[0], {
    id: 'intro', start_s: 0.125, end_s: 1.5, text: 'Read the <reference>.\nCheck the units & time.',
  });
  assert.deepEqual(cues[1], { id: 'cue-3', start_s: 1.5, end_s: 2.75, text: 'Compare the values.' });
  assert.deepEqual(cues[2], { id: 'cue-2', start_s: 3.05, end_s: 4.25, text: 'Record the result.' });
  assert.match(cues[3].id, /^vtt-[a-f0-9]{32}$/);
  assert.deepEqual(parseWebVtt('\uFEFF' + raw.replaceAll('\n', '\r\n')).cues, cues);

  assert.deepEqual(parseWebVtt(await readUtf8(fixture('hours'))).cues, [
    { id: 'cue-1', start_s: 3723.004, end_s: 3724.05, text: 'A cue after one hour.' },
  ]);
  const numeric = parseWebVtt(
    'WEBVTT\n\n00:00.000 --> 00:01.000\nit&#39;s W&#x2019;s &#X1F4D6; &#0; &#xD800; &#x110000; &amp;#39;',
  );
  assert.equal(numeric.cues[0].text, "it's W’s 📖 � � � &#39;");
  assert.deepEqual(makeBundle({ ...options, captions: raw }).result.chapters,
    [{ id: 'chapter-1', heading: options.title, first_cue_id: 'intro' }]);
});

test('bundle CLI reports bad cue times without writing any files', async (t) => {
  const directory = await tempDirectory(t);
  const out = join(directory, 'invalid');
  for (const [name, fields] of [
    ['overlap', ['transcript.json.1.start_s']],
    ['outside', ['transcript.json.0.start_s', 'transcript.json.0.end_s']],
    ['malformed', ['vtt.line.3', 'vtt.line.9']],
  ]) {
    await assert.rejects(npm('bundle', '--', '--vtt', fileURLToPath(fixture(name)), '--youtube', options.youtube,
      '--lesson-id', options.lessonId, '--title', options.title, '--duration', String(options.duration), '--out', out),
    (error) => {
      assert.equal(error.code, 1);
      for (const field of fields) assert.ok(error.stderr.includes(field + ':'), error.stderr);
      return true;
    });
    await assert.rejects(access(out), { code: 'ENOENT' });
  }
});

test('bundle and check commands share validation, use provided assets and reject modified digests', async (t) => {
  const directory = await tempDirectory(t);
  const out = join(directory, 'bundle');
  const chapterFile = join(directory, 'chapters.json');
  const summaryFile = join(directory, 'summary.md');
  await writeFile(chapterFile, '[{"id":"custom","heading":"Compare","first_cue_id":"cue-3"}]\n');
  await writeFile(summaryFile, 'Compare two observations.\n');
  await mkdir(out);
  const args = ['bundle', '--', '--vtt', fileURLToPath(fixture('features')), '--youtube', options.youtube,
    '--lesson-id', options.lessonId, '--title', options.title, '--duration', String(options.duration),
    '--chapters', chapterFile, '--summary', summaryFile, '--out', out];
  const generated = await npm(...args);
  const checked = await npm('bundle:check', out);
  const { files, result } = await checkBundle(out);
  assert.deepEqual(validateBundle(files), result);
  for (const { stdout } of [generated, checked]) {
    assert.ok(stdout.includes('Digest ' + result.digest));
    assert.ok(stdout.includes('Cues 4\nChapters 1'));
  }
  assert.deepEqual(result.chapters, [{ id: 'custom', heading: 'Compare', first_cue_id: 'cue-3' }]);
  assert.equal(result.summary, 'Compare two observations.\n');

  await assert.rejects(npm(...args), (error) => error.code === 1 && /directory must be empty/.test(error.stderr));
  assert.equal((await checkBundle(out)).result.digest, result.digest);
  await writeFile(join(out, 'summary.md'), '<script>Invalid HTML</script>\n');
  await assert.rejects(npm('bundle:check', out), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /manifest\.json\.assets\.2\.sha256:/);
    assert.match(error.stderr, /summary\.md:/);
    return true;
  });
});

test('authored bundle imports over the dev API and repeat publish keeps the same revisions', async (t) => {
  const directory = join(await tempDirectory(t), 'bundle');
  const captions = await readUtf8(fixture('features'));
  const { files, result } = makeBundle({ ...options, captions });
  await writeBundle(directory, files);

  const db = await openTestDatabase();
  t.after(() => db.close());
  await seedFixtures(db);
  const server = createServer(createApi(db, createDevSessions(true)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const publish = { directory, academy: 'north', course: 'foundations', port };
  const first = await publishLocal(publish);
  assert.deepEqual(first, {
    academy: 'north', course: 'foundations', digest: result.digest, import_status: 201,
    lesson_id: options.lessonId, lesson_revision: 1, course_revision: 1,
  });
  assert.deepEqual(await publishLocal(publish), { ...first, import_status: 200 });
  const audit = await db.query('SELECT course_revision FROM public.publication_events WHERE academy_id = $1',
    [Academy.north.id]);
  assert.deepEqual(audit.rows, [{ course_revision: 1 }]);

  const base = 'http://127.0.0.1:' + port;
  const signIn = await fetch(base + '/api/dev/sign-in', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'sam' }),
  });
  assert.equal(signIn.status, 200);
  await signIn.json();
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + '/api/a/north/courses/foundations/lessons/' + options.lessonId,
    { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const lesson = await response.json();
  assert.deepEqual(lesson.cues, result.cues);
  assert.deepEqual(lesson.chapters, result.chapters);
  t.diagnostic('Import 201 then 200, lesson revision 1, course revision 1, one audit event');
});
