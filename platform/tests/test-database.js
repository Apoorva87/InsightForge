import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { migrate } from '../db/database.js';
import { openPostgres } from '../db/postgres.js';
import { readLocalSettings } from '../local/settings.js';

export const usePostgres = process.env.EDUMENTOR_TEST_POSTGRES === '1';

export async function openTestDatabase({ through } = {}) {
  if (!usePostgres) {
    const db = new PGlite();
    await migrate(db, { through });
    return db;
  }
  const { databaseUrl } = readLocalSettings(process.env);
  const control = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  const name = 'edumentor_test_' + randomBytes(8).toString('hex');
  const url = new URL(databaseUrl);
  url.pathname = '/' + name;
  let created = false;
  try {
    await control.query('CREATE DATABASE ' + name);
    created = true;
    const db = await openPostgres(url.href, { through });
    const close = db.close;
    db.close = async () => {
      try {
        await close();
        await control.query('DROP DATABASE ' + name);
      } finally {
        await control.end();
      }
    };
    return db;
  } catch (error) {
    if (created) await control.query('DROP DATABASE ' + name);
    await control.end();
    throw error;
  }
}
