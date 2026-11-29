// Lesson Studio: drafts made from a YouTube link by a worker on the admin's machine, edited here by the admin.
// The site holds the draft and the queue; it never fetches from YouTube or calls a model. A finished draft becomes
// a lesson through the ordinary package upload, under the admin's own session, so a worker key can never publish.
import { createHash, randomBytes } from 'node:crypto';
import { first, RequestError, staffRequest, unavailable } from './library.js';

export const studioBodyLimit = 2 * 1024 * 1024;
export const studioResultLimit = 16 * 1024 * 1024;
const staleClaimSeconds = 600;
const onlineSeconds = 20;
const youtubeId = /^[A-Za-z0-9_-]{11}$/;
const idInUrl = /(?:[?&]v=|\/embed\/|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/;
const tokenPattern = /^ifw_[A-Za-z0-9_-]{43}$/;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = (error) => new RequestError(422, { error });
const busy = () => new RequestError(409, { error: 'The worker is still busy with this draft. Wait for it to finish.' });
const stale = () => new RequestError(409, { error: 'This draft changed since you opened it. Reload it and try again.' });
const hash = (token) => createHash('sha256').update(token, 'utf8').digest('hex');

/** The 11-character video ID from a YouTube link, or from the ID itself. */
export function videoId(input) {
  if (typeof input !== 'string' || input.length > 500) return null;
  const text = input.trim();
  if (youtubeId.test(text)) return text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/^(?:https?:)$/.test(url.protocol) || !/(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(url.hostname)) return null;
  if (url.hostname === 'youtu.be') return youtubeId.test(url.pathname.slice(1)) ? url.pathname.slice(1) : null;
  return idInUrl.exec(url.pathname + url.search)?.[1] ?? null;
}

const summary = `id, youtube_id, title, status, message, version, job->>'kind' AS job_kind,
  jsonb_array_length(COALESCE(outline->'sections', '[]'::jsonb)) AS section_count,
  jsonb_array_length(COALESCE(quiz_draft->'practice', '[]'::jsonb)) AS practice_count,
  jsonb_array_length(COALESCE(quiz_draft->'graded', '[]'::jsonb)) AS graded_count,
  built IS NOT NULL AS built, created_at, updated_at`;

async function workerStatus(tx, academy) {
  const { rows: keys } = await tx.query(`
    SELECT id, name, created_at, last_seen_at FROM public.studio_worker_keys
    WHERE academy_id = $1 AND revoked_at IS NULL ORDER BY created_at
  `, [academy]);
  const seen = await first(tx, `
    SELECT max(last_seen_at) AS last_seen_at,
      COALESCE(max(last_seen_at) > now() - make_interval(secs => $2), false) AS online
    FROM public.studio_worker_keys WHERE academy_id = $1 AND revoked_at IS NULL
  `, [academy, onlineSeconds]);
  return { keys, worker: { online: seen.online, last_seen_at: seen.last_seen_at } };
}

export function listStudio(db, user, slug) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const { rows } = await tx.query(`
      SELECT ${summary} FROM public.studio_lessons WHERE academy_id = $1 ORDER BY updated_at DESC, id
    `, [academy]);
    return { lessons: rows, ...await workerStatus(tx, academy) };
  });
}

export function createStudioLesson(db, user, slug, readBody) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const id = videoId(readBody().url);
    if (!id) throw invalid('Paste a YouTube link, such as https://www.youtube.com/watch?v=… or https://youtu.be/…');
    return first(tx, `
      INSERT INTO public.studio_lessons (academy_id, youtube_id, status, job, created_by)
      VALUES ($1, $2, 'queued', '{"kind":"draft"}', auth.uid()) RETURNING ${summary}
    `, [academy, id]);
  });
}

export function readStudioLesson(db, user, slug, id) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const lesson = await first(tx, `
      SELECT ${summary}, source, outline, quiz_draft, findings FROM public.studio_lessons
      WHERE academy_id = $1 AND id = $2
    `, [academy, id]);
    if (!lesson) throw unavailable();
    return { ...lesson, ...await workerStatus(tx, academy) };
  });
}

