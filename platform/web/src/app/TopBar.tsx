import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { canAuthor, canReport } from '../lib/roles';
import { settleProgressWrites, signOut } from '../api/client';
import type { Academy } from '../api/types';
import { useApp } from './AppContext';

export interface Crumbs {
  course?: string;
  lesson?: string;
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

function Disclosure({ label, buttonClass, buttonContent, children }: {
  label: string; buttonClass: string; buttonContent: ReactNode; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div className="em-disclosure" ref={root} onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        close();
      }
    }}>
      <button ref={button} type="button" className={buttonClass} aria-expanded={open} aria-controls={id} aria-label={label}
        onClick={() => setOpen(!open)}>
        {buttonContent}
      </button>
      {open && <div id={id} className="em-menu">{children(close)}</div>}
    </div>
  );
}

/** Top bar: academy mark and name (a switcher only with two or more memberships), breadcrumb, account. */
export function TopBar({ academy, academies, crumbs }: { academy: Academy | null; academies: Academy[]; crumbs: Crumbs }) {
  const { scope, fetchImpl, refreshSession } = useApp();
  const navigate = useNavigate();
  const [signOutFailed, setSignOutFailed] = useState(false);
  const endSession = async () => {
    setSignOutFailed(false);
    // Leave any open lesson first, synchronously: its workspace queues the last progress write as it unmounts,
    // and that write needs the session, so it must land before the session ends.
    if (academy) flushSync(() => navigate(`/a/${encodeURIComponent(academy.slug)}`, { replace: true }));
    await settleProgressWrites();
    try {
      await signOut(fetchImpl);
    } catch {
      setSignOutFailed(true);
      return;
    }
    refreshSession();
    navigate('/', { replace: true });
  };
  const identity = academy && (
    <>
      <span className="em-mark" aria-hidden="true">{initials(academy.name)}</span>
      <b className="em-academy-name">{academy.name}</b>
    </>
  );
  const switchTo = (slug: string, close: () => void) => {
    close();
    if (slug === academy?.slug) return;
    scope.enter(slug); // abort in-flight requests and drop the old academy's caches before routing
    navigate(`/a/${encodeURIComponent(slug)}`);
  };

  return (
    <header className="em-topbar">
      {academy && academies.length >= 2 ? (
        <Disclosure label={`${academy.name}. Switch academy`} buttonClass="em-academy"
          buttonContent={<>{identity}<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></>}>
          {(close) => (
            <ul className="em-menu-list" aria-label="Your academies">
              {academies.map((a) => (
                <li key={a.slug}>
                  <button type="button" className="em-menu-item" aria-current={a.slug === academy.slug ? 'true' : undefined}
                    onClick={() => switchTo(a.slug, close)}>
                    <span className="em-mark em-mark-small" aria-hidden="true">{initials(a.name)}</span>
                    {a.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      ) : academy ? (
        <Link className="em-academy" to={`/a/${encodeURIComponent(academy.slug)}`}>{identity}</Link>
      ) : null}
      {(crumbs.course || crumbs.lesson) && (
        <nav className="em-crumbs" aria-label="Breadcrumb">
          {crumbs.course && <span>{crumbs.course}</span>}
          {crumbs.course && crumbs.lesson && <span className="em-crumb-sep" aria-hidden="true">/</span>}
          {crumbs.lesson && <strong aria-current="page">{crumbs.lesson}</strong>}
        </nav>
      )}
      <span className="em-spacer" />
      {academy && (canAuthor(academy.roles) || canReport(academy.roles)) && (
        <nav className="em-staff-nav" aria-label="Staff">
          {canAuthor(academy.roles) && <NavLink to={`/a/${encodeURIComponent(academy.slug)}/manage`}>Authoring</NavLink>}
          {canReport(academy.roles) && <NavLink to={`/a/${encodeURIComponent(academy.slug)}/reports`}>Reports</NavLink>}
        </nav>
      )}
      <Disclosure label="Account" buttonClass="em-avatar" buttonContent={
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M2.5 14c.8-2.8 3-4 5.5-4s4.7 1.2 5.5 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      }>
        {() => (
          <ul className="em-menu-list" aria-label="Account">
            {academy && academy.roles.some((role) => role === 'admin' || role === 'publisher') && (
              <li><Link className="em-menu-item" to={`/a/${encodeURIComponent(academy.slug)}/admin/drafts`}>Drafts</Link></li>
            )}
            {import.meta.env.DEV && (
              <li><Link className="em-menu-item" to="/dev/sign-in">Switch fixture identity</Link></li>
            )}
            <li><button type="button" className="em-menu-item" onClick={endSession}>Sign out</button></li>
            {signOutFailed && <li className="em-menu-note" role="alert">Couldn't sign out. You're still signed in; try again.</li>}
          </ul>
        )}
      </Disclosure>
    </header>
  );
}
