import { pathToFileURL } from 'node:url';
import { openDatabase } from '../db/database.js';

export async function verifyCatalog(db) {
  const { rows } = await db.query(`
    SELECT c.relname AS name, c.relkind AS kind, c.relrowsecurity AS rls,
      EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'academy_id'
        AND a.attnotnull AND NOT a.attisdropped) AS academy_id,
      EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid
        AND (0 = ANY(p.polroles) OR 'authenticated'::regrole::oid = ANY(p.polroles))) AS policy,
      has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS authenticated_access,
      has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') AS anonymous_access
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY c.relname
  `);
  // Academies are tenant roots. User names are scoped through academy memberships.
  const tenantRoots = new Set(['academies', 'users']);
  const failures = rows.flatMap((row) => {
    const missing = [];
    if (row.kind !== 'r' && row.kind !== 'p') missing.push('table with RLS support');
    if (!row.academy_id && !tenantRoots.has(row.name)) missing.push('NOT NULL academy_id');
    if (!row.rls) missing.push('enabled RLS');
    if (row.name === 'lesson_quiz_keys') {
      if (row.authenticated_access || row.anonymous_access) missing.push('private access');
    } else if (!row.policy) missing.push('authenticated policy');
    return missing.length ? [row.name + ' missing ' + missing.join(', ')] : [];
  });
  if (!rows.length || failures.length) throw new Error('Catalog check failed: ' + (failures.join('; ') || 'no public tables'));
  const { rows: exposed } = await db.query(`
    SELECT p.proname AS name
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'edumentor_private'
      AND (
        EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
          WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
        OR (p.proname IN ('course_audience', 'reportable_courses', 'learner_lesson_status', 'assign_media_epoch',
          'graded_quiz_digest')
          AND has_function_privilege('authenticated', p.oid, 'EXECUTE'))
        OR (p.proname IN ('author_academies', 'studyable_lesson_revisions')
          AND has_function_privilege('anon', p.oid, 'EXECUTE'))
      )
  `);
  if (exposed.length) throw new Error('Catalog check failed: exposed function ' + exposed.map(({ name }) => name).join(', '));
  return rows.map(({ name }) => name);
}

export async function addCanary(db) {
  await db.exec(`
    CREATE TABLE public.catalog_canary (academy_id uuid NOT NULL);
    ALTER TABLE public.catalog_canary ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.catalog_canary TO authenticated;
  `);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const db = await openDatabase();
  try {
    if (process.argv.includes('--canary')) await addCanary(db);
    console.log('Catalog passed: ' + (await verifyCatalog(db)).join(', '));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await db.exec('DROP TABLE IF EXISTS public.catalog_canary');
    await db.close();
  }
}
