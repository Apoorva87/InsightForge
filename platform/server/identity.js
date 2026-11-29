import { randomUUID } from 'node:crypto';
import { scopedRequest } from '../db/database.js';
import { User } from '../fixtures/data.js';
import { RequestError, academyId, conflict, first, staffRequest, unavailable } from './library.js';

export const googleIssuer = 'https://accounts.google.com';
const academyRoles = ['admin', 'publisher', 'educator', 'learner'];

function validRoles(roles) {
  return Array.isArray(roles) && roles.length > 0 && roles.length <= academyRoles.length
    && roles.every((role) => academyRoles.includes(role));
}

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

export function resolveIdentity(db, issuer, subject, name, verifiedEmail) {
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
      await tx.query(`
        INSERT INTO edumentor_local.oauth_identities (issuer, subject, user_id, verified_email)
        VALUES ($1, $2, $3, $4)
      `, [issuer, subject, id, verifiedEmail ?? null]);
    } else if (verifiedEmail) {
      await tx.query(`
        UPDATE edumentor_local.oauth_identities SET verified_email = $3
        WHERE issuer = $1 AND subject = $2 AND verified_email IS DISTINCT FROM $3
      `, [issuer, subject, verifiedEmail]);
    }
    return id;
  });
}

const pending = 'i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > transaction_timestamp()';
const invitationFields = 'i.id, a.slug AS academy, a.name, i.roles, i.expires_at';

async function lockMemberships(tx, academy) {
  // Serialize member and invitation writes before locking any individual membership.
  // The academy row protects group and visibility writes, which can take membership locks.
  await tx.query('SELECT pg_advisory_xact_lock(1380273477, hashtext($1::text))', [academy]);
}

function adminMemberWrite(db, user, academySlug, operation) {
  return scopedRequest(db, user, async (tx) => {
    const academy = await academyId(tx, academySlug);
    await tx.exec('SET LOCAL ROLE service_role');
    await lockMemberships(tx, academy);
    const actor = await first(tx, `
      SELECT user_id FROM public.memberships
      WHERE academy_id = $1 AND user_id = auth.uid() AND status = 'active' AND 'admin' = ANY(roles)
      FOR SHARE
    `, [academy]);
    if (!actor) throw unavailable();
    await tx.exec('RESET ROLE');
    return operation(tx, academy);
  });
}

export function listMembers(db, user, academySlug) {
  return staffRequest(db, user, academySlug, ['admin'], async (tx, academy) => {
    await tx.exec('RESET ROLE');
    const { rows: members } = await tx.query(`
      SELECT m.user_id, u.display_name, o.verified_email AS email, m.roles, (m.user_id = $2) AS self
      FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      LEFT JOIN edumentor_local.oauth_identities o ON o.user_id = m.user_id
      WHERE m.academy_id = $1 AND m.status = 'active'
      ORDER BY lower(u.display_name), m.user_id
    `, [academy, user]);
    const { rows: invitations } = await tx.query(`
      SELECT i.id, i.email, i.roles, i.expires_at FROM edumentor_local.invitations i
      WHERE i.academy_id = $1 AND ${pending}
      ORDER BY lower(i.email), i.id
    `, [academy]);
    return { members, invitations };
  });
}

async function activeMember(tx, academy, target) {
  const member = await first(tx, `
    SELECT user_id, roles FROM public.memberships
    WHERE academy_id = $1 AND user_id = $2 AND status = 'active'
    FOR NO KEY UPDATE
  `, [academy, target]);
  if (!member) throw unavailable();
  return member;
}

async function requireAnotherAdmin(tx, academy, member) {
  if (!member.roles.includes('admin')) return;
  const other = await first(tx, `
    SELECT 1 FROM public.memberships
    WHERE academy_id = $1 AND user_id <> $2 AND status = 'active' AND 'admin' = ANY(roles)
  `, [academy, member.user_id]);
  if (!other) throw conflict('Keep at least one active admin in this academy.');
}

export function changeMemberRoles(db, user, academySlug, target, readBody) {
  return adminMemberWrite(db, user, academySlug, async (tx, academy) => {
    const member = await activeMember(tx, academy, target);
    const { roles } = readBody();
    if (!validRoles(roles)) {
      throw new RequestError(422, { error: 'Invalid membership.', fields: { roles: 'Choose at least one academy role.' } });
    }
    if (!roles.includes('admin')) await requireAnotherAdmin(tx, academy, member);
    return first(tx, `
      UPDATE public.memberships SET roles = $3
      WHERE academy_id = $1 AND user_id = $2 RETURNING user_id, roles
    `, [academy, target, [...new Set(roles)].sort()]);
  });
}

export function removeMember(db, user, academySlug, target) {
  return adminMemberWrite(db, user, academySlug, async (tx, academy) => {
    const member = await activeMember(tx, academy, target);
    await requireAnotherAdmin(tx, academy, member);
    await tx.query(`
      UPDATE public.memberships SET status = 'revoked' WHERE academy_id = $1 AND user_id = $2
    `, [academy, target]);
  });
}

export function revokeInvitation(db, user, academySlug, id) {
  return adminMemberWrite(db, user, academySlug, async (tx, academy) => {
    const invitation = await first(tx, `
      UPDATE edumentor_local.invitations i SET revoked_at = transaction_timestamp()
      WHERE i.academy_id = $1 AND i.id = $2 AND ${pending} RETURNING i.id
    `, [academy, id]);
    if (!invitation) throw unavailable();
  });
}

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
    await lockMemberships(tx, academy.id);
    const member = await first(tx, `
      SELECT status FROM public.memberships WHERE academy_id = $1 AND user_id = $2 FOR NO KEY UPDATE
    `, [academy.id, user]);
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
  return adminMemberWrite(db, identity.user, academySlug, async (tx, academy) => {
    const { email: address, roles } = readBody();
    const email = normalizeEmail(address);
    const fields = {};
    if (!email || (identity.issuer !== googleIssuer && !email.endsWith('.test'))) fields.email = 'Enter a valid address for this sign-in provider.';
    if (!validRoles(roles)) fields.roles = 'Choose at least one academy role.';
    if (Object.keys(fields).length) throw new RequestError(422, { error: 'Invalid invitation.', fields });
    return issueInvitation(tx, academy, identity.issuer, email, [...new Set(roles)].sort(), identity.user);
  });
}

export async function inviteFirstAdmin(db, address) {
  const email = normalizeEmail(address);
  if (!email) throw new Error('Enter a valid email address.');
  await ensureIdentityMode(db, 'google');
  return db.transaction(async (tx) => {
    await tx.query("INSERT INTO public.academies (id, slug, name) VALUES (gen_random_uuid(), 'edumentor', 'Edumentor') ON CONFLICT (slug) DO NOTHING");
    const academy = await first(tx, "SELECT id FROM public.academies WHERE slug = 'edumentor'");
    await lockMemberships(tx, academy.id);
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
