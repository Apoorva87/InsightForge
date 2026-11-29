import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError, keys, paths, problemOf, StaleResponseError, write } from '../api/client';
import type { Invitation, Member, MembersIndex } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useCrumbs } from '../app/AcademyShell';
import { useApp } from '../app/AppContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { joinNames } from '../lib/authoring';
import { isAdmin, ROLES, roleLabel, type RoleId } from '../lib/roles';
import { UnavailablePage } from './UnavailablePage';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 24 * 60 * 60 * 1000;

const nameOf = (m: Member) => m.display_name ?? m.email ?? 'Someone without a name yet';
const lower = (roles: readonly string[]) => roleLabel(roles).toLowerCase();

function expiresIn(iso: string, now = Date.now()): string {
  const days = Math.ceil((Date.parse(iso) - now) / DAY);
  if (Number.isNaN(days)) return '';
  if (days <= 0) return 'today';
  return days === 1 ? 'in 1 day' : `in ${days} days`;
}

type Edit = { member: Member; roles: string[] } | null;
type Removal = Member | null;

/**
 * /a/:academy/members (M3 slice 2; mockup "people"): an academy admin invites people, changes roles, removes members
 * and revokes invitations. The server is the authority on every rule; the page explains them before asking it.
 * An academy keeps at least one active admin (builder: 409).
 */
