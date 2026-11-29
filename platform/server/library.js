import { makeBundle, FieldErrors } from '../authoring/bundle-files.js';
import { scopedRequest } from '../db/database.js';
import { validateBundle } from './bundles.js';

export class RequestError extends Error {
  constructor(status, body) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}

export const unavailable = () => new RequestError(404, { error: 'Unavailable' });
export const conflict = (error) => new RequestError(409, { error });

export async function first(tx, sql, params) {
  const { rows } = await tx.query(sql, params);
  return rows[0];
}

export async function academyId(tx, slug) {
  const row = await first(tx, 'SELECT id FROM public.academies WHERE slug = $1', [slug]);
  if (!row) throw unavailable();
  return row.id;
}

const publisherRoles = ['admin', 'publisher'];
export const authorRoles = [...publisherRoles, 'educator'];

export function staffRequest(db, user, slug, roles, operation) {
  return scopedRequest(db, user, async (tx) => {
    const id = await academyId(tx, slug);
    await tx.exec('SET LOCAL ROLE service_role');
    const member = await first(tx, `
      SELECT roles FROM public.memberships
      WHERE academy_id = $1 AND user_id = auth.uid() FOR SHARE
    `, [id]);
    const allowed = await first(tx, `SELECT edumentor_private.has_role($1, $2::text[]) AS allowed`, [id, roles]);
    if (!member || !allowed.allowed) throw unavailable();
    return operation(tx, id, member.roles);
  });
}

