// Builds the API-shaped fixtures in src/fixtures/ from builder's bundles, which were copied read-only
// into src/fixtures/{north,west}-bundle/. Run with: node scripts/build-fixtures.mjs
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../src/fixtures/', import.meta.url);
// Course IDs match builder's seed in v2/fixtures/data.js.
const academies = {
  north: { course_id: '20000000-0000-4000-8000-000000000001' },
  west: { course_id: '20000000-0000-4000-8000-000000000002' },
};
// The progress example from EDUMENTOR_V2_UI_SLICE.md.
const fixtureProgress = {
  resume_s: 132.5,
  event_time: '2026-11-29T00:40:12.345Z',
  watched_intervals: [[0, 96], [120, 140]],
};

async function bundle(academy) {
  const dir = new URL(`${academy}-bundle/`, root);
  const read = async (name) => readFile(new URL(name, dir), 'utf8');
  return {
    manifest: JSON.parse(await read('manifest.json')),
    cues: JSON.parse(await read('transcript.json')),
    chapters: JSON.parse(await read('chapters.json')),
    summary: await read('summary.md'),
  };
}

function lesson({ manifest, cues, chapters, summary }, progress) {
  return {
    lesson_id: manifest.lesson_id, revision: manifest.revision, title: manifest.title,
    language: manifest.language, youtube_id: manifest.youtube_id, duration_s: manifest.duration_s,
    summary, cues, chapters, progress,
    // M2 (design: progress is keyed by the video's media epoch; notice is set when a correction replaced the video).
    media_epoch: 1, notice: null,
  };
}

// watched_s: merged watched seconds, rounded to 0.1 (coordinator's A3 addition to the Course payload).
const watchedSeconds = (intervals) => Math.round(intervals.reduce((sum, [s, e]) => sum + (e - s), 0) * 10) / 10;

function course(academy, { manifest }, resume_s, watched_s) {
  return {
    id: academies[academy].course_id, slug: 'foundations', title: 'Foundations', revision: 1,
    lessons: [{
      lesson_id: manifest.lesson_id, lesson_revision: manifest.revision, position: 1, title: manifest.title,
      youtube_id: manifest.youtube_id, duration_s: manifest.duration_s, resume_s, watched_s,
    }],
  };
}

// Bundle digest as builder computes it (v2/server/bundles.js): sha256 of the manifest's canonical JSON.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
const digestOf = (manifest) => createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex');

// GET /api/a/:academy/drafts/:lesson/:revision: the lesson shape without progress, plus digest and published_at.
function draft(b) {
  const { progress, media_epoch, notice, ...rest } = lesson(b, null);
  void progress; void media_epoch; void notice;
  return { ...rest, digest: digestOf(b.manifest), published_at: null };
}

const write = (name, value) => writeFile(new URL(name, root), `${JSON.stringify(value, null, 2)}\n`);
const north = await bundle('north');
const west = await bundle('west');
await write('course.json', course('north', north, fixtureProgress.resume_s, watchedSeconds(fixtureProgress.watched_intervals)));
await write('course-no-progress.json', course('north', north, null, 0));
await write('lesson.json', lesson(north, fixtureProgress));
await write('lesson-no-progress.json', lesson(north, null));
await write('west-course-no-progress.json', course('west', west, null, 0));
await write('west-lesson-no-progress.json', lesson(west, null));
await write('unavailable.json', { error: 'Unavailable' });
await write('draft.json', draft(north));
await write('west-draft.json', draft(west));
console.log('fixtures written');
