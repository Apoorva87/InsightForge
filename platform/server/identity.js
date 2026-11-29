import { randomUUID } from 'node:crypto';
import { User } from '../fixtures/data.js';
import { RequestError, conflict, first, staffRequest, unavailable } from './library.js';

export const googleIssuer = 'https://accounts.google.com';

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email) ? email : null;
}

export async function ensureIdentityMode(db, mode) {
  await db.transaction(async (tx) => {
    await tx.exec('LOCK TABLE edumentor_local.identity_mode IN SHARE ROW EXCLUSIVE MODE');
    const existing = await first(tx, 'SELECT mode FROM edumentor_local.identity_mode');
    if (existing?.mode === mode) return;
    if (existing) throw new Error('This database was initialized for ' + existing.mode + ' identities.');
    const history = await first(tx, `
      SELECT EXISTS (SELECT 1 FROM public.users WHERE id = ANY($1::uuid[]))
        OR EXISTS (SELECT 1 FROM edumentor_local.oauth_identities WHERE issuer <> $2) AS fixtures,
        EXISTS (SELECT 1 FROM edumentor_local.oauth_identities WHERE issuer = $2) AS google
    `, [Object.values(User), googleIssuer]);
    if ((mode === 'google' && history.fixtures) || (mode === 'fixtures' && history.google)) {
      throw new Error('The existing database contains identities from a different sign-in mode.');
    }
    await tx.query('INSERT INTO edumentor_local.identity_mode (mode) VALUES ($1)', [mode]);
  });
}

export async function seedFixtureIdentities(db, issuer) {
  await db.transaction(async (tx) => {
    for (const [subject, user] of Object.entries(User)) {
      await tx.query(`
        INSERT INTO edumentor_local.oauth_identities (issuer, subject, user_id)
        SELECT $1, $2, id FROM public.users WHERE id = $3
        ON CONFLICT (user_id) DO NOTHING
      `, [issuer, subject, user]);
    }
    const { rows } = await tx.query(
      'SELECT user_id FROM edumentor_local.oauth_identities WHERE issuer = $1 AND user_id = ANY($2::uuid[])',
      [issuer, Object.values(User)]);
    if (rows.length !== Object.keys(User).length) throw new Error('Fixture identities require the original fixture sign-in origin.');
  });
}

export function resolveIdentity(db, issuer, subject, name) {
  const displayName = typeof name === 'string' ? [...name.trim().replaceAll('\0', '')].slice(0, 120).join('') : '';
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [issuer, subject]);
    const existing = await first(tx,
      'SELECT user_id FROM edumentor_local.oauth_identities WHERE issuer = $1 AND subject = $2', [issuer, subject]);
    const id = existing?.user_id ?? randomUUID();
    await tx.query(`
      INSERT INTO public.users (id, display_name) VALUES ($1, $2)
      ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name
    `, [id, displayName || 'Member']);
    if (!existing) {
      await tx.query('INSERT INTO edumentor_local.oauth_identities (issuer, subject, user_id) VALUES ($1, $2, $3)',
        [issuer, subject, id]);
    }
    return id;
  });
}

const pending = 'i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > transaction_timestamp()';
const invitationFields = 'i.id, a.slug AS academy, a.name, i.roles, i.expires_at';

export async function pendingInvitations(db, { issuer, email }) {
  const { rows } = await db.query(`
    SELECT ${invitationFields}
    FROM edumentor_local.invitations i JOIN public.academies a ON a.id = i.academy_id
    WHERE i.issuer = $1 AND i.email = $2 AND ${pending}
    ORDER BY a.name, i.id
  `, [issuer, email]);
  return rows;
}

