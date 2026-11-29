import { scopedRequest } from '../db/database.js';
import { canonicalJson, sha256 } from './bundles.js';
import { validatePackage } from './insightforge-package.js';
import { ownQuizSummary, storeQuiz, viewerQuiz } from './insightforge-quiz.js';
import { academyId, conflict, first, lockLesson, RequestError, staffRequest, storeBundle, unavailable } from './library.js';

export function stagePackage(db, user, slug, readUpload) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const { body, bytes } = readUpload();
    const parsed = validatePackage(body, bytes);
    const { manifest, uploadDigest, document, assets, warnings, cues, chapters, quiz } = parsed;
    const lesson = manifest.lesson_id;
    await lockLesson(tx, academy, lesson);
    const existing = await first(tx, `
      SELECT r.revision FROM public.lesson_revisions r
      JOIN public.lesson_packages p USING (academy_id, lesson_id, revision)
      WHERE r.academy_id = $1 AND r.lesson_id = $2 AND r.upload_digest = $3
    `, [academy, lesson, uploadDigest]);
    let revision = existing?.revision;
    if (!existing) {
      const latest = await first(tx, `
        SELECT COALESCE(MAX(revision), 0) AS revision FROM public.lesson_revisions
        WHERE academy_id = $1 AND lesson_id = $2
      `, [academy, lesson]);
      if (latest.revision >= 2147483647) throw conflict('This lesson has reached the revision limit.');
      revision = latest.revision + 1;
      const digest = sha256(canonicalJson({ uploadDigest, revision }));
      await storeBundle(tx, academy, { ...parsed, manifest: { ...manifest, revision }, digest }, uploadDigest);
      await tx.query(`
        INSERT INTO public.lesson_packages (academy_id, lesson_id, revision, document)
        VALUES ($1, $2, $3, $4)
      `, [academy, lesson, revision, JSON.stringify(document)]);
      if (quiz) await storeQuiz(tx, [academy, lesson, revision], quiz);
      const rows = JSON.stringify(assets);
      await tx.query(`
        INSERT INTO public.package_assets (academy_id, sha256, content_type, size_bytes)
        SELECT $1, sha256, content_type, bytes
        FROM jsonb_to_recordset($2) AS asset(sha256 text, content_type text, bytes integer)
        ORDER BY sha256
        ON CONFLICT DO NOTHING
      `, [academy, rows]);
      const mismatch = await first(tx, `
        SELECT 1 FROM jsonb_to_recordset($2) AS manifest(sha256 text, content_type text, bytes integer)
        JOIN public.package_assets asset USING (sha256)
        WHERE asset.academy_id = $1
          AND (asset.content_type, asset.size_bytes) <> (manifest.content_type, manifest.bytes)
        LIMIT 1
      `, [academy, rows]);
      if (mismatch) throw conflict('An asset is already declared with different metadata.');
      await tx.query(`
        INSERT INTO public.lesson_package_assets (academy_id, lesson_id, revision, sha256)
        SELECT $1, $2, $3, value->>'sha256' FROM jsonb_array_elements($4) AS value
      `, [academy, lesson, revision, rows]);
    }
    const { rows } = await tx.query(`
      SELECT ref.sha256 FROM public.lesson_package_assets ref
      JOIN public.package_assets asset USING (academy_id, sha256)
      WHERE (ref.academy_id, ref.lesson_id, ref.revision) = ($1, $2, $3) AND asset.bytes IS NULL
      ORDER BY ref.sha256
    `, [academy, lesson, revision]);
    return { status: existing ? 200 : 201, body: {
      lesson_id: lesson, revision, missing_assets: rows.map((row) => row.sha256), warnings,
      cue_count: cues.length, section_count: chapters.length,
      still_count: assets.filter((asset) => asset.role === 'still').length,
      quiz: quiz ? { practice_count: quiz.practice.length, graded_count: quiz.graded.length } : null,
    } };
  });
}

function matchesType(contentType, bytes) {
  switch (contentType) {
    case 'image/jpeg':
      return bytes.length >= 5 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
        && bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]));
    case 'image/png':
      return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        && bytes.toString('ascii', 12, 16) === 'IHDR';
    case 'image/webp':
      return bytes.length >= 21 && bytes.toString('ascii', 0, 4) === 'RIFF'
        && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('ascii', 8, 12) === 'WEBP'
        && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16));
    case 'audio/mpeg': {
      let start = 0;
      if (bytes.length >= 10 && bytes.toString('ascii', 0, 3) === 'ID3') {
        const size = bytes.subarray(6, 10);
        if (size.some((byte) => byte > 127)) return false;
        start = 10 + size.reduce((total, byte) => total * 128 + byte, 0) + (bytes[5] & 0x10 ? 10 : 0);
      }
      return bytes.length > start + 4 && bytes[start] === 0xff && (bytes[start + 1] & 0xe6) === 0xe2
        && (bytes[start + 1] & 0x18) !== 0x08 && (bytes[start + 2] & 0xf0) !== 0xf0
        && (bytes[start + 2] & 0x0c) !== 0x0c;
    }
    default:
      return false;
  }
}

