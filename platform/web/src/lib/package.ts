import type { UnzipFileInfo } from 'fflate';
import {
  PACKAGE_SCHEMA, QUIZ_SCHEMA, type InsightForgeQuiz, type InsightForgePackage, type PackageAsset, type PackageSection,
} from '../api/types';
import { formatClock } from './time';

// The browser's check of an InsightForge lesson package before upload (work order decision 8 with Amendment 1).
// The server validates again and is the authority; this check exists so an admin sees every problem at once,
// in words, before anything is sent. Numbers are validated; the derived strings the viewer reads are not.

export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_PACKAGE_BYTES = 60 * 1024 * 1024;
// Amendment 2: count caps, so a 60 MB lesson.json can't carry millions of entries.
export const MAX_CUES = 20_000;
export const MAX_SECTIONS = 500;
export const MAX_FRAMES_PER_SECTION = 100;
/** Transcript coverage rule (docs/LESSON_PACKAGE_SPEC.md): the window length the video is split into. */
export const COVERAGE_WINDOW_SECONDS = 60;
// M3 design 1.1: quiz.json limits.
export const MAX_PRACTICE = 12;
export const MAX_GRADED = 20;
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 6;
export const MAX_PROMPT = 500;
export const MAX_CHOICE = 300;
export const MAX_EXPLANATION = 1000;
/** Amendment 2, decision 7: the only entries a lesson zip may hold. */
const ZIP_ASSET = /^assets\/([0-9a-f]{64})\.(jpg|png|webp|mp3)$/;
const TOP_FILES = ['lesson.json', 'quiz.json'];
/** builder's question and choice IDs. */
const STABLE_QUIZ_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const STILL_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const AUDIO_TYPES = ['audio/mpeg'];
const ASSET_FILE = /^([0-9a-f]{64})\.[a-z0-9]+$/;
const VIDEO_FILE = /\.(mp4|m4v|mov|mkv|webm|avi)$/i;

export interface Problem {
  /** JSON Pointer into lesson.json, like the server's problems. */
  path: string;
  message: string;
  code?: 'section_overlap' | 'duration_mismatch';
}

export interface PackageCounts {
  cues: number;
  topSections: number;
  /** Jumpable sections: the server's section_count, and the lesson's chapters. */
  leafSections: number;
  stills: number;
  audio: boolean;
  assetBytes: number;
}

export interface PackageCheck {
  pkg: InsightForgePackage | null;
  errors: Problem[];
  warnings: Problem[];
  counts: PackageCounts | null;
}

/** A package read from a folder or a zip: lesson.json and its asset files, by sha256. */
export interface PackageSource {
  name: string;
  kind: 'folder' | 'zip';
  lesson: Blob;
  assets: Map<string, Blob>;
  /** Video files in a chosen folder, never uploaded. */
  videos: string[];
  /** quiz.json beside lesson.json, when the export has questions (work order ruling 6). */
  quiz?: Blob;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pathOf = (file: File) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Finds lesson.json and its assets/ folder among the files a folder picker returned. */
export function readFolder(files: readonly File[]): { source: PackageSource } | { error: string } {
  const lessons = files.filter((f) => pathOf(f).split('/').pop() === 'lesson.json');
  if (!lessons.length) return { error: 'This folder has no lesson.json. Choose the folder that `insightforge package` wrote.' };
  const depth = (f: File) => pathOf(f).split('/').length;
  const shallowest = Math.min(...lessons.map(depth));
  const top = lessons.filter((f) => depth(f) === shallowest);
  if (top.length > 1) return { error: 'This folder holds more than one lesson. Choose the folder of one lesson.' };
  const lessonFile = top[0];
  const dir = pathOf(lessonFile).split('/').slice(0, -1).join('/');
  const prefix = dir ? `${dir}/` : '';
  const quiz = files.find((f) => pathOf(f) === `${prefix}quiz.json`);
  const assets = new Map<string, Blob>();
  const videos: string[] = [];
  for (const file of files) {
    const path = pathOf(file);
    if (VIDEO_FILE.test(path)) videos.push(path.slice(prefix.length));
    if (!path.startsWith(`${prefix}assets/`)) continue;
    const match = ASSET_FILE.exec(path.slice(prefix.length + 'assets/'.length));
    if (match) assets.set(match[1], file);
  }
  return { source: { name: dir.split('/').pop() || dir, kind: 'folder', lesson: lessonFile, assets, videos, ...(quiz ? { quiz } : {}) } };
}

const listing = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', '));