export async function lockLesson(tx, academy, lessonId) {
  await tx.query('INSERT INTO public.lessons (academy_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [academy, lessonId]);
  await tx.query('SELECT id FROM public.lessons WHERE academy_id = $1 AND id = $2 FOR UPDATE', [academy, lessonId]);
}

export function importBundle(db, user, slug, parsed) {
  return staffRequest(db, user, slug, publisherRoles, async (tx, academy) => {
    if (parsed.errors) throw new RequestError(422, { error: 'Invalid bundle', fields: parsed.errors });
    await lockLesson(tx, academy, parsed.manifest.lesson_id);
    return storeBundle(tx, academy, parsed);
  });
}

export async function storeBundle(tx, academy, parsed, uploadDigest = null) {
  const { manifest, digest, cues, chapters, summary } = parsed;
  const scope = [academy, manifest.lesson_id, manifest.revision];
  const existing = await first(tx, `
    SELECT lesson_id, revision, digest, published_at FROM public.lesson_revisions
    WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3
  `, scope);
  if (existing) {
    if (existing.digest !== digest) throw conflict('That lesson revision already has a different digest.');
    return { status: 200, body: existing };
  }
  const revision = await first(tx, `
    INSERT INTO public.lesson_revisions
      (academy_id, lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, media_epoch, upload_digest)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,edumentor_private.assign_media_epoch($1,$2,$7,$8),$10)
    RETURNING lesson_id, revision, digest, published_at
  `, [...scope, digest, manifest.title, manifest.language, manifest.youtube_id, manifest.duration_s, summary, uploadDigest]);

  await tx.query(`
    INSERT INTO public.cues (academy_id, lesson_id, lesson_revision, id, start_s, end_s, text)
    SELECT $1, $2, $3, id, start_s, end_s, text
    FROM jsonb_to_recordset($4) AS cue(id text, start_s double precision, end_s double precision, text text)
  `, [academy, manifest.lesson_id, manifest.revision, JSON.stringify(cues)]);
  await tx.query(`
    INSERT INTO public.chapters (academy_id, lesson_id, lesson_revision, id, heading, first_cue_id, position)
    SELECT $1, $2, $3, chapter->>'id', chapter->>'heading', chapter->>'first_cue_id', position
    FROM jsonb_array_elements($4) WITH ORDINALITY AS item(chapter, position)
  `, [academy, manifest.lesson_id, manifest.revision, JSON.stringify(chapters)]);
  return { status: 201, body: revision };
}

export function uploadLesson(db, user, slug, readUpload) {
  return staffRequest(db, user, slug, authorRoles, async (tx, academy) => {
    const { lesson_id, title, youtube_id, duration_s, captions_vtt, chapters, summary } = await readUpload();
    let bundle;
    try {
      bundle = makeBundle({ lessonId: lesson_id, title, youtube: youtube_id, duration: duration_s,
        captions: captions_vtt, chapterStarts: chapters, summary: summary?.trim() ? summary : undefined });
    } catch (error) {
      if (!(error instanceof FieldErrors)) throw error;
      const fields = Object.fromEntries(Object.entries(error.fields).map(([name, message]) => [
        name.replace(/^manifest\.json\./, '').replace(/^(vtt|transcript\.json)(?=\.|$)/, 'captions_vtt')
          .replace(/^chapters\.json(?=\.|$)/, 'chapters').replace(/^summary\.md$/, 'summary'),
        message,
      ]));
      throw new RequestError(422, { error: 'Invalid lesson assets.', fields });
    }

    await lockLesson(tx, academy, lesson_id);
    const existing = await first(tx, `
      SELECT lesson_id, revision, digest, published_at FROM public.lesson_revisions
      WHERE academy_id = $1 AND lesson_id = $2 AND (upload_digest = $3 OR digest = $3)
    `, [academy, lesson_id, bundle.result.digest]);
    if (existing) return { status: 200, body: existing };

    const { revision } = await first(tx, `
      SELECT COALESCE(MAX(revision), 0) AS revision FROM public.lesson_revisions
      WHERE academy_id = $1 AND lesson_id = $2
    `, [academy, lesson_id]);
    if (revision >= 2147483647) throw conflict('This lesson has reached the revision limit.');
    if (revision === 0) return storeBundle(tx, academy, bundle.result, bundle.result.digest);
    const files = {
      ...bundle.files, 'manifest.json': JSON.stringify({ ...bundle.result.manifest, revision: revision + 1 }),
    };
    return storeBundle(tx, academy, validateBundle(files), bundle.result.digest);
  });
}

async function publishRevision(tx, academy, lessonId, revision, roles) {
  const scope = [academy, lessonId, revision];
  const lesson = await first(tx, `
    SELECT current_revision FROM public.lessons WHERE academy_id = $1 AND id = $2 FOR UPDATE
  `, scope.slice(0, 2));
  if (!lesson) throw unavailable();
  const target = await first(tx, `
    SELECT media_epoch FROM public.lesson_revisions WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3
  `, scope);
  if (!target) throw unavailable();
  const lessonPackage = await first(tx, `
    SELECT EXISTS (
      SELECT 1 FROM public.lesson_package_assets ref
      JOIN public.package_assets asset USING (academy_id, sha256)
      WHERE (ref.academy_id, ref.lesson_id, ref.revision) = ($1, $2, $3)
        AND asset.bytes IS NULL
    ) AS incomplete
    FROM public.lesson_packages
    WHERE (academy_id, lesson_id, revision) = ($1, $2, $3)
  `, scope);
  if (lessonPackage && !roles.includes('admin')) throw unavailable();
  if (lessonPackage?.incomplete) throw conflict('Upload all assets before publishing this lesson.');
  if (lesson.current_revision > revision) throw conflict('A newer revision is already live.');
  const receipt = await first(tx, `
    SELECT reaches FROM public.lesson_publications WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3
  `, scope);
  if (receipt?.reaches) return { lesson_id: lessonId, revision, reaches: receipt.reaches };
  const reaches = await first(tx, `
    WITH affected AS (
      SELECT c.id, c.kind FROM public.courses c
      JOIN public.course_lessons l ON (l.academy_id, l.course_id, l.course_revision)
        = (c.academy_id, c.id, c.current_revision)
      WHERE c.academy_id = $1 AND l.lesson_id = $2
    )
    SELECT count(*) FILTER (WHERE kind = 'course')::int AS courses,
      count(*) FILTER (WHERE kind = 'playlist')::int AS playlists,
      (SELECT count(DISTINCT member.user_id)::int FROM affected a
       JOIN LATERAL edumentor_private.course_audience($1, a.id) AS audience(user_id) ON true
       JOIN public.memberships member ON member.academy_id = $1 AND member.user_id = audience.user_id
       WHERE 'learner' = ANY(member.roles)) AS learners
    FROM affected
  `, scope.slice(0, 2));
  const previous = lesson.current_revision && await first(tx, `
    SELECT media_epoch FROM public.lesson_revisions WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3
  `, [academy, lessonId, lesson.current_revision]);
  const published = await first(tx, `
    UPDATE public.lesson_revisions SET published_at = COALESCE(published_at, transaction_timestamp())
    WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3 RETURNING published_at
  `, scope);
  await tx.query('UPDATE public.lessons SET current_revision = $3 WHERE academy_id = $1 AND id = $2', scope);
  await tx.query(`
    INSERT INTO public.lesson_publications (academy_id, lesson_id, revision, actor_id, published_at, video_changed, reaches)
    VALUES ($1, $2, $3, auth.uid(), $4, $5, $6)
    ON CONFLICT (academy_id, lesson_id, revision) DO UPDATE SET reaches = EXCLUDED.reaches
  `, [...scope, published.published_at, Boolean(previous && previous.media_epoch !== target.media_epoch), reaches]);
  return { lesson_id: lessonId, revision, reaches };
}

export function publishLesson(db, user, slug, lessonId, revision) {
  return staffRequest(db, user, slug, authorRoles, (tx, academy, roles) => publishRevision(tx, academy, lessonId, revision, roles));
}

// The original local caption tool can still publish a lesson directly into a course.
export function publishBundle(db, user, slug, courseSlug, lessonId, revision) {
  return staffRequest(db, user, slug, authorRoles, async (tx, academy, roles) => {
    const course = await first(tx, `
      SELECT id, current_revision FROM public.courses
      WHERE academy_id = $1 AND kind = 'course' AND slug = $2 FOR UPDATE
    `, [academy, courseSlug]);
    if (!course) throw unavailable();
    await publishRevision(tx, academy, lessonId, revision, roles);
    const scope = [academy, course.id, course.current_revision];
    const existing = await first(tx, `
      SELECT 1 FROM public.course_lessons WHERE academy_id = $1 AND course_id = $2 AND course_revision = $3 AND lesson_id = $4
    `, [...scope, lessonId]);
    if (existing) return { course_revision: course.current_revision, lesson_revision: revision };

    const draft = await first(tx, `
      SELECT 1 FROM public.course_revisions WHERE academy_id = $1 AND course_id = $2 AND published_at IS NULL
    `, scope.slice(0, 2));
    // Unpublished M1 fixture courses had an empty revision 1.
    const reserved = draft && course.current_revision === null && !await first(tx, `
      SELECT 1 FROM public.course_lessons WHERE academy_id = $1 AND course_id = $2
    `, scope.slice(0, 2));
    if (draft && !reserved) throw conflict('Publish or remove the draft outline first.');

    const next = (course.current_revision ?? 0) + 1;
    const target = [academy, course.id, next];
    if (reserved) {
      await tx.query(`
        UPDATE public.course_revisions SET published_at = transaction_timestamp()
        WHERE academy_id = $1 AND course_id = $2 AND revision = $3
      `, target);
    } else {
      await tx.query('INSERT INTO public.course_revisions VALUES ($1, $2, $3, transaction_timestamp())', target);
    }
    await tx.query(`
      INSERT INTO public.course_lessons (academy_id, course_id, course_revision, lesson_id, position, required)
      SELECT academy_id, course_id, $4, lesson_id, position, required FROM public.course_lessons
      WHERE academy_id = $1 AND course_id = $2 AND course_revision = $3
    `, [...scope, next]);
    await tx.query(`
      INSERT INTO public.course_lessons (academy_id, course_id, course_revision, lesson_id, position)
      SELECT $1, $2, $3, $4, COALESCE(MAX(position) + 1, 1) FROM public.course_lessons
      WHERE academy_id = $1 AND course_id = $2 AND course_revision = $3
    `, [...target, lessonId]);
    await tx.query(`
      INSERT INTO public.publication_events
      (academy_id, course_id, course_revision, lesson_id, lesson_revision, actor_id, published_at)
      VALUES ($1, $2, $3, $4, $5, auth.uid(), transaction_timestamp())
    `, [...target, lessonId, revision]);
    await tx.query('UPDATE public.courses SET current_revision = $3 WHERE academy_id = $1 AND id = $2', target);
    return { course_revision: next, lesson_revision: revision };
  });
}

export function listAcademies(db, user) {
  return scopedRequest(db, user, async (tx) => (await tx.query(`
    SELECT a.slug, a.name, m.roles FROM public.academies a
    JOIN public.memberships m ON m.academy_id = a.id
    WHERE m.user_id = auth.uid() ORDER BY a.slug
  `)).rows);
}

const openCourses = `
  SELECT c.id, c.slug, c.title, c.kind, c.level, r.revision
  FROM public.courses c
  JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision)
    = (c.academy_id, c.id, c.current_revision)
  WHERE c.academy_id = $1 AND r.published_at IS NOT NULL
`;

export function listCourses(db, user, slug) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const { rows } = await tx.query(`
      WITH visible AS MATERIALIZED (${openCourses}),
      preview AS MATERIALIZED (
        SELECT l.course_id, count(*)::int AS lesson_count,
          (array_agg(v.youtube_id ORDER BY l.position))[1] AS cover_youtube_id
        FROM visible c
        JOIN public.course_lessons l ON l.academy_id = $1 AND l.course_id = c.id AND l.course_revision = c.revision
        JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
        JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision)
          = (s.academy_id, s.id, s.current_revision)
        WHERE v.published_at IS NOT NULL
        GROUP BY l.course_id
      )
      SELECT c.*, COALESCE(p.lesson_count, 0) AS lesson_count, p.cover_youtube_id
      FROM visible c LEFT JOIN preview p ON p.course_id = c.id
      ORDER BY c.title, c.slug
    `, [academy]);
    return rows;
  });
}

