import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migrations = ['001-foundation.sql', '002-progress-receipt.sql', '003-lesson-import-time.sql',
  '004-oauth-identities.sql', '005-upload-digest.sql', '006-grants-live-lessons.sql', '007-local-invitations.sql',
  '008-cue-read-plan.sql', '009-insightforge-packages.sql', '010-insightforge-quiz.sql',
  '011-members.sql', '012-insightforge-community.sql', '013-graded-quiz-digest.sql', '014-lesson-studio.sql'];

export async function migrate(db, { postgres = false, through = migrations.at(-1) } = {}) {
  return db.transaction(async (tx) => {
    if (postgres) await tx.exec('SELECT pg_advisory_xact_lock(2238451762)');
    await tx.exec(`
      CREATE SCHEMA IF NOT EXISTS edumentor_local;
      CREATE TABLE IF NOT EXISTS edumentor_local.migrations (name text PRIMARY KEY);
    `);
    const { rows } = await tx.query('SELECT name FROM edumentor_local.migrations');
    const applied = new Set(rows.map(({ name }) => name));
    const last = migrations.indexOf(through);
    if (last < 0) throw new Error(`Unknown migration: ${through}`);
    const pending = migrations.slice(0, last + 1).filter((name) => !applied.has(name));
    if (!applied.has(migrations[0])) {
      await tx.exec(await readFile(new URL('./local-auth.sql', import.meta.url), 'utf8'));
    }
    for (const name of pending) {
      await tx.exec(await readFile(new URL(name, import.meta.url), 'utf8'));
      await tx.query('INSERT INTO edumentor_local.migrations VALUES ($1)', [name]);
    }
    return pending.length > 0;
  });
}

export async function openDatabase(directory) {
  const db = new PGlite(directory);
  try {
    await migrate(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function scopedRequest(db, userId, operation) {
  return db.transaction(async (tx) => {
    await tx.exec(userId ? 'SET LOCAL ROLE authenticated' : 'SET LOCAL ROLE anon');
    await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(userId ? { sub: userId, role: 'authenticated' } : { role: 'anon' }),
    ]);
    return operation(tx);
  });
}