/**
 * Unpacks a lesson zip in the browser (Amendment 2, decision 7), so the server never parses an archive. Every entry
 * must be lesson.json, quiz.json (M3 ruling 6) or assets/<sha256>.<jpg|png|webp|mp3>. Sizes are checked from the zip's directory before
 * anything is inflated, and fflate inflates each entry into a buffer of exactly its declared size, so an entry
 * that lies about its size can't unpack to more than it declared.
 */
export async function readZip(file: File): Promise<{ source: PackageSource } | { error: string }> {
  if (file.size > MAX_PACKAGE_BYTES + 1024 * 1024) return { error: `The zip is ${formatBytes(file.size)}; a lesson is at most 60 MB.` };
  // Loaded only when an admin picks a zip, so learners never download it.
  const { unzipSync } = await import('fflate');
  const data = new Uint8Array(await bytesOf(file));
  const entries: UnzipFileInfo[] = [];
  try {
    unzipSync(data, { filter: (info) => { entries.push(info); return false; } });
  } catch {
    return { error: 'This file isn’t a zip archive, or it’s damaged.' };
  }
  const files = entries.filter((e) => !(e.name === 'assets/' && e.originalSize === 0));
  const stray = files.map((e) => e.name).filter((name) => !TOP_FILES.includes(name) && !ZIP_ASSET.test(name));
  // The common mistake: zipping the folder rather than its contents puts everything under one directory.
  const top = files[0]?.name.split('/')[0];
  if (top && files.every((e) => e.name.startsWith(`${top}/`))
    && files.some((e) => e.name === `${top}/lesson.json`)) {
    return { error: `Everything in this zip is inside a folder called ${top}/. Zip the files inside that folder instead, `
      + 'or choose the folder itself under Lesson folder.' };
  }
  if (stray.length) {
    return { error: `The zip holds entries a lesson can’t have: ${listing(stray)}. A lesson zip holds only lesson.json, `
      + 'an optional quiz.json and assets/<sha256>.<jpg|png|webp|mp3>, as `insightforge package --zip` writes it.' };
  }
  const names = files.map((e) => e.name);
  const twice = names.filter((name, i) => names.indexOf(name) !== i);
  if (twice.length) return { error: `The zip holds ${listing([...new Set(twice)])} more than once.` };
  if (!names.includes('lesson.json')) return { error: 'The zip has no lesson.json at its top level.' };
  const big = files.filter((e) => ZIP_ASSET.test(e.name) && e.originalSize > MAX_ASSET_BYTES);
  if (big.length) return { error: `${listing(big.map((e) => e.name))} ${big.length === 1 ? 'unpacks' : 'unpack'} to more than 5 MB, the limit for one asset.` };
  const total = files.reduce((n, e) => n + e.originalSize, 0);
  if (total > MAX_PACKAGE_BYTES) return { error: `The zip unpacks to ${formatBytes(total)}; the limit is 60 MB.` };
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(data, { filter: (info) => info.name !== 'assets/' });
  } catch {
    return { error: 'The zip is damaged: an entry couldn’t be unpacked.' };
  }
  const assets = new Map<string, Blob>();
  for (const [name, bytes] of Object.entries(unpacked)) {
    const match = ZIP_ASSET.exec(name);
    if (match) assets.set(match[1], new Blob([bytes]));
  }
  const quiz = unpacked['quiz.json'];
  return { source: { name: file.name, kind: 'zip', lesson: new Blob([unpacked['lesson.json']]), assets, videos: [], ...(quiz ? { quiz: new Blob([quiz]) } : {}) } };
}

