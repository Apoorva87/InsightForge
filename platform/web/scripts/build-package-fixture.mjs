// Writes e2e/fixtures/if-lesson/: a synthetic InsightForge lesson package with the real LLM lesson's shape
// (work order decision 1 with Amendment 1): video LPZh9BOjkQs, 478 s, 110 transcript lines with one at 03:39
// (219.08 s), one top-level section with two sub-sections that overlap 342.36–367 s, and 6 stills, one shared.
// The text is synthetic, so the repository carries none of the video's own words. Run: node scripts/build-package-fixture.mjs
// M3: also writes quiz.json (insightforge.quiz/1, design 1.1): 3 practice questions and 8 graded, pass mark 75%.
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const out = new URL('../e2e/fixtures/if-lesson/', import.meta.url);

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A 32 x 18 solid-colour PNG. */
function png([r, g, b]) {
  const [w, h] = [32, 18];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => [r, g, b][i % 3])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

const round = (n) => Math.round(n * 100) / 100;
const clock = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const starts = Array.from({ length: 110 }, (_, i) => round(i * 4.16));
starts[53] = 219.08;
starts[82] = 342.36;
const transcript = starts.map((start, i) => ({
  start, end: i < 109 ? starts[i + 1] : 456.94, timestamp: clock(start),
  text: start === 219.08 ? 'Synthetic line at three minutes thirty-nine.' : `Synthetic transcript line ${i + 1}.`,
}));

const colours = [[176, 74, 43], [38, 38, 36], [94, 93, 89], [245, 230, 223], [14, 107, 92], [47, 93, 138]];
const stills = colours.map((c) => {
  const bytes = png(c);
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
});
const frame = (i, timestamp, caption) => ({
  asset: stills[i].sha256, content_type: 'image/png', timestamp, timestamp_str: clock(timestamp), caption,
});
const section = (id, heading, start, end, frames, subsections = []) => ({
  id, heading, summary: `Synthetic summary of ${heading.toLowerCase()}.`,
  key_points: [`A synthetic key point about ${heading.toLowerCase()}.`], formulas: [], code_snippets: [], examples: [],
  start, end, timestamp: clock(start), timestamp_end: clock(end), is_leaf: subsections.length === 0, frames, clip_path: null,
  transcript: transcript.filter((c) => c.end > start && c.start < end), subsections,
});

const lesson = {
  schema: 'insightforge.lesson/1',
  title: 'Large Language Models explained briefly',
  channel: 'Synthetic fixture',
  video_url: 'https://www.youtube.com/watch?v=LPZh9BOjkQs',
  player: 'youtube',
  youtube_id: 'LPZh9BOjkQs',
  video_path: null,
  notes_html_path: null,
  duration_seconds: 478.0,
  audio_summary: null,
  executive_summary: 'A synthetic overall summary for the fixture lesson.',
  chat: { enabled: false },
  quiz: null,
  sections: [section('section_0000', 'How Large Language Models Work and Learn', 0, 456.94,
    [frame(0, 0, 'Opening frame.'), frame(1, 199.33, 'A frame at 03:19.'), frame(2, 362, 'A frame at 06:02.')], [
      section('section_0000_00', 'How Large Language Models Work and Learn', 0, 367,
        [frame(3, 94.8, 'A frame at 01:34.'), frame(2, 362, 'A frame at 06:02.')]),
      section('section_0000_01', 'How LLMs Predict the Next Word', 342.36, 456.94,
        [frame(4, 342.36, 'A frame at 05:42.'), frame(5, 408.37, 'A frame at 06:48.')]),
    ])],
  transcript,
  assets: stills.map((s) => ({ sha256: s.sha256, content_type: 'image/png', bytes: s.bytes.length, role: 'still' })),
};

// Synthetic questions: choice b is right in every practice question, and the graded key is c, a, d, b, c, a, d, b.
const choices = (n) => ['a', 'b', 'c', 'd'].map((id) => ({ id, text: `Synthetic choice ${id.toUpperCase()} for question ${n}.` }));
const GRADED_KEY = ['c', 'a', 'd', 'b', 'c', 'a', 'd', 'b'];
const quiz = {
  schema: 'insightforge.quiz/1',
  pass_percent: 75,
  practice: [[67, 'section_0000_00', 41.5], [219.08, 'section_0000_00', 199.33], [400, 'section_0000_01', 342.36]].map(([at, sectionId, rewatch], i) => ({
    id: `p${i + 1}`, at_seconds: at, section_id: sectionId, prompt: `Synthetic practice question ${i + 1}?`, choices: choices(`p${i + 1}`),
    answer: 'b', explanation: `Synthetic explanation for practice question ${i + 1}.`, rewatch_seconds: rewatch,
  })),
  graded: GRADED_KEY.map((answer, i) => ({
    id: `g${i + 1}`, section_id: i < 5 ? 'section_0000_00' : 'section_0000_01', prompt: `Synthetic graded question ${i + 1}?`,
    choices: choices(`g${i + 1}`), answer, explanation: `Synthetic explanation for graded question ${i + 1}.`,
    rewatch_seconds: i < 5 ? 41.5 + i * 60 : 342.36 + (i - 5) * 30,
  })),
};

rmSync(out, { recursive: true, force: true });
mkdirSync(new URL('assets/', out), { recursive: true });
writeFileSync(new URL('lesson.json', out), `${JSON.stringify(lesson, null, 2)}\n`);
writeFileSync(new URL('quiz.json', out), `${JSON.stringify(quiz, null, 2)}\n`);
for (const s of stills) writeFileSync(new URL(`assets/${s.sha256}.png`, out), s.bytes);
console.log(`Wrote ${transcript.length} cues, ${stills.length} stills and ${quiz.practice.length + quiz.graded.length} questions to ${out.pathname}`);