export function readStudioBuild(db, user, slug, id) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const lesson = await first(tx, `
      SELECT built, version FROM public.studio_lessons WHERE academy_id = $1 AND id = $2 AND built IS NOT NULL
    `, [academy, id]);
    if (!lesson) throw unavailable();
    return { version: lesson.version, ...lesson.built };
  });
}

/** Lock the draft for a change by the admin. It must be idle and at the version the admin last saw. */
async function editable(tx, academy, id, version) {
  const lesson = await first(tx, `
    SELECT status, version, outline IS NOT NULL AS drafted FROM public.studio_lessons
    WHERE academy_id = $1 AND id = $2 FOR UPDATE
  `, [academy, id]);
  if (!lesson) throw unavailable();
  if (lesson.status === 'queued' || lesson.status === 'working') throw busy();
  if (!Number.isInteger(version) || version !== lesson.version) throw stale();
  return lesson;
}

export function saveStudioLesson(db, user, slug, id, readBody) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const { version, outline, quiz_draft } = readBody();
    if (!record(outline) || !Array.isArray(outline.sections) || !record(quiz_draft)
      || !Array.isArray(quiz_draft.practice) || !Array.isArray(quiz_draft.graded)) {
      throw invalid('Expected an outline with sections and a quiz draft with practice and graded questions.');
    }
    const lesson = await editable(tx, academy, id, version);
    if (!lesson.drafted) throw invalid('This draft has no sections yet. Ask the worker to draft it first.');
    // An edit makes the last build and its findings out of date.
    return first(tx, `
      UPDATE public.studio_lessons SET outline = $3, quiz_draft = $4, built = NULL, findings = '[]', status = 'ready',
        message = '', version = version + 1, updated_at = now()
      WHERE academy_id = $1 AND id = $2 RETURNING ${summary}
    `, [academy, id, JSON.stringify(outline), JSON.stringify(quiz_draft)]);
  });
}

export function queueStudioJob(db, user, slug, id, kind, readBody) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const { version, instruction } = readBody();
    const lesson = await editable(tx, academy, id, version);
    const job = { kind };
    if (kind === 'revise') {
      if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 2000) {
        throw invalid('Say what to change, in up to 2,000 characters.');
      }
      job.instruction = instruction.trim();
    }
    if (kind !== 'draft' && !lesson.drafted) throw invalid('This draft has no sections yet. Ask the worker to draft it first.');
    return first(tx, `
      UPDATE public.studio_lessons SET status = 'queued', job = $3, job_claimed_at = NULL, message = '',
        version = version + 1, updated_at = now()
      WHERE academy_id = $1 AND id = $2 RETURNING ${summary}
    `, [academy, id, JSON.stringify(job)]);
  });
}

export function deleteStudioLesson(db, user, slug, id) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const gone = await first(tx, 'DELETE FROM public.studio_lessons WHERE academy_id = $1 AND id = $2 RETURNING id', [academy, id]);
    if (!gone) throw unavailable();
  });
}

export function createWorkerKey(db, user, slug, readBody) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const name = readBody().name;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) throw invalid('Name the key, in up to 80 characters.');
    const token = 'ifw_' + randomBytes(32).toString('base64url');
    const key = await first(tx, `
      INSERT INTO public.studio_worker_keys (academy_id, name, token_hash, created_by)
      VALUES ($1, $2, $3, auth.uid()) RETURNING id, name, created_at
    `, [academy, name.trim(), hash(token)]);
    // The only time the token is ever shown.
    return { ...key, token, academy: slug };
  });
}

export function revokeWorkerKey(db, user, slug, id) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const revoked = await first(tx, `
      UPDATE public.studio_worker_keys SET revoked_at = now()
      WHERE academy_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id
    `, [academy, id]);
    if (!revoked) throw unavailable();
  });
}

// ---- The worker's side. A key reaches only its own academy's queue and drafts. ----