function heading(section: Record<string, unknown>): string {
  return typeof section.heading === 'string' && section.heading.trim() ? `“${section.heading.trim()}”` : 'A section';
}
const span = (s: { start: number; end: number }) => `${formatClock(s.start)}–${formatClock(s.end)}`;

/** Validates a parsed lesson.json. `jsonBytes` counts toward the package cap. */
export function checkPackage(raw: unknown, jsonBytes = 0): PackageCheck {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const fail = (path: string, message: string) => errors.push({ path, message });
  if (!isObj(raw)) {
    fail('', 'lesson.json isn’t a JSON object.');
    return { pkg: null, errors, warnings, counts: null };
  }
  if (raw.schema !== PACKAGE_SCHEMA) {
    fail('/schema', `This isn’t an InsightForge lesson package: expected schema ${PACKAGE_SCHEMA}.`);
    return { pkg: null, errors, warnings, counts: null };
  }
  if (typeof raw.title !== 'string' || !raw.title.trim()) fail('/title', 'The lesson has no title.');
  if (raw.player !== 'youtube') fail('/player', 'The lesson must play from YouTube.');
  if ('content_mode' in raw && raw.content_mode !== 'transcript' && raw.content_mode !== 'study_guide') {
    fail('/content_mode', 'Choose transcript or study_guide.');
  }
  if ('documentation_url' in raw && (typeof raw.documentation_url !== 'string' ||
      raw.documentation_url.length > 2000 || !/^https:\/\/[a-zA-Z0-9.-]+(?:[/?#][^\s\\<>"']*)?$/.test(raw.documentation_url))) {
    fail('/documentation_url', 'Use an HTTPS documentation link.');
  }
  if (typeof raw.youtube_id !== 'string' || !YOUTUBE_ID.test(raw.youtube_id)) fail('/youtube_id', 'The YouTube video ID must be 11 letters, digits, hyphens or underscores.');
  if (raw.video_path !== null && raw.video_path !== undefined) fail('/video_path', 'The package points at a video file. Lessons stream from YouTube; export the package again.');
  const duration = isNum(raw.duration_seconds) && raw.duration_seconds > 0 ? raw.duration_seconds : null;
  if (duration === null) fail('/duration_seconds', 'The video length is missing.');
  const limit = (duration ?? Infinity) + 1;
  const inRange = (t: unknown) => isNum(t) && t >= 0 && t <= limit;
  const late = (t: number) => (duration !== null && t > limit ? `, after the video ends (${formatClock(duration)})` : '');

  // Asset manifest (decision 6).
  const manifest = new Map<string, PackageAsset>();
  let assetBytes = 0;
  if (!Array.isArray(raw.assets)) fail('/assets', 'The asset list is missing.');
  else {
    raw.assets.forEach((entry: unknown, i) => {
      const at = `/assets/${i}`;
      if (!isObj(entry) || typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) {
        fail(at, `Asset ${i + 1} has no valid sha256.`);
        return;
      }
      const role = entry.role;
      const type = entry.content_type;
      if (role !== 'still' && role !== 'audio_summary') fail(`${at}/role`, `Asset ${entry.sha256.slice(0, 8)} has an unknown role.`);
      else if (typeof type !== 'string' || !(role === 'still' ? STILL_TYPES : AUDIO_TYPES).includes(type)) {
        fail(`${at}/content_type`, role === 'still'
          ? `Picture ${entry.sha256.slice(0, 8)} is ${String(type)}. Pictures must be JPEG, PNG or WebP.`
          : `The audio summary is ${String(type)}. It must be MP3 (audio/mpeg).`);
      }
      if (!Number.isInteger(entry.bytes) || (entry.bytes as number) <= 0) fail(`${at}/bytes`, `Asset ${entry.sha256.slice(0, 8)} has no size.`);
      else if ((entry.bytes as number) > MAX_ASSET_BYTES) fail(`${at}/bytes`, `Asset ${entry.sha256.slice(0, 8)} is ${formatBytes(entry.bytes as number)}; the limit is 5 MB.`);
      else assetBytes += entry.bytes as number;
      manifest.set(entry.sha256, entry as unknown as PackageAsset);
    });
  }
  if (assetBytes + jsonBytes > MAX_PACKAGE_BYTES) fail('/assets', `The package is ${formatBytes(assetBytes + jsonBytes)}; the limit is 60 MB.`);
  if (raw.audio_summary !== null && raw.audio_summary !== undefined
    && (typeof raw.audio_summary !== 'string' || manifest.get(raw.audio_summary)?.role !== 'audio_summary')) {
    fail('/audio_summary', 'The audio summary isn’t in the asset list.');
  }

  // Transcript (the cues table).
  let cues = 0;
  if (!Array.isArray(raw.transcript) || !raw.transcript.length) fail('/transcript', 'The transcript is empty.');
  else if (raw.transcript.length > MAX_CUES) fail('/transcript', `The transcript has ${raw.transcript.length} lines; the limit is ${MAX_CUES.toLocaleString('en')}.`);
  else {
    raw.transcript.forEach((cue: unknown, i) => {
      const at = `/transcript/${i}`;
      if (!isObj(cue)) return fail(at, `Transcript line ${i + 1} is malformed.`);
      if (!inRange(cue.start) || !inRange(cue.end)) {
        const t = isNum(cue.start) && !inRange(cue.start) ? cue.start : cue.end;
        fail(at, isNum(t) ? `Transcript line ${i + 1} is at ${formatClock(t)}${late(t)}.` : `Transcript line ${i + 1} has no time.`);
      }
      if (typeof cue.text !== 'string' || !cue.text.trim()) fail(`${at}/text`, `Transcript line ${i + 1} is empty.`);
      cues += 1;
    });
    // The server's transcript rule: a lesson needs a rolling transcript, so of the video's 60-second windows
    // at least three in five must hold the start of a line. A handful of study notes doesn't pass.
    if (duration !== null) {
      const windows = Math.max(1, Math.ceil(duration / COVERAGE_WINDOW_SECONDS));
      const heard = new Set<number>();
      for (const cue of raw.transcript as unknown[]) {
        if (isObj(cue) && isNum(cue.start) && cue.start >= 0 && cue.start < duration) heard.add(Math.floor(cue.start / COVERAGE_WINDOW_SECONDS));
      }
      if (heard.size * 5 < windows * 3) {
        fail('/transcript', `The transcript covers only ${heard.size} of the video’s ${windows} minutes. A lesson needs the full, `
          + 'timed transcript so it can roll with the video. Run `insightforge transcript` for this video and package it again.');
      }
    }
  }

  // Sections: numbers, nesting, frames and sibling overlap.
  let leafSections = 0;
  let allSections = 0;
  const walk = (list: unknown, at: string, parent: { start: number; end: number; name: string } | null) => {
    if (!Array.isArray(list)) return fail(at, 'Expected a list of sections.');
    const valid: Array<{ start: number; end: number; name: string; at: string }> = [];
    list.forEach((section: unknown, i) => {
      const here = `${at}/${i}`;
      if (!isObj(section)) return fail(here, 'A section is malformed.');
      allSections += 1;
      const name = heading(section);
      const { start, end } = section;
      let ok = true;
      if (!inRange(start) || !inRange(end)) {
        ok = false;
        const t = isNum(start) && !inRange(start) ? start : end;
        fail(here, isNum(t) ? `${name} is at ${formatClock(t)}${late(t)}.` : `${name} has no start or end time.`);
      } else if ((start as number) >= (end as number)) {
        ok = false;
        fail(`${here}/end`, `${name} ends at ${formatClock(end as number)}, before it starts at ${formatClock(start as number)}.`);
      } else if (parent && ((start as number) < parent.start - 1 || (end as number) > parent.end + 1)) {
        fail(here, `${name} (${span({ start: start as number, end: end as number })}) runs outside ${parent.name} (${span(parent)}).`);
      }
      if (section.clip_path !== null && section.clip_path !== undefined) fail(`${here}/clip_path`, `${name} points at a video clip. Export the package again.`);
      if (Array.isArray(section.frames) && section.frames.length > MAX_FRAMES_PER_SECTION) {
        fail(`${here}/frames`, `${name} has ${section.frames.length} pictures; the limit is ${MAX_FRAMES_PER_SECTION} per section.`);
      } else if (Array.isArray(section.frames)) {
        section.frames.forEach((frame: unknown, j) => {
          const f = `${here}/frames/${j}`;
          if (!isObj(frame)) return fail(f, `A picture in ${name} is malformed.`);
          if (typeof frame.asset !== 'string' || !manifest.has(frame.asset)) fail(`${f}/asset`, `A picture in ${name} isn’t in the asset list.`);
          if (!inRange(frame.timestamp)) fail(`${f}/timestamp`, `A picture in ${name} has a time outside the video.`);
        });
      }
      const children = Array.isArray(section.subsections) ? section.subsections : [];
      if (!children.length) leafSections += 1;
      if (ok) {
        valid.push({ start: start as number, end: end as number, name, at: here });
        if (children.length) walk(children, `${here}/subsections`, { start: start as number, end: end as number, name });
      }
    });
    // Overlapping siblings are a warning (decision 8): the real LLM lesson overlaps 342.36–367 s.
    const sorted = [...valid].sort((a, b) => a.start - b.start);
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length && sorted[j].start < sorted[i].end; j += 1) {
        const overlap = Math.min(sorted[i].end, sorted[j].end) - sorted[j].start;
        if (overlap > 0.01) {
          warnings.push({ path: sorted[j].at, code: 'section_overlap', message:
            `${sorted[j].name} (${span(sorted[j])}) overlaps ${sorted[i].name} (${span(sorted[i])}) by ${Math.round(overlap)} s. `
            + 'Learners can pick either; the viewer keeps their choice.' });
        }
      }
    }
  };
  if (!Array.isArray(raw.sections) || !raw.sections.length) fail('/sections', 'The lesson has no sections.');
  else {
    walk(raw.sections, '/sections', null);
    if (allSections > MAX_SECTIONS) fail('/sections', `The lesson has ${allSections} sections; the limit is ${MAX_SECTIONS}.`);
  }

  const stills = [...manifest.values()].filter((a) => a.role === 'still').length;
  const counts: PackageCounts = {
    cues, topSections: Array.isArray(raw.sections) ? raw.sections.length : 0, leafSections, stills,
    audio: typeof raw.audio_summary === 'string', assetBytes,
  };
  return { pkg: errors.length ? null : raw as unknown as InsightForgePackage, errors, warnings, counts };
}

/** Compares YouTube's reported length with the package (Amendment 1: measured where the player runs). */
export function durationWarning(pkg: InsightForgePackage, playerSeconds: number): Problem | null {
  if (Math.abs(playerSeconds - pkg.duration_seconds) <= 2) return null;
  return {
    path: '/duration_seconds', code: 'duration_mismatch',
    message: `YouTube says the video is ${formatClock(playerSeconds)}, but the package says ${formatClock(pkg.duration_seconds)}. `
      + 'The video may have changed since InsightForge prepared it.',
  };
}

export interface QuizCounts { practice: number; graded: number; passPercent: number }

export interface QuizCheck {
  quiz: InsightForgeQuiz | null;
  errors: Problem[];
  warnings: Problem[];
  counts: QuizCounts | null;
}

const allSections = (list: readonly PackageSection[]): PackageSection[] =>
  list.flatMap((s) => [s, ...allSections(s.subsections ?? [])]);

/**
 * Validates a parsed quiz.json against its lesson (M3 design 1.1; problems at JSON Pointers under /quiz, as the server
 * reports them). The rules follow builder's validator (platform/server/insightforge-quiz-package.js at lp-backend
 * 5bc5ec1), which is the authority and keeps the graded key to itself; this check only lets an admin see every
 * problem, in words, before uploading.
 */
export function checkQuiz(raw: unknown, pkg: InsightForgePackage): QuizCheck {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const fail = (path: string, message: string) => errors.push({ path: `/quiz${path}`, message });
  if (!isObj(raw)) {
    fail('', 'quiz.json isn’t a JSON object.');
    return { quiz: null, errors, warnings, counts: null };
  }
  if (raw.schema !== QUIZ_SCHEMA) {
    fail('/schema', `This isn’t an InsightForge quiz: expected schema ${QUIZ_SCHEMA}.`);
    return { quiz: null, errors, warnings, counts: null };
  }
  // Absent means the default, 75% (design default 1; the server does the same).
  const pass = raw.pass_percent === undefined ? 75 : raw.pass_percent;
  if (!Number.isInteger(pass) || (pass as number) < 1 || (pass as number) > 100) fail('/pass_percent', 'The pass mark must be a whole percentage from 1 to 100.');
  const sections = new Map(allSections(pkg.sections).map((s) => [s.id, s]));
  const duration = pkg.duration_seconds;
  const inVideo = (t: unknown): t is number => isNum(t) && t >= 0 && t <= duration;
  const ids = new Set<string>();
  // As the server counts: UTF-16 length, well-formed, no NUL, not blank.
  const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !v.includes('\0')
    && (typeof (v as string & { isWellFormed?: () => boolean }).isWellFormed !== 'function' || (v as string & { isWellFormed: () => boolean }).isWellFormed());
  const tooLong = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length > max;

  const questions = (key: 'practice' | 'graded', max: number) => {
    const list = raw[key];
    const label = key === 'practice' ? 'Practice question' : 'Graded question';
    if (!Array.isArray(list)) {
      fail(`/${key}`, `quiz.json needs a list of ${key} questions, even an empty one.`);
      return 0;
    }
    if (list.length > max) {
      fail(`/${key}`, `There are ${list.length} ${key} questions; the limit is ${max}.`);
      return list.length;
    }
    list.forEach((q: unknown, i) => {
      const at = `/${key}/${i}`;
      const name = `${label} ${i + 1}`;
      if (!isObj(q)) return fail(at, `${name} is malformed.`);
      if (typeof q.id !== 'string' || !STABLE_QUIZ_ID.test(q.id)) fail(`${at}/id`, `${name} needs an ID of up to 64 letters, digits, hyphens or underscores.`);
      else if (ids.has(q.id)) fail(`${at}/id`, `${name} reuses the ID “${q.id}”. Every question needs its own.`);
      else ids.add(q.id);
      const section = typeof q.section_id === 'string' ? sections.get(q.section_id) : undefined;
      if (!section) fail(`${at}/section_id`, typeof q.section_id === 'string' ? `${name} refers to a section the lesson doesn’t have.` : `${name} doesn’t say which section it tests.`);
      if (!text(q.prompt, MAX_PROMPT)) {
        fail(`${at}/prompt`, tooLong(q.prompt, MAX_PROMPT) ? `${name}’s question is longer than ${MAX_PROMPT} characters.` : `${name} has no question text.`);
      }
      const choiceIds = new Set<string>();
      if (!Array.isArray(q.choices) || q.choices.length < MIN_CHOICES || q.choices.length > MAX_CHOICES) {
        fail(`${at}/choices`, `${name} needs ${MIN_CHOICES} to ${MAX_CHOICES} choices${Array.isArray(q.choices) ? `; it has ${q.choices.length}` : ''}.`);
      } else {
        q.choices.forEach((c: unknown, j) => {
          const cAt = `${at}/choices/${j}`;
          if (!isObj(c)) return fail(cAt, `Choice ${j + 1} of ${name.toLowerCase()} is malformed.`);
          if (typeof c.id !== 'string' || !STABLE_QUIZ_ID.test(c.id)) fail(`${cAt}/id`, `Choice ${j + 1} of ${name.toLowerCase()} needs an ID of letters, digits, hyphens or underscores.`);
          else if (choiceIds.has(c.id)) fail(`${cAt}/id`, `${name} has two choices with the ID “${c.id}”.`);
          else choiceIds.add(c.id);
          if (!text(c.text, MAX_CHOICE)) {
            fail(`${cAt}/text`, tooLong(c.text, MAX_CHOICE) ? `Choice ${j + 1} of ${name.toLowerCase()} is longer than ${MAX_CHOICE} characters.` : `Choice ${j + 1} of ${name.toLowerCase()} has no text.`);
          }
        });
        if (typeof q.answer !== 'string' || !choiceIds.has(q.answer)) fail(`${at}/answer`, `${name}’s answer isn’t one of its choices.`);
      }
      if (!text(q.explanation, MAX_EXPLANATION)) {
        fail(`${at}/explanation`, tooLong(q.explanation, MAX_EXPLANATION)
          ? `${name}’s explanation is longer than ${MAX_EXPLANATION.toLocaleString('en')} characters.` : `${name} has no explanation.`);
      }
      if (!inVideo(q.rewatch_seconds)) {
        fail(`${at}/rewatch_seconds`, isNum(q.rewatch_seconds) ? `${name}’s rewatch point is outside the video (${formatClock(duration)}).` : `${name} has no rewatch point.`);
      }
      if (key === 'practice') {
        if (!inVideo(q.at_seconds)) fail(`${at}/at_seconds`, isNum(q.at_seconds) ? `${name} comes at ${formatClock(q.at_seconds)}, outside the video (${formatClock(duration)}).` : `${name} has no time to appear.`);
        else if (section && (q.at_seconds < section.start - 1 || q.at_seconds > section.end + 1)) {
          warnings.push({ path: `/quiz${at}/at_seconds`, message: `${name} appears at ${formatClock(q.at_seconds)}, outside the section it tests, ${heading(section as unknown as Record<string, unknown>)} (${span(section)}).` });
        }
      }
    });
    return list.length;
  };
  const practice = questions('practice', MAX_PRACTICE);
  const graded = questions('graded', MAX_GRADED);
  if (!practice && !graded && !errors.length) {
    warnings.push({ path: '/quiz', message: 'quiz.json has no questions, so the lesson opens without any. Leave the file out if that’s intended.' });
  }
  const counts = { practice, graded, passPercent: Number.isInteger(pass) ? pass as number : 0 };
  return { quiz: errors.length ? null : { ...raw, pass_percent: pass } as unknown as InsightForgeQuiz, errors, warnings, counts };
}

async function bytesOf(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await bytesOf(blob));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Checks the folder's asset files against the manifest: each file present must have the declared size and hash.
 * Files the folder lacks aren't errors yet: the server may already have them (assets are content-addressed).
 */
export async function checkLocalAssets(pkg: InsightForgePackage, source: PackageSource, hash = sha256Hex): Promise<{ errors: Problem[]; absent: string[] }> {
  const errors: Problem[] = [];
  const absent: string[] = [];
  for (const [i, asset] of pkg.assets.entries()) {
    const file = source.assets.get(asset.sha256);
    if (!file) {
      absent.push(asset.sha256);
      continue;
    }
    if (file.size !== asset.bytes) {
      errors.push({ path: `/assets/${i}/bytes`, message: `Picture ${asset.sha256.slice(0, 12)} is ${formatBytes(file.size)}, but lesson.json says ${formatBytes(asset.bytes)}.` });
    } else if (await hash(file) !== asset.sha256) {
      errors.push({ path: `/assets/${i}/sha256`, message: `Picture ${asset.sha256.slice(0, 12)} doesn’t match its name. The file may be damaged; export the package again.` });
    }
  }
  return { errors, absent };
}

/** The leaf sections in time order: what the server maps to chapters and counts as section_count. */
export function leafSections(sections: readonly PackageSection[]): PackageSection[] {
  return sections.flatMap((s) => (s.subsections?.length ? leafSections(s.subsections) : [s])).sort((a, b) => a.start - b.start);
}
