import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { paths } from '../api/client';

/**
 * What a signed-out visitor sees anywhere in the app. Dev builds go to the fixture chooser (coordinator: the
 * Vite proxy uses /dev/sign-in); a built app offers the API's sign-in entry.
 */
export function SignedOut() {
  if (import.meta.env.DEV) return <Navigate to="/dev/sign-in" replace />;
  return <div className="em-app"><SignedOutPage /></div>;
}

/** builder's callback sends a browser back here with ?sign_in=cancelled|failed (coordinator's request after the 4178 check). */
const OUTCOMES: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  failed: 'Sign-in didn’t finish. Try again.',
};

function SignedOutPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const value = params.get('sign_in') ?? '';
  const outcome = Object.prototype.hasOwnProperty.call(OUTCOMES, value) ? OUTCOMES[value] : null;
  // The outcome is about the last attempt, not the destination: leave it out of the address to come back to.
  params.delete('sign_in');
  const query = params.toString();
  const returnTo = location.pathname + (query ? `?${query}` : '') + location.hash;
  useEffect(() => {
    document.title = 'Sign in · InsightForge';
  }, []);
  return (
    <main className="em-page em-unavailable" aria-labelledby="signed-out-title">
      <h1 id="signed-out-title" className="em-page-title">Sign in to InsightForge</h1>
      {outcome && <p className="em-signin-outcome" role="status">{outcome}</p>}
      <p>Sign in to see the lessons your academy has shared with you. You’ll come back to this page afterwards.</p>
      {/* A plain link, not a router link: the API answers with a redirect to the identity provider (Google, with an
          account chooser: builder's prompt=select_account), and afterwards back to the page the visitor asked for.
          Work order ruling 10 names the button. */}
      <a className="em-button em-button-primary" href={paths.signIn(returnTo)}>
        Continue with Google
      </a>
      <p className="em-hint em-signin-note">Use the Google account your academy invited. Google checks your password; this site never sees it.</p>
    </main>
  );
}