export function bearerToken(req) {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
  return match && tokenPattern.test(match[1]) ? match[1] : null;
}

function workerRequest(db, token, operation) {
  if (!token) throw unavailable();
  return db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE service_role');
    const key = await first(tx, `
      UPDATE public.studio_worker_keys SET last_seen_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL RETURNING academy_id
    `, [hash(token)]);
    if (!key) throw unavailable();
    return operation(tx, key.academy_id);
  });
}

/** Hand the worker the oldest waiting job, or one whose worker went quiet. Null when there is nothing to do. */
export function claimStudioJob(db, token) {
  return workerRequest(db, token, async (tx, academy) => {
    const next = await first(tx, `
      SELECT id FROM public.studio_lessons
      WHERE academy_id = $1 AND job IS NOT NULL
        AND (status = 'queued' OR job_claimed_at < now() - make_interval(secs => $2))
      ORDER BY updated_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
    `, [academy, staleClaimSeconds]);
    if (!next) return null;
    return first(tx, `
      UPDATE public.studio_lessons SET status = 'working', job_claimed_at = now()
      WHERE academy_id = $1 AND id = $2
      RETURNING id, youtube_id, version, job, source, outline, quiz_draft
    `, [academy, next.id]);
  });
}

export function finishStudioJob(db, token, id, readBody) {
  return workerRequest(db, token, async (tx, academy) => {
    const result = readBody();
    const lesson = await first(tx, `
      SELECT status, version, job FROM public.studio_lessons WHERE academy_id = $1 AND id = $2 FOR UPDATE
    `, [academy, id]);
    // The admin deleted the draft, or asked for something else, while the worker was busy: drop the result.
    if (!lesson || lesson.status !== 'working' || result.version !== lesson.version) throw unavailable();
    const message = typeof result.message === 'string' ? result.message.slice(0, 2000) : '';
    const findings = Array.isArray(result.findings) ? result.findings.slice(0, 200) : [];
    if (result.ok !== true) {
      await tx.query(`
        UPDATE public.studio_lessons SET status = 'failed', job = NULL, job_claimed_at = NULL, message = $3,
          findings = $4, version = version + 1, updated_at = now()
        WHERE academy_id = $1 AND id = $2
      `, [academy, id, message || 'The worker could not finish this job.', JSON.stringify(findings)]);
      return;
    }
    const kind = lesson.job.kind;
    if (kind === 'build') {
      const built = record(result.built) && record(result.built.lesson) && record(result.built.quiz) ? result.built : null;
      // A build either produced a package, or findings the admin must fix. Either way the draft is theirs again.
      await tx.query(`
        UPDATE public.studio_lessons SET status = 'ready', job = NULL, job_claimed_at = NULL, message = $3,
          built = $4, findings = $5, version = version + 1, updated_at = now()
        WHERE academy_id = $1 AND id = $2
      `, [academy, id, message, built && JSON.stringify(built), JSON.stringify(findings)]);
      return;
    }
    if (!record(result.outline) || !Array.isArray(result.outline.sections) || !record(result.quiz_draft)
      || (kind === 'draft' && !record(result.source))) {
      throw invalid('Expected an outline and a quiz draft' + (kind === 'draft' ? ', with the transcript source.' : '.'));
    }
    await tx.query(`
      UPDATE public.studio_lessons SET status = 'ready', job = NULL, job_claimed_at = NULL, message = $3,
        source = COALESCE($4, source), title = COALESCE($5, title), outline = $6, quiz_draft = $7,
        built = NULL, findings = $8, version = version + 1, updated_at = now()
      WHERE academy_id = $1 AND id = $2
    `, [academy, id, message, kind === 'draft' ? JSON.stringify(result.source) : null,
      kind === 'draft' && typeof result.source.title === 'string' ? result.source.title.slice(0, 200) : null,
      JSON.stringify(result.outline), JSON.stringify(result.quiz_draft), JSON.stringify(findings)]);
  });
}
