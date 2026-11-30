import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, NavLink, useMatch, useNavigate } from 'react-router-dom';
import { canAuthor, canReport, isAdmin, roleLabel } from '../lib/roles';
import { settleProgressWrites, signOut } from '../api/client';
import type { Academy } from '../api/types';
import { APPEARANCES, chooseAppearance, storedAppearance, type Appearance } from '../lib/appearance';
import { useApp } from './AppContext';
import brandMark from '../assets/insightforge-logo.svg';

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

/**
 * Top bar: the academy and the caller's role there (a switcher only with two or more memberships), the academy's
 * navigation for that role, account. Every role comes from the server's GET /api/academies, per academy (M3
 * slice 2), so switching academies changes what's offered.
 *
 * The bar is the same on every page for a role: nothing in it depends on which page is open. A page's own title
 * and trail belong in the page. The lesson viewer draws the same bar (insightforge/storage/html_export.py).
 */
export function TopBar({ academy, academies }: { academy: Academy | null; academies: Academy[] }) {
  const { scope, fetchImpl, refreshSession } = useApp();
  const navigate = useNavigate();
  const playlistRoute = useMatch('/a/:academy/playlists/*');
  const courseRoute = useMatch('/a/:academy/courses/*');
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [appearance, setAppearance] = useState<Appearance>(storedAppearance);
  const pickAppearance = (choice: Appearance) => {
    chooseAppearance(choice);
    setAppearance(choice);
  };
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
      <img className="em-brand-mark" src={brandMark} alt="" />
      <span className="em-academy-text">
        <b className="em-academy-name">{academy.name}</b>
        <span className="em-academy-role">{roleLabel(academy.roles)}</span>
      </span>
    </>
  );
  const base = academy ? `/a/${encodeURIComponent(academy.slug)}` : '';
  const switchTo = (slug: string, close: () => void) => {
    close();
    if (slug === academy?.slug) return;
    scope.enter(slug); // abort in-flight requests and drop the old academy's caches before routing
    navigate(`/a/${encodeURIComponent(slug)}`);
  };

  return (
    <header className="em-topbar">
      {academy && academies.length >= 2 ? (
        <Disclosure label={`${academy.name}, ${roleLabel(academy.roles)}. Switch academy`} buttonClass="em-academy"
          buttonContent={<>{identity}<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></>}>
          {(close) => (
            <ul className="em-menu-list" aria-label="Your academies">
              {academies.map((a) => (
                <li key={a.slug}>
                  <button type="button" className="em-menu-item" aria-current={a.slug === academy.slug ? 'true' : undefined}
                    aria-label={`${a.name}, ${roleLabel(a.roles)}`}
                    onClick={() => switchTo(a.slug, close)}>
                    <span className="em-mark em-mark-small" aria-hidden="true">{initials(a.name)}</span>
                    <span className="em-menu-text">{a.name}<span className="em-menu-meta">{roleLabel(a.roles)}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      ) : academy ? (
        <Link className="em-academy" to={base} aria-label={`${academy.name}, ${roleLabel(academy.roles)}`}>{identity}</Link>
      ) : null}
      {academy && (
        <nav className="em-site-nav" aria-label="Academy">
          <NavLink to={base} end>Learn</NavLink>
          <Link to={`${base}/playlists`} aria-current={playlistRoute || courseRoute ? 'page' : undefined}>Playlists</Link>
          {canAuthor(academy.roles) && <NavLink to={`${base}/manage`}>Lessons</NavLink>}
          {isAdmin(academy.roles) && <NavLink to={`${base}/members`}>Members</NavLink>}
          {canReport(academy.roles) && <NavLink to={`${base}/reports`}>Progress</NavLink>}
        </nav>
      )}
      <span className="em-spacer" />
      {academy && (
        <NavLink className="em-topbar-link" aria-label="Community" to={`${base}/community`}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path d="M2.5 4.5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7l-3 2.5V10.5a2 2 0 0 1-1.500-2z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M14 6.500h.500a1.500 1.500 0 0 1 1.500 1.500v3.500a1.500 1.500 0 0 1-1.500 1.500v2l-2.500-2H9.500" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
          </svg>
          <span>Community</span>
        </NavLink>
      )}
      <Disclosure label="Account" buttonClass="em-avatar" buttonContent={
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5.5" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M2.5 14c.8-2.8 3-4 5.5-4s4.7 1.2 5.5 4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      }>
        {() => (
          <ul className="em-menu-list" aria-label="Account">
            {academy && <li><Link className="em-menu-item" to={`/a/${encodeURIComponent(academy.slug)}/badges`}>My badges</Link></li>}
            {academy && academy.roles.some((role) => role === 'admin' || role === 'publisher') && (
              <li><Link className="em-menu-item" to={`/a/${encodeURIComponent(academy.slug)}/admin/drafts`}>Drafts</Link></li>
            )}
            {import.meta.env.DEV && (
              <li><Link className="em-menu-item" to="/dev/sign-in">Switch fixture identity</Link></li>
            )}
            <li className="em-menu-row" role="group" aria-label="Appearance">
              <span>Appearance</span>
              <span className="em-segmented">
                {APPEARANCES.map((option) => (
                  <button key={option.id} type="button" aria-pressed={appearance === option.id}
                    onClick={() => pickAppearance(option.id)}>{option.label}</button>
                ))}
              </span>
            </li>
            <li className="em-menu-rule" role="separator" />
            <li><button type="button" className="em-menu-item" onClick={endSession}>Sign out</button></li>
            {signOutFailed && <li className="em-menu-note" role="alert">Couldn't sign out. You're still signed in; try again.</li>}
          </ul>
        )}
      </Disclosure>
    </header>
  );
}
