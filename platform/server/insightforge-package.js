import { canonicalJson, sha256, stableId } from './bundles.js';
import { RequestError } from './library.js';
import { validateQuiz } from './insightforge-quiz-package.js';

export const packageByteLimit = 60 * 1024 * 1024;
export const packageAssetLimit = 5 * 1024 * 1024;
export const assetHash = /^[a-f0-9]{64}$/;
const maxCues = 20_000;
const maxCueCopies = 100_000;
const maxSections = 500;
const maxFramesPerSection = 100;
const maxAssets = 10_000;
// Transcript coverage: of the video's 60-second windows, at least three in five must hold the start of a cue.
const coverageWindow = 60;
const languageTag = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const youtubeId = /^[A-Za-z0-9_-]{11}$/;
const stillTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function timestamp(time) {
  if (!Number.isFinite(time)) return '';
  const hours = Math.floor(time / 3600);
  const minutes = String(Math.floor(time / 60) % 60).padStart(2, '0');
  const seconds = String(Math.floor(time % 60)).padStart(2, '0');
  return (hours ? hours + ':' : '') + minutes + ':' + seconds;
}

export function validatePackage(body, jsonBytes) {
  const input = Object.hasOwn(body, 'package') ? body.package : body;
  const problems = [];
  const warnings = [];
  const assetsByHash = new Map();
  const referenced = new Set();
  const leaves = [];
  let totalBytes = jsonBytes;
  let cueCopies = 0;
  let sectionCount = 0;

  function issue(path, message) {
    problems.push({ path, message });
  }

  function object(value, path) {
    if (record(value)) return value;
    issue(path, 'Expected an object.');
    return {};
  }

  function list(value, path, read, { optional = false, max = Infinity } = {}) {
    if (value === undefined && optional) return [];
    if (!Array.isArray(value)) {
      issue(path, 'Expected an array.');
    } else if (value.length > max) {
      issue(path, `Expected at most ${max} items.`);
    } else {
      return value.map((entry, index) => read(entry, path + '/' + index));
    }
    return [];
  }

  function string(value, path, { max = 200_000, required = false } = {}) {
    if (typeof value === 'string' && value.length <= max && value.isWellFormed()
      && !value.includes('\0') && (!required || value.trim())) return value;
    issue(path, required ? 'Expected nonempty text.' : 'Expected text.');
  }

  const source = object(input, '');
  const id = source.youtube_id;
  const duration = source.duration_seconds;
  const lessonId = body === source ? 'if-' + (typeof id === 'string' ? id : '') : body.lesson_id;
  const title = string(source.title, '/title', { max: 200, required: true });
  const channel = string(source.channel ?? '', '/channel', { max: 200 });
  const summary = string(source.executive_summary, '/executive_summary');
  if (Object.hasOwn(source, 'content_mode') && !['transcript', 'study_guide'].includes(source.content_mode)) {
    issue('/content_mode', 'Choose transcript or study_guide.');
  }
  if (Object.hasOwn(source, 'documentation_url') && (typeof source.documentation_url !== 'string' ||
      source.documentation_url.length > 2000 || !/^https:\/\/[a-zA-Z0-9.-]+(?:[/?#][^\s\\<>"']*)?$/.test(source.documentation_url))) {
    issue('/documentation_url', 'Use an HTTPS documentation link.');
  }
  const language = source.language ?? 'en';
  if (typeof language !== 'string' || language.length > 40 || !languageTag.test(language)) {
    issue('/language', 'Expected a language tag.');
  }
  if (source.schema !== 'insightforge.lesson/1') issue('/schema', 'Expected insightforge.lesson/1.');
  if (source.player !== 'youtube') issue('/player', 'Expected the YouTube player.');
  if (typeof id !== 'string' || !youtubeId.test(id)) issue('/youtube_id', 'Expected an 11-character YouTube ID.');
  if (typeof lessonId !== 'string' || !stableId.test(lessonId)) issue('/lesson_id', 'Expected a stable lesson ID.');
  if (!Number.isFinite(duration) || duration <= 0) issue('/duration_seconds', 'Expected a positive duration.');
  if (source.video_path !== null) issue('/video_path', 'Expected null. Video plays from YouTube.');
  if (source.notes_html_path != null) issue('/notes_html_path', 'Expected null.');

  function time(value, path) {
    if (!Number.isFinite(value) || value < 0 || value > duration + 1) {
      issue(path, 'Expected seconds between zero and the video duration plus one second.');
    }
    return value;
  }

  const assets = list(source.assets, '/assets', (entry, path) => {
    const { sha256: hash, content_type, bytes, role } = object(entry, path);
    const validHash = typeof hash === 'string' && assetHash.test(hash);
    if (!validHash || assetsByHash.has(hash)) issue(path + '/sha256', 'Expected a unique lowercase SHA-256 digest.');
    if (!(role === 'still' && stillTypes.has(content_type) || role === 'audio_summary' && content_type === 'audio/mpeg')) {
      issue(path + '/content_type', 'Expected JPEG, PNG or WebP for a still, or MP3 for an audio summary.');
    }
    if (!Number.isInteger(bytes) || bytes < 1 || bytes > packageAssetLimit) {
      issue(path + '/bytes', 'Expected a positive size of at most 5 MiB.');
    } else {
      totalBytes += bytes;
    }
    const asset = { sha256: hash, content_type, bytes, role };
    if (validHash) assetsByHash.set(hash, asset);
    return asset;
  }, { max: maxAssets });

  function assetRef(hash, role, type, path) {
    const asset = assetsByHash.get(hash);
    if (asset?.role !== role || asset.content_type !== type) {
      issue(path, 'Expected a matching asset in the manifest.');
    } else {
      referenced.add(hash);
    }
  }

  function cue(entry, path) {
    const value = object(entry, path);
    const start = time(value.start, path + '/start');
    const end = time(value.end, path + '/end');
    if (end <= start) issue(path + '/end', 'Expected an end after the start.');
    return { start, end, text: string(value.text, path + '/text', {required: true}), timestamp: timestamp(start) };
  }

  function sectionCues(items, path) {
    if (Array.isArray(items)) {
      cueCopies += items.length;
      if (cueCopies > maxCueCopies) {
        issue(path, `Expected at most ${maxCueCopies} cues across the section transcripts.`);
        return [];
      }
    }
    return list(items, path, cue);
  }

  function frame(entry, path) {
    const value = object(entry, path);
    const at = time(value.timestamp, path + '/timestamp');
    const { asset, content_type } = value;
    assetRef(asset, 'still', content_type, path + '/asset');
    const result = { timestamp: at, timestamp_str: timestamp(at), asset, content_type,
      caption: string(value.caption ?? '', path + '/caption') };
    for (const field of ['description', 'ocr_text', 'frame_type']) {
      if (Object.hasOwn(value, field) && value[field] !== null) {
        result[field] = string(value[field], path + '/' + field);
      }
    }
    if (value.content_score != null) {
      if (!Number.isFinite(value.content_score)) issue(path + '/content_score', 'Expected a number.');
      result.content_score = value.content_score;
    }
    if (value.path != null) issue(path + '/path', 'Expected an asset digest.');
    return result;
  }

  const sectionIds = new Set();
  function sectionsAt(items, path, parent, depth = 0) {
    if (Array.isArray(items)) {
      sectionCount += items.length;
      if (sectionCount > maxSections) {
        issue(path, `Expected at most ${maxSections} sections and subsections.`);
        return [];
      }
    }
    if (depth > 20) {
      issue(path, 'Sections are nested too deeply.');
      return [];
    }
    const seen = new Map();
    const sections = list(items, path, (entry, sectionPath) => {
      const value = object(entry, sectionPath);
      const start = time(value.start, sectionPath + '/start');
      const end = time(value.end, sectionPath + '/end');
      if (start >= end) issue(sectionPath + '/end', 'Expected an end after the start.');
      if (parent && (start < parent.start - 1 || end > parent.end + 1)) {
        issue(sectionPath, 'The section extends more than one second outside its parent.');
      }
      const sectionId = string(value.id, sectionPath + '/id', {max: 200, required: true});
      if (sectionIds.has(sectionId)) issue(sectionPath + '/id', 'Expected a unique section ID.');
      sectionIds.add(sectionId);
      if (value.clip_path !== null) issue(sectionPath + '/clip_path', 'Expected null. Section clips are unsupported.');
      const section = {
        id: sectionId, heading: string(value.heading, sectionPath + '/heading', {max: 200, required: true}),
        summary: string(value.summary ?? '', sectionPath + '/summary'),
        start, end, timestamp: timestamp(start), timestamp_end: timestamp(end), clip_path: null,
        frames: list(value.frames, sectionPath + '/frames', frame, { optional: true, max: maxFramesPerSection }),
        transcript: sectionCues(value.transcript, sectionPath + '/transcript'),
      };
      for (const field of ['key_points', 'formulas', 'code_snippets', 'examples']) {
        section[field] = list(value[field], sectionPath + '/' + field, string, { optional: true, max: 500 });
      }
      section.subsections = sectionsAt(value.subsections ?? [], sectionPath + '/subsections', section, depth + 1);
      section.is_leaf = section.subsections.length === 0;
      if (section.is_leaf) leaves.push(section);
      seen.set(section, sectionPath);
      return section;
    });
    const sorted = sections.filter(({ start, end }) => start < end).sort((a, b) => a.start - b.start);
    let farthest;
    for (const section of sorted) {
      if (farthest && section.start < farthest.end) {
        warnings.push({ code: 'section_overlap', path: seen.get(section),
          message: `Sections overlap from ${section.start} s to ${Math.min(section.end, farthest.end)} s.` });
      }
      if (!farthest || section.end > farthest.end) farthest = section;
    }
    return sections;
  }

  const transcript = list(source.transcript, '/transcript', cue, { max: maxCues });
  if (Array.isArray(source.transcript) && !source.transcript.length) issue('/transcript', 'Expected at least one cue.');
  // A lesson needs a rolling transcript, not a handful of notes: most minutes of the video must start a line.
  if (transcript.length && Number.isFinite(duration) && duration > 0) {
    const windows = Math.max(1, Math.ceil(duration / coverageWindow));
    const heard = new Set();
    for (const { start } of transcript) {
      if (Number.isFinite(start) && start >= 0 && start < duration) heard.add(Math.floor(start / coverageWindow));
    }
    if (heard.size * 5 < windows * 3) {
      issue('/transcript',
        `Expected a transcript of the whole video: a line starts in only ${heard.size} of its ${windows} minutes.`);
    }
  }
  const sections = sectionsAt(source.sections, '/sections');
  if (!leaves.length) issue('/sections', 'Expected at least one jumpable section.');
  const audio = source.audio_summary ?? null;
  if (audio !== null) assetRef(audio, 'audio_summary', 'audio/mpeg', '/audio_summary');
  assets.forEach((asset, index) => {
    if (!referenced.has(asset.sha256)) issue('/assets/' + index, 'No study material references this asset.');
  });
  if (totalBytes > packageByteLimit) issue('/assets', 'Lesson JSON and assets exceed 60 MiB combined.');
  if (problems.length) throw new RequestError(422, { error: 'Invalid InsightForge package.', problems });

  assets.sort((a, b) => a.sha256.localeCompare(b.sha256));
  const document = {
    schema: source.schema, player: 'youtube', youtube_id: id, video_url: 'https://www.youtube.com/watch?v=' + id,
    title, channel, language, duration_seconds: duration, executive_summary: summary,
    video_path: null, notes_html_path: null, audio_summary: audio, chat: { enabled: false }, quiz: null,
    ...(source.content_mode !== undefined && { content_mode: source.content_mode }),
    ...(source.documentation_url !== undefined && { documentation_url: source.documentation_url }),
    sections, transcript, assets,
  };
  const cues = [...transcript].sort((a, b) => a.start - b.start).map(({ start, end, text }, index) => ({
    id: 'cue-' + (index + 1), start_s: start, end_s: end, text,
  }));
  const chapters = leaves.sort((a, b) => a.start - b.start).map(({ heading, start }, index) => ({
    id: 'chapter-' + (index + 1), heading,
    first_cue_id: (cues.find(({ end_s }) => end_s > start) ?? cues.at(-1)).id,
  }));
  const quiz = Object.hasOwn(body, 'package') && body.quiz != null ? validateQuiz(body.quiz, duration, sectionIds) : null;
  const uploadDigest = sha256(canonicalJson(quiz ? { lessonId, document, quiz } : { lessonId, document }));
  const manifest = { lesson_id: lessonId, title, youtube_id: id, duration_s: duration, language };
  return { manifest, uploadDigest, document, cues, chapters, summary, warnings, assets, quiz };
}
