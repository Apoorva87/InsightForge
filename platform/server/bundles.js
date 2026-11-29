import { createHash } from 'node:crypto';

export const assetLimits = Object.freeze({
  'transcript.json': 4 * 1024 * 1024,
  'chapters.json': 128 * 1024,
  'summary.md': 64 * 1024,
});
const filenames = Object.keys(assetLimits);
const manifestLimit = 16 * 1024;
export const bundleBodyLimit = 2 * 5 * 1024 * 1024;
export const stableId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max) => typeof value === 'string' && value.trim().length > 0
  && value.length <= max && value.isWellFormed() && !value.includes('\0');

export const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (!isRecord(value)) return JSON.stringify(value);
  return '{' + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

export function validateBundle(files) {
  const errors = {};
  function issue(field, message) {
    Object.defineProperty(errors, field, { value: message, enumerable: true, configurable: true });
  }

  function fields(record, allowed, path) {
    if (!isRecord(record)) {
      issue(path, 'Expected an object.');
      return false;
    }
    for (const key of Object.keys(record)) {
      if (!allowed.includes(key)) issue(path + '.' + key, 'Unknown field.');
    }
    return true;
  }

  function file(name, limit, json = true) {
    const payload = files[name];
    if (typeof payload !== 'string' || Buffer.byteLength(payload, 'utf8') > limit) {
      issue(name, `Expected a UTF-8 text file up to ${limit} bytes.`);
      return;
    }
    if (!json) return payload;
    try {
      return JSON.parse(payload);
    } catch {
      issue(name, 'Invalid JSON.');
    }
  }

  if (!fields(files, ['manifest.json', ...filenames], 'files')) return { errors };
  const manifest = file('manifest.json', manifestLimit);
  if (!fields(manifest, ['schema_version', 'lesson_id', 'title', 'language', 'youtube_id',
    'duration_s', 'revision', 'assets'], 'manifest.json')) return { errors };
  const manifestField = (path, message) => issue('manifest.json.' + path, message);
  if (manifest.schema_version !== 1) manifestField('schema_version', 'Expected version 1.');
  if (typeof manifest.lesson_id !== 'string' || !stableId.test(manifest.lesson_id)) {
    manifestField('lesson_id', 'Expected a stable lesson ID.');
  }
  if (!isText(manifest.title, 200)) manifestField('title', 'Expected a title up to 200 characters.');
  if (typeof manifest.language !== 'string' || !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(manifest.language)
    || manifest.language.length > 40) manifestField('language', 'Expected a language tag.');
  if (typeof manifest.youtube_id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(manifest.youtube_id)) {
    manifestField('youtube_id', 'Expected an 11-character YouTube ID.');
  }
  if (!Number.isFinite(manifest.duration_s) || manifest.duration_s <= 0) {
    manifestField('duration_s', 'Expected positive duration in seconds.');
  }
  if (!Number.isInteger(manifest.revision) || manifest.revision < 1 || manifest.revision > 2147483647) {
    manifestField('revision', 'Expected a positive 32-bit integer.');
  }

  const digests = new Map();
  if (!Array.isArray(manifest.assets) || manifest.assets.length !== filenames.length) {
    manifestField('assets', 'Expected transcript.json, chapters.json and summary.md exactly once.');
  } else {
    manifest.assets.forEach((asset, index) => {
      const path = 'manifest.json.assets.' + index;
      if (!fields(asset, ['filename', 'sha256'], path)) return;
      if (!filenames.includes(asset.filename) || digests.has(asset.filename)) {
        issue(path + '.filename', 'Expected a unique supported basename.');
        return;
      }
      if (typeof asset.sha256 !== 'string' || !digestPattern.test(asset.sha256)) {
        issue(path + '.sha256', 'Expected a lowercase SHA-256 digest.');
      }
      digests.set(asset.filename, asset.sha256);
      if (typeof files[asset.filename] === 'string' && sha256(files[asset.filename]) !== asset.sha256) {
        issue(path + '.sha256', 'Asset digest does not match the uploaded file.');
      }
    });
  }

  const cues = file('transcript.json', assetLimits['transcript.json']);
  const cueIds = new Set();
  let previousEnd = 0;
  if (!Array.isArray(cues) || !cues.length) {
    issue('transcript.json', 'Expected at least one cue.');
  } else {
    cues.forEach((cue, index) => {
      const path = 'transcript.json.' + index;
      if (!fields(cue, ['id', 'start_s', 'end_s', 'text'], path)) return;
      checkId(cue.id, cueIds, path + '.id');
      if (!Number.isFinite(cue.start_s) || cue.start_s < previousEnd || cue.start_s >= manifest.duration_s) {
        issue(path + '.start_s', 'Expected an in-bounds start at or after the preceding cue’s end.');
      }
      if (!Number.isFinite(cue.end_s) || cue.end_s <= cue.start_s || cue.end_s > manifest.duration_s) {
        issue(path + '.end_s', 'Expected an in-bounds end after the start.');
      } else {
        previousEnd = cue.end_s;
      }
      if (!isText(cue.text, 4000)) issue(path + '.text', 'Expected cue text up to 4000 characters.');
    });
  }

  const chapters = file('chapters.json', assetLimits['chapters.json']);
  const chapterIds = new Set();
  if (!Array.isArray(chapters) || !chapters.length) {
    issue('chapters.json', 'Expected at least one chapter.');
  } else {
    chapters.forEach((chapter, index) => {
      const path = 'chapters.json.' + index;
      if (!fields(chapter, ['id', 'heading', 'first_cue_id'], path)) return;
      checkId(chapter.id, chapterIds, path + '.id');
      if (!isText(chapter.heading, 200)) issue(path + '.heading', 'Expected a heading up to 200 characters.');
      if (!cueIds.has(chapter.first_cue_id)) issue(path + '.first_cue_id', 'Expected an existing cue ID.');
    });
  }

  const summary = file('summary.md', assetLimits['summary.md'], false);
  if (!isText(summary, assetLimits['summary.md']) || /<\/?[a-z!]|\]\s*[(:]|^\s*\[[^\]]+\]:/im.test(summary)) {
    issue('summary.md', 'Expected text with optional headings, lists, or emphasis. HTML and Markdown links are unsupported.');
  }

  if (Object.keys(errors).length) return { errors };
  return { manifest, cues, chapters, summary, digest: sha256(canonicalJson(manifest)) };

  function checkId(id, seen, path) {
    if (typeof id !== 'string' || !stableId.test(id) || seen.has(id)) {
      issue(path, 'Expected a unique stable ID.');
    } else {
      seen.add(id);
    }
  }
}