export function acceptInvitation(db, identity, id) {
  const { user, issuer, email } = identity;
  return db.transaction(async (tx) => {
    const key = [id, issuer, email];
    const academy = await first(tx, `
      SELECT a.id FROM public.academies a JOIN edumentor_local.invitations i ON i.academy_id = a.id
      WHERE i.id = $1 AND i.issuer = $2 AND i.email = $3
    `, key);
    if (!academy) throw unavailable();
    const member = await first(tx, `
      SELECT status FROM public.memberships WHERE academy_id = $1 AND user_id = $2 FOR NO KEY UPDATE
    `, [academy.id, user]);
    await tx.query('SELECT id FROM public.academies WHERE id = $1 FOR NO KEY UPDATE', [academy.id]);
    const invitation = await first(tx, `
      SELECT ${invitationFields}, i.academy_id, i.accepted_by, ${pending} AS pending
      FROM edumentor_local.invitations i JOIN public.academies a ON a.id = i.academy_id
      WHERE i.id = $1 AND i.issuer = $2 AND i.email = $3 FOR UPDATE OF i
    `, key);
    if (member?.status === 'revoked') throw unavailable();
    if (invitation.accepted_by === user && member?.status === 'active') return { academy: invitation.academy };
    if (!invitation.pending) throw unavailable();
    const accepted = await first(tx, `
      INSERT INTO public.memberships (academy_id, user_id, roles, status) VALUES ($1, $2, $3, 'active')
      ON CONFLICT (academy_id, user_id) DO UPDATE SET
        roles = ARRAY(SELECT DISTINCT role FROM unnest(memberships.roles || EXCLUDED.roles) AS role ORDER BY role)
      WHERE memberships.status = 'active'
      RETURNING user_id
    `, [invitation.academy_id, user, invitation.roles]);
    if (!accepted) throw unavailable();
    await tx.query(
      'UPDATE edumentor_local.invitations SET accepted_by = $2, accepted_at = transaction_timestamp() WHERE id = $1',
      [id, user]);
    return { academy: invitation.academy };
  });
}

async function issueInvitation(tx, academy, issuer, email, roles, actor) {
  const existing = await first(tx, `
    SELECT i.id, i.roles, i.expires_at FROM edumentor_local.invitations i
    WHERE i.academy_id = $1 AND i.issuer = $2 AND i.email = $3 AND ${pending}
  `, [academy, issuer, email]);
  if (existing) {
    if (existing.roles.length !== roles.length || existing.roles.some((role) => !roles.includes(role))) {
      throw conflict('There is already a pending invitation for this address.');
    }
    return existing;
  }
  return first(tx, `
    INSERT INTO edumentor_local.invitations (academy_id, issuer, email, roles, invited_by)
    VALUES ($1, $2, $3, $4, $5) RETURNING id, roles, expires_at
  `, [academy, issuer, email, roles, actor]);
}

export function inviteMember(db, identity, academySlug, readBody) {
  return staffRequest(db, identity.user, academySlug, ['admin'], async (tx, academy) => {
    const { email: address, roles } = readBody();
    const email = normalizeEmail(address);
    const fields = {};
    if (!email || (identity.issuer !== googleIssuer && !email.endsWith('.test'))) fields.email = 'Enter a valid address for this sign-in provider.';
    if (!Array.isArray(roles) || !roles.length || roles.length > 4
      || roles.some((role) => !['admin', 'publisher', 'educator', 'learner'].includes(role))) {
      fields.roles = 'Choose at least one academy role.';
    }
    if (Object.keys(fields).length) throw new RequestError(422, { error: 'Invalid invitation.', fields });
    // Keep academy-scoped authorization in staffRequest. Invite data itself is private to the API owner.
    await tx.exec('RESET ROLE');
    await tx.query('SELECT id FROM public.academies WHERE id = $1 FOR NO KEY UPDATE', [academy]);
    return issueInvitation(tx, academy, identity.issuer, email, [...new Set(roles)].sort(), identity.user);
  });
}

export async function inviteFirstAdmin(db, address) {
  const email = normalizeEmail(address);
  if (!email) throw new Error('Enter a valid email address.');
  await ensureIdentityMode(db, 'google');
  return db.transaction(async (tx) => {
    await tx.query("INSERT INTO public.academies (id, slug, name) VALUES (gen_random_uuid(), 'edumentor', 'Edumentor') ON CONFLICT (slug) DO NOTHING");
    const academy = await first(tx, "SELECT id FROM public.academies WHERE slug = 'edumentor' FOR NO KEY UPDATE");
    const activeAdmin = await first(tx, `
      SELECT 1 FROM public.memberships WHERE academy_id = $1 AND status = 'active' AND 'admin' = ANY(roles)
    `, [academy.id]);
    if (activeAdmin) throw new Error('Edumentor already has an active admin.');
    const other = await first(tx, `
      SELECT 1 FROM edumentor_local.invitations i
      WHERE i.academy_id = $1 AND i.email <> $2 AND i.invited_by IS NULL AND ${pending}
    `, [academy.id, email]);
    if (other) throw new Error('A first-admin invitation is already pending.');
    return issueInvitation(tx, academy.id, googleIssuer, email, ['admin'], null);
  });
}
