import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
    CREATE ROLE authenticated NOLOGIN NOBYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT (current_setting('request.jwt.claims', true)::jsonb->>'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE protected (user_id uuid PRIMARY KEY);
    INSERT INTO protected VALUES ('11111111-1111-4111-8111-111111111111');
    ALTER TABLE protected ENABLE ROW LEVEL SECURITY;
    CREATE POLICY owned ON protected FOR SELECT TO authenticated USING (user_id = auth.uid());
    GRANT SELECT ON protected TO authenticated;
  `);
  for (const [sub, expected] of [
    ['11111111-1111-4111-8111-111111111111', 1],
    ['22222222-2222-4222-8222-222222222222', 0],
  ]) {
    await db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({sub})]);
      const { rows: [row] } = await tx.query('SELECT current_user AS role, auth.uid() AS uid, (SELECT count(*)::int FROM protected) AS visible');
      assert.deepEqual(row, { role: 'authenticated', uid: sub, visible: expected });
      console.log(`authenticated ${sub}: ${row.visible} visible rows`);
    });
  }
  const { rows: [row] } = await db.query("SELECT current_user AS role, nullif(current_setting('request.jwt.claims', true), '') IS NULL AS claims_reset");
  assert.notEqual(row.role, 'authenticated');
  assert.equal(row.claims_reset, true);
  console.log('Role and claims reset after transaction.');
} finally {
  await db.close();
}