export function storePackageAsset(db, user, slug, hash, contentType, readBytes) {
  return staffRequest(db, user, slug, ['admin'], async (tx, academy) => {
    const entry = await first(tx, `
      SELECT content_type, size_bytes FROM public.package_assets WHERE academy_id = $1 AND sha256 = $2
    `, [academy, hash]);
    if (!entry) throw unavailable();
    if (contentType !== entry.content_type) {
      throw new RequestError(415, { error: 'Content-Type must match the asset manifest.' });
    }
    const bytes = readBytes();
    if (bytes.length !== entry.size_bytes || sha256(bytes) !== hash || !matchesType(contentType, bytes)) {
      throw new RequestError(422, { error: 'Asset bytes must match the declared size, digest and format.' });
    }
    await tx.query(`
      UPDATE public.package_assets SET bytes = $3
      WHERE academy_id = $1 AND sha256 = $2 AND bytes IS NULL
    `, [academy, hash, bytes]);
  });
}

export function readPackageAsset(db, user, slug, hash) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const asset = await first(tx, `
      SELECT content_type, bytes FROM public.package_assets WHERE academy_id = $1 AND sha256 = $2
    `, [academy, hash]);
    if (!asset) throw unavailable();
    return asset;
  });
}

const livePackages = `
  FROM public.lesson_packages p
  JOIN public.lessons l ON (l.academy_id, l.id, l.current_revision) = (p.academy_id, p.lesson_id, p.revision)
  JOIN public.lesson_revisions r ON (r.academy_id, r.lesson_id, r.revision) = (p.academy_id, p.lesson_id, p.revision)
`;

const liveFilter = 'WHERE p.academy_id = $1 AND r.published_at IS NOT NULL';

export function listPackages(db, user, slug) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const { rows } = await tx.query(`
      SELECT p.lesson_id, p.revision, r.title, r.youtube_id, r.duration_s, p.document->>'channel' AS channel,
        CASE WHEN q.revision IS NOT NULL THEN jsonb_build_object(
          'graded_count', jsonb_array_length(q.graded), 'pass_percent', q.pass_percent,
          'best', result.best, 'attempts', COALESCE(result.attempts, 0)
        ) END AS quiz
      ${livePackages}
      LEFT JOIN public.lesson_quizzes q ON (q.academy_id, q.lesson_id, q.revision) =
        (p.academy_id, p.lesson_id, p.revision)
      ${ownQuizSummary} ${liveFilter} ORDER BY r.title, p.lesson_id
    `, [academy]);
    return rows;
  });
}

export function viewPackage(db, user, slug, lesson, revision) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, slug);
    const result = revision === undefined
      ? await first(tx, `SELECT p.document, p.revision ${livePackages} ${liveFilter} AND p.lesson_id = $2`, [academy, lesson])
      : await first(tx, `
          SELECT document, revision FROM public.lesson_packages
          WHERE (academy_id, lesson_id, revision) = ($1, $2, $3)
            AND academy_id IN (SELECT edumentor_private.author_academies())
        `, [academy, lesson, revision]);
    if (!result) throw unavailable();
    const { name: academy_name } = await first(tx, 'SELECT name FROM public.academies WHERE id = $1', [academy]);
    // The viewer draws the same toolbar as the site, which depends only on the person's roles here.
    const membership = await first(tx, `
      SELECT roles FROM public.memberships WHERE academy_id = $1 AND user_id = $2 AND status = 'active'
    `, [academy, user]);
    const library_url = '/a/' + slug;
    const discussion = await first(tx, `
      SELECT id FROM public.forum_topics WHERE academy_id = $1 AND lesson_id = $2
      ORDER BY created_at DESC, id DESC LIMIT 1
    `, [academy, lesson]);
    const quiz = await viewerQuiz(tx, [academy, lesson, result.revision], revision !== undefined);
    if (quiz) quiz.storage_key = sha256(canonicalJson([user, academy, lesson, result.revision, revision !== undefined]));
    return { ...result.document, quiz,
      quiz_base: quiz && revision === undefined ? '/api/a/' + slug + '/lessons/' + lesson + '/quiz' : null,
      nav: { library_url, badges_url: library_url + '/badges', academy_name, roles: membership?.roles ?? [],
        discussion_url: discussion ? library_url + '/community/' + discussion.id : null },
    };
  });
}