export function MembersPage() {
  const { academy: slug = '' } = useParams();
  const { scope, session, refreshSession } = useApp();
  const navigate = useNavigate();
  const academy = session.status === 'ok' ? session.academies.find((a) => a.slug === slug) ?? null : null;
  const [token, setToken] = useState(0);
  const query = useScopedQuery<MembersIndex>(scope, academy && isAdmin(academy.roles) ? keys.members(slug) : null, paths.members(slug), token);
  // The last good list, kept while a reload runs so the page doesn't flash; tagged with its academy.
  const [loaded, setLoaded] = useState<{ slug: string; data: MembersIndex } | null>(null);
  const [status, setStatus] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<RoleId>('learner');
  const [inviteErrors, setInviteErrors] = useState<{ email?: string; roles?: string; form?: string }>({});
  const [inviting, setInviting] = useState(false);
  const [edit, setEdit] = useState<Edit>(null);
  const [removal, setRemoval] = useState<Removal>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string[] | null>(null);
  const [rowError, setRowError] = useState('');
  const formId = useId();
  useCrumbs({});

  useEffect(() => {
    document.title = `Members · ${academy?.name ?? 'InsightForge'}`;
  }, [academy?.name]);
  useEffect(() => {
    if (query.status === 'ok') setLoaded({ slug, data: query.data });
  }, [query, slug]);
  const data = loaded?.slug === slug ? loaded.data : null;

  if (!academy || !isAdmin(academy.roles)) return <UnavailablePage homeHref={`/a/${encodeURIComponent(slug)}`} />;
  if (query.status === 'unavailable') return <UnavailablePage homeHref={`/a/${encodeURIComponent(slug)}`} />;
  if (query.status === 'error') return <main className="em-page"><p role="alert">Couldn’t load the members. Reload the page to try again.</p></main>;
  if (!data) return <main className="em-page" aria-busy="true" />;

  const { members, invitations } = data;
  const admins = members.filter((m) => m.roles.includes('admin'));
  const lastAdmin = (m: Member) => m.roles.includes('admin') && admins.length === 1;

  const reload = () => {
    scope.invalidate(keys.members(slug));
    setToken((t) => t + 1);
  };
  /** After a change to the caller's own roles, the session's roles (and so the navigation) must follow. */
  const afterSelfChange = (stillAdmin: boolean) => {
    refreshSession();
    if (!stillAdmin) navigate(`/a/${encodeURIComponent(slug)}`, { replace: true });
  };

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!EMAIL.test(address)) {
      setInviteErrors({ email: 'Enter an email address, like name@example.com.' });
      return;
    }
    setInviteErrors({});
    setInviting(true);
    setStatus('');
    try {
      await write<Invitation>(scope, slug, 'POST', paths.invitations(slug), { email: address, roles: [role] });
      setStatus(`Invitation sent to ${address} as ${lower([role])}. It works only for the account with that address.`);
      setEmail('');
      reload();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const { message, fields } = problemOf(error);
      if (fields.email || fields.roles) setInviteErrors({ email: fields.email, roles: fields.roles });
      else if (error instanceof ApiError && error.status === 404) {
        // builder: invitations need a sign-in through the academy's identity provider, not the fixture sign-in.
        setInviteErrors({ form: 'Couldn’t send the invitation. Invitations need you to be signed in through your academy’s sign-in provider.' });
      } else setInviteErrors({ form: `Couldn’t send the invitation. ${message ?? 'Check your connection and try again.'}` });
    } finally {
      setInviting(false);
    }
  };

  const saveRoles = async () => {
    if (!edit) return;
    if (!edit.roles.length) {
      setFailure(['Choose at least one role.']);
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const result = await write<{ user_id: string; roles: string[] }>(scope, slug, 'PATCH', paths.member(slug, edit.member.user_id), { roles: edit.roles });
      setEdit(null);
      setStatus(`${edit.member.self ? 'You are' : `${nameOf(edit.member)} is`} now ${lower(result.roles)} in ${academy.name}.`);
      if (edit.member.self) afterSelfChange(result.roles.includes('admin'));
      else reload();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const { message } = problemOf(error);
      setFailure([`Couldn’t change ${nameOf(edit.member)}’s roles.`, ...(message ? [message] : [])]);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removal) return;
    setBusy(true);
    setFailure(null);
    try {
      await write(scope, slug, 'DELETE', paths.member(slug, removal.user_id));
      setRemoval(null);
      setStatus(`${removal.self ? 'You left' : `Removed ${nameOf(removal)} from`} ${academy.name}.`);
      if (removal.self) afterSelfChange(false);
      else reload();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      const { message } = problemOf(error);
      setFailure([`Couldn’t remove ${nameOf(removal)}.`, ...(message ? [message] : [])]);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (invitation: Invitation) => {
    setRowError('');
    setStatus('');
    try {
      await write(scope, slug, 'DELETE', paths.invitation(slug, invitation.id));
      setStatus(`Revoked the invitation for ${invitation.email}. That address can no longer join with it.`);
      reload();
    } catch (error) {
      if (error instanceof StaleResponseError) return;
      setRowError(`Couldn’t revoke the invitation for ${invitation.email}. It may already be accepted or revoked; the list is up to date now.`);
      reload();
    }
  };

  const editRoles = edit?.roles ?? [];
  const toggle = (id: string, on: boolean) => edit && setEdit({ ...edit, roles: on ? [...editRoles, id] : editRoles.filter((r) => r !== id) });
  const memberCount = `${members.length} ${members.length === 1 ? 'member' : 'members'}`;
  const inviteCount = invitations.length ? ` · ${invitations.length} ${invitations.length === 1 ? 'invitation' : 'invitations'} pending` : '';

  return (
    <main className="em-page em-members">
      <p className="em-kicker">{academy.name} · {roleLabel(academy.roles)}</p>
      <div className="em-members-head">
        <h1 className="em-page-title">Members</h1>
        <p className="em-muted em-tnum">{memberCount}{inviteCount}</p>
      </div>
      <p className="em-status" role="status">{status}</p>

      <form className="em-card em-invite" aria-labelledby={`${formId}-title`} onSubmit={invite} noValidate>
        <h2 id={`${formId}-title`} className="em-card-title">Invite someone</h2>
        <div className="em-invite-row">
          <div className="em-field">
            <label htmlFor={`${formId}-email`}>Email address</label>
            <input id={`${formId}-email`} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!inviteErrors.email || undefined} aria-describedby={inviteErrors.email ? `${formId}-email-error` : `${formId}-hint`} />
            {inviteErrors.email && <p id={`${formId}-email-error`} className="em-field-error">{inviteErrors.email}</p>}
          </div>
          <div className="em-field">
            <label htmlFor={`${formId}-role`}>Role</label>
            <select id={`${formId}-role`} className="em-select" value={role} onChange={(e) => setRole(e.target.value as RoleId)}
              aria-invalid={!!inviteErrors.roles || undefined}>
              {[...ROLES].reverse().map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </div>
          <button type="submit" className="em-button em-button-primary" disabled={inviting}>{inviting ? 'Sending…' : 'Send invitation'}</button>
        </div>
        <p id={`${formId}-hint`} className="em-hint">{ROLES.find((r) => r.id === role)!.does} The invitation works only for the account with that address.</p>
        {inviteErrors.roles && <p className="em-field-error">{inviteErrors.roles}</p>}
        {inviteErrors.form && <p className="em-field-error" role="alert">{inviteErrors.form}</p>}
      </form>

      <table className="em-card em-members-table" aria-label="Members">
        <thead><tr><th scope="col">Name</th><th scope="col">Roles</th><th scope="col"><span className="em-sr-only">Actions</span></th></tr></thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.user_id}>
              <th scope="row">
                <span className="em-member-name">{nameOf(m)}{m.self && <span className="em-muted"> (you)</span>}</span>
                {m.email && m.display_name && <span className="em-member-email">{m.email}</span>}
              </th>
              <td>
                <span className="em-pill-row">{[...m.roles].sort((a, b) => ROLES.findIndex((r) => r.id === a) - ROLES.findIndex((r) => r.id === b))
                  .map((r) => <span key={r} className="em-pill" data-tone={r === 'admin' ? 'accent' : undefined}>{ROLES.find((x) => x.id === r)?.label ?? r}</span>)}</span>
              </td>
              <td className="em-member-actions">
                <button type="button" className="em-link-button" onClick={() => { setFailure(null); setEdit({ member: m, roles: [...m.roles] }); }}
                  aria-label={`Change roles for ${nameOf(m)}`}>Change roles</button>
                {lastAdmin(m)
                  ? <span className="em-muted em-member-note">Last admin, can’t be removed</span>
                  : <button type="button" className="em-link-button" onClick={() => { setFailure(null); setRemoval(m); }}
                    aria-label={m.self ? 'Leave this academy' : `Remove ${nameOf(m)}`}>{m.self ? 'Leave' : 'Remove'}</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <section aria-labelledby={`${formId}-pending`}>
        <h2 id={`${formId}-pending`} className="em-report-title em-members-subtitle">Pending invitations</h2>
        {rowError && <p className="em-field-error" role="alert">{rowError}</p>}
        {invitations.length === 0 ? <p className="em-muted">No invitations are waiting.</p> : (
          <table className="em-card em-members-table" aria-label="Pending invitations">
            <thead><tr><th scope="col">Email</th><th scope="col">Roles</th><th scope="col">Expires</th><th scope="col"><span className="em-sr-only">Actions</span></th></tr></thead>
            <tbody>
              {invitations.map((i) => (
                <tr key={i.id}>
                  <th scope="row" className="em-member-email-cell">{i.email}</th>
                  <td>{roleLabel(i.roles)}</td>
                  <td className="em-tnum">{expiresIn(i.expires_at)}</td>
                  <td className="em-member-actions">
                    <button type="button" className="em-link-button" onClick={() => revoke(i)} aria-label={`Revoke the invitation for ${i.email}`}>Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="em-privacy">Members of other academies can’t see anything here. Changes take effect on the member’s next request.</p>

      <ConfirmDialog open={!!edit} title={edit ? `Roles for ${nameOf(edit.member)}` : ''} action="Save roles" busy={busy} failure={failure}
        onConfirm={saveRoles} onCancel={() => { setEdit(null); setFailure(null); }}>
        {edit && (
          <fieldset className="em-fieldset">
            <legend className="em-sr-only">Roles in {academy.name}</legend>
            {ROLES.map((r) => {
              const lockedAdmin = r.id === 'admin' && lastAdmin(edit.member);
              return (
                <label key={r.id} className="em-check em-role-check">
                  <input type="checkbox" checked={editRoles.includes(r.id)} disabled={lockedAdmin}
                    onChange={(e) => toggle(r.id, e.target.checked)} aria-describedby={`${formId}-${r.id}`} />
                  <span><b>{r.label}</b> <span id={`${formId}-${r.id}`} className="em-muted">{lockedAdmin ? 'An academy needs at least one admin.' : r.does}</span></span>
                </label>
              );
            })}
            {editRoles.length === 0 && <p className="em-field-error">Choose at least one role.</p>}
            {edit.member.self && !editRoles.includes('admin') && edit.member.roles.includes('admin') && (
              <p className="em-warning">You’ll stop being an admin here, and lose this page.</p>
            )}
          </fieldset>
        )}
      </ConfirmDialog>
      <ConfirmDialog open={!!removal} title={removal ? (removal.self ? `Leave ${academy.name}?` : `Remove ${nameOf(removal)}?`) : ''}
        action={removal?.self ? 'Leave' : 'Remove'} busy={busy} failure={failure} onConfirm={remove} onCancel={() => { setRemoval(null); setFailure(null); }}>
        {removal && (
          <p>
            {removal.self ? 'You' : nameOf(removal)} will lose access to {academy.name}: its lessons, {joinNames(['courses', 'playlists', 'the community'])}.
            {' '}{removal.self ? 'Your' : 'Their'} progress is kept, and an admin can invite {removal.self ? 'you' : 'them'} again.
          </p>
        )}
      </ConfirmDialog>
    </main>
  );
}