async function getCourse(tx, academy, selector) {
  const byId = Object.hasOwn(selector, 'id');
  const row = await first(tx, `${openCourses} AND c.${byId ? 'id' : 'slug'} = $2${byId ? '' : ' AND c.kind = $3'}`,
    byId ? [academy, selector.id] : [academy, selector.slug, selector.kind ?? 'course']);
  if (!row) throw unavailable();
  return row;
}

export function readCourse(db, user, slug, selector) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const course = await getCourse(tx, academy, selector);
    const { rows: lessons } = await tx.query(`
      SELECT l.lesson_id, v.revision AS lesson_revision, l.position, v.title, v.youtube_id, v.duration_s,
        LEAST(p.resume_s, CASE WHEN p.resume_s IS NOT NULL THEN v.duration_s END) AS resume_s,
        (SELECT round(COALESCE(sum(upper(span) - lower(span)), 0), 1)::double precision
         FROM unnest(p.watched) AS span) AS watched_s
      FROM public.course_lessons l
      JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
      JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision)
        = (s.academy_id, s.id, s.current_revision)
      LEFT JOIN public.progress p ON (p.academy_id, p.lesson_id, p.media_epoch)
        = (v.academy_id, v.lesson_id, v.media_epoch) AND p.user_id = auth.uid()
      WHERE l.academy_id = $1 AND l.course_id = $2 AND l.course_revision = $3
      ORDER BY l.position
    `, [academy, course.id, course.revision]);
    return { ...course, lessons };
  });
}

