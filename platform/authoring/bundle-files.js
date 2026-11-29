import { mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { assetLimits, sha256, validateBundle } from '../server/bundles.js';
import { parseWebVtt } from './webvtt.js';

const filenames = ['manifest.json', ...Object.keys(assetLimits)];
const jsonFile = (value) => JSON.stringify(value, null, 2) + '\n';

export class FieldErrors extends Error {
  constructor(fields) {
    super('Bundle validation failed.');
    this.fields = fields;
  }
}

export async function readUtf8(path) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path));
}

function mapChapterStarts(starts, cues, errors) {
  return starts.map(({ heading, start_s }, index) => {
    const cue = Number.isFinite(start_s) && start_s >= 0 && cues.find(({ start_s: start }) => start >= start_s);
    if (!cue) errors[`chapters.${index}.start_s`] = 'Expected a nonnegative time with a cue at or after it.';
    return { id: `chapter-${index + 1}`, heading, first_cue_id: cue?.id };
  });
}

export function makeBundle({ captions, youtube, lessonId, title, duration, chapterFile, chapterStarts, summary }) {
  const { cues, errors } = parseWebVtt(captions);
  const chapters = chapterStarts?.length
    ? mapChapterStarts(chapterStarts, cues, errors)
    : cues.length ? [{ id: 'chapter-1', heading: title, first_cue_id: cues[0].id }] : [];
  const assets = {
    'transcript.json': jsonFile(cues),
    'chapters.json': chapterFile ?? jsonFile(chapters),
    'summary.md': summary ?? 'No summary provided.\n',
  };
  const files = {
    'manifest.json': jsonFile({
      schema_version: 1, lesson_id: lessonId, title, language: 'en', youtube_id: youtube,
      duration_s: duration, revision: 1,
      assets: Object.entries(assets).map(([filename, content]) => ({ filename, sha256: sha256(content) })),
    }),
    ...assets,
  };
  const result = validateBundle(files);
  const fields = { ...errors, ...result.errors };
  if (Object.keys(fields).length) throw new FieldErrors(fields);
  return { files, result };
}

export async function checkBundle(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = {};
  const errors = Object.create(null);
  for (const entry of entries) {
    const { name } = entry;
    if (!filenames.includes(name)) {
      errors['files.' + name] = 'Unexpected file.';
      continue;
    }
    if (!entry.isFile()) {
      errors[name] = 'Expected a regular UTF-8 file.';
      continue;
    }
    try {
      files[name] = await readUtf8(join(directory, name));
    } catch (error) {
      errors[name] = error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
        ? 'Expected valid UTF-8.' : 'Could not read the file.';
    }
  }
  const result = validateBundle(files);
  const fields = { ...result.errors, ...errors };
  if (Object.keys(fields).length) throw new FieldErrors(fields);
  return { files, result };
}

export async function writeBundle(directory, files) {
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw new Error('The output directory must be empty.');
  const created = [];
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = join(directory, name);
      const file = await open(path, 'wx');
      created.push(path);
      try {
        await file.writeFile(content, 'utf8');
      } finally {
        await file.close();
      }
    }
  } catch (error) {
    await Promise.allSettled(created.map((path) => unlink(path)));
    throw error;
  }
}
