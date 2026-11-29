import { useEffect } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { paths, signOut } from '../api/client';
import { useApp } from '../app/AppContext';

/**
 * What a signed-out visitor sees anywhere in the app. Dev builds go to the fixture chooser (coordinator: the
 * Vite proxy uses /dev/sign-in); a built app offers the API's sign-in entry.
 */
export function SignedOut() {
  if (import.meta.env.DEV) return <Navigate to="/dev/sign-in" replace />;
  return <SignedOutPage />;
}

/** builder's callback sends a browser back here with ?sign_in=cancelled|failed (coordinator's request after the 4178 check). */
const OUTCOMES: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  failed: 'Sign-in didn’t finish. Try again.',
};

/** Google's mark, drawn to its brand guidelines; its four colours are tokens (tokens.css, --em-google-1 to 4). */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="var(--em-google-1)" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
      <path fill="var(--em-google-2)" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="var(--em-google-3)" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
      <path fill="var(--em-google-4)" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.580z" />
    </svg>
  );
}

function Brand() {
  return (
    <div className="em-auth-brand">
      <span className="em-mark" aria-hidden="true">IF</span>
      <span>InsightForge</span>
    </div>
  );
}

/**
 * Signing in and signing up are the same step with Google: the first sign-in creates the account. The two views
 * differ in what they tell the visitor to expect. Academies add people by invitation, so a new account sees its
 * invitations next, or the "no academy yet" page below.
 */
function SignedOutPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const value = params.get('sign_in') ?? '';
  const outcome = Object.prototype.hasOwnProperty.call(OUTCOMES, value) ? OUTCOMES[value] : null;
  const joining = params.get('mode') === 'signup';
  // The outcome and the view are about this page, not the destination: leave them out of the address to come back to.
  params.delete('sign_in');
  params.delete('mode');
  const query = params.toString();
  const returnTo = location.pathname + (query ? `?${query}` : '') + location.hash;
  const other = new URLSearchParams(params);
  if (!joining) other.set('mode', 'signup');
  const otherQuery = other.toString();
  const otherHref = location.pathname + (otherQuery ? `?${otherQuery}` : '') + location.hash;
  useEffect(() => {
    document.title = `${joining ? 'Sign up' : 'Sign in'} · InsightForge`;
  }, [joining]);
  return (
    <div className="em-auth">
      <main className="em-auth-card" aria-labelledby="signed-out-title">
        <Brand />
        <h1 id="signed-out-title" className="em-auth-title">{joining ? 'Create your account' : 'Sign in to InsightForge'}</h1>
        <p className="em-auth-lead">
          {joining
            ? 'Use the Google account your academy invited. Your account is created the first time you sign in.'
            : 'Welcome back. Pick up your lessons where you stopped.'}
        </p>
        {outcome && <p className="em-signin-outcome" role="status">{outcome}</p>}
        {/* A plain link, not a router link: the API answers with a redirect to Google (with an account chooser),
            and afterwards back to the page the visitor asked for. */}
        <a className="em-google-button" href={paths.signIn(returnTo)}>
          <GoogleMark />
          <span>{joining ? 'Sign up with Google' : 'Sign in with Google'}</span>
        </a>
        <p className="em-auth-switch">
          {joining ? 'Already have an account?' : 'New to InsightForge?'}{' '}
          <Link to={otherHref} replace>{joining ? 'Sign in' : 'Sign up with Google'}</Link>
        </p>
        <p className="em-auth-foot">
          {joining
            ? 'Academies add people by invitation. After you sign up you’ll be shown any invitation waiting for you.'
            : 'You’ll come back to the page you asked for.'}{' '}
          Google checks your password; this site never sees it.
        </p>
      </main>
    </div>
  );
}

/** Signed in, but in no academy: a new account whose invitation hasn't been sent or accepted yet. */
export function NoAcademyPage() {
  const { fetchImpl, refreshSession } = useApp();
  useEffect(() => {
    document.title = 'No academy yet · InsightForge';
  }, []);
  const leave = async () => {
    try {
      await signOut(fetchImpl);
    } finally {
      refreshSession();
    }
  };
  return (
    <div className="em-auth">
      <main className="em-auth-card" aria-labelledby="no-academy-title">
        <Brand />
        <h1 id="no-academy-title" className="em-auth-title">You’re signed in. You’re not in an academy yet.</h1>
        <p className="em-auth-lead">
          Academies add people by invitation. Ask your academy’s admin to invite the email address of the Google
          account you just used, then come back and accept it.
        </p>
        <a className="em-button em-button-primary em-auth-action" href={paths.myInvitations()}>Check for an invitation</a>
        <button type="button" className="em-button em-button-quiet em-auth-action" onClick={leave}>Sign out and use another account</button>
      </main>
    </div>
  );
}