async function liveLesson(tx, academy, course, lessonId) {
  const lesson = await first(tx, `
    SELECT v.lesson_id, v.revision, v.title, v.language, v.youtube_id, v.duration_s, v.summary, v.media_epoch
    FROM public.course_lessons l
    JOIN public.lessons s ON (s.academy_id, s.id) = (l.academy_id, l.lesson_id)
    JOIN public.lesson_revisions v ON (v.academy_id, v.lesson_id, v.revision)
      = (s.academy_id, s.id, s.current_revision)
    WHERE l.academy_id = $1 AND l.course_id = $2 AND l.course_revision = $3 AND l.lesson_id = $4
      AND v.published_at IS NOT NULL
  `, [academy, course.id, course.revision, lessonId]);
  if (!lesson) throw unavailable();
  return lesson;
}

async function lessonAssets(tx, academy, lesson) {
  const scope = [academy, lesson.lesson_id, lesson.revision];
  const { rows: cues } = await tx.query(`
    SELECT id, start_s, end_s, text FROM public.cues
    WHERE academy_id = $1 AND lesson_id = $2 AND lesson_revision = $3 ORDER BY start_s
  `, scope);
  const { rows: chapters } = await tx.query(`
    SELECT id, heading, first_cue_id FROM public.chapters
    WHERE academy_id = $1 AND lesson_id = $2 AND lesson_revision = $3 ORDER BY position
  `, scope);
  return { ...lesson, cues, chapters };
}

async function authorAcademy(tx, slug) {
  const academy = await academyId(tx, slug);
  const { allowed } = await first(tx, `
    SELECT edumentor_private.is_author($1) AS allowed
  `, [academy]);
  if (!allowed) throw unavailable();
  return academy;
}

export function listDrafts(db, user, slug) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await authorAcademy(tx, slug);
    const { rows: drafts } = await tx.query(`
      SELECT lesson_id, revision, title, digest, published_at
      FROM public.lesson_revisions
      WHERE academy_id = $1
      ORDER BY COALESCE(imported_at, published_at) DESC NULLS LAST, revision DESC, lesson_id
    `, [academy]);
    const { rows: courses } = await tx.query(`
      SELECT c.slug, c.title, r.revision AS current_revision
      FROM public.courses c
      LEFT JOIN public.course_revisions r ON (r.academy_id, r.course_id, r.revision) = (c.academy_id, c.id, c.current_revision)
        AND r.published_at IS NOT NULL
      WHERE c.academy_id = $1 AND c.kind = 'course'
      ORDER BY c.title, c.slug
    `, [academy]);
    return { drafts, courses };
  });
}

export function readDraft(db, user, slug, lessonId, revision) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await authorAcademy(tx, slug);
    return draftAssets(tx, academy, lessonId, revision);
  });
}

export function previewUpload(db, user, slug, lessonId, revision) {
  return staffRequest(db, user, slug, authorRoles, (tx, academy) => draftAssets(tx, academy, lessonId, revision));
}

async function draftAssets(tx, academy, lessonId, revision) {
  const lesson = await first(tx, `
    SELECT lesson_id, revision, digest, title, language, youtube_id, duration_s, summary, published_at
    FROM public.lesson_revisions WHERE academy_id = $1 AND lesson_id = $2 AND revision = $3
  `, [academy, lessonId, revision]);
  if (!lesson) throw unavailable();
  return lessonAssets(tx, academy, lesson);
}

const progressFields = `
  resume_s, event_time, (SELECT COALESCE(jsonb_agg(jsonb_build_array(lower(span), upper(span)) ORDER BY lower(span)), '[]')
    FROM unnest(watched) AS span) AS watched_intervals
`;

async function readProgress(tx, academy, lesson) {
  return await first(tx, `
    SELECT ${progressFields} FROM public.progress
    WHERE academy_id = $1 AND user_id = auth.uid() AND lesson_id = $2 AND media_epoch = $3
  `, [academy, lesson.lesson_id, lesson.media_epoch]) ?? null;
}

export function readLesson(db, user, slug, courseSlug, lessonId, kind = 'course') {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const course = await getCourse(tx, academy, { slug: courseSlug, kind });
    const lesson = await liveLesson(tx, academy, course, lessonId);
    const assets = await lessonAssets(tx, academy, lesson);
    const progress = await readProgress(tx, academy, lesson);
    if (progress) progress.resume_s = Math.min(progress.resume_s, lesson.duration_s);
    const previous = !progress && await first(tx, `
      SELECT 1 FROM public.progress WHERE academy_id = $1 AND user_id = auth.uid() AND lesson_id = $2 LIMIT 1
    `, [academy, lessonId]);
    return { ...assets, progress, notice: previous ? { kind: 'video-changed' } : null };
  });
}

export function saveProgress(db, user, slug, courseSlug, lessonId, event, kind = 'course') {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const course = await getCourse(tx, academy, { slug: courseSlug, kind });
    // Share the lesson row lock used by import and publication. The write remains under learner RLS.
    await tx.exec('SET LOCAL ROLE service_role');
    await tx.query('SELECT id FROM public.lessons WHERE academy_id = $1 AND id = $2 FOR SHARE', [academy, lessonId]);
    await tx.exec('SET LOCAL ROLE authenticated');
    const lesson = await liveLesson(tx, academy, course, lessonId);
    const allowed = await first(tx, 'SELECT edumentor_private.enrolled_in($1, $2, $3) AS allowed',
      [academy, course.id, course.revision]);
    if (!allowed.allowed) throw unavailable();
    if (event.media_epoch === undefined ? event.lesson_revision !== lesson.revision : event.media_epoch !== lesson.media_epoch) {
      throw conflict('The lesson video has changed.');
    }
    const media = await first(tx,
      'SELECT duration_s FROM public.lesson_media WHERE academy_id = $1 AND lesson_id = $2 AND epoch = $3',
      [academy, lessonId, lesson.media_epoch]);
    if (!media) throw unavailable();
    if (event.resume_s > media.duration_s || event.end_s > media.duration_s) {
      throw new RequestError(422, { error: 'Progress is outside the lesson duration.' });
    }
    const clock = await first(tx, `
      SELECT $1::timestamptz > transaction_timestamp() + interval '5 minutes' AS too_far_ahead
    `, [event.event_time]);
    if (clock.too_far_ahead) {
      throw new RequestError(422, { error: 'Progress event time is more than five minutes ahead of the server.' });
    }
    const progress = await first(tx, `
      INSERT INTO public.progress (academy_id, user_id, lesson_id, media_epoch, resume_s, watched, event_time)
      VALUES ($1, auth.uid(), $2, $3, $4,
        CASE WHEN $6::numeric IS NULL THEN '{}'::nummultirange ELSE nummultirange(numrange($6, $7, '[)')) END, $5)
      ON CONFLICT (academy_id, user_id, lesson_id, media_epoch) DO UPDATE SET
        watched = EXCLUDED.watched, resume_s = EXCLUDED.resume_s, event_time = EXCLUDED.event_time
      RETURNING ${progressFields}
    `, [academy, lessonId, lesson.media_epoch, event.resume_s, event.event_time, event.start_s ?? null, event.end_s ?? null]);
    return { ...progress, revision: lesson.revision };
  }).catch((error) => {
    if (error.code === '42501') throw unavailable();
    throw error;
  });
}
