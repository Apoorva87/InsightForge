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

function SignedOutPage() {
  const location = useLocation();
  useEffect(() => {
    document.title = 'Sign in · InsightForge';
  }, []);
  return (
    <main className="em-page em-unavailable" aria-labelledby="signed-out-title">
      <h1 id="signed-out-title" className="em-page-title">Sign in to InsightForge</h1>
      <p>Sign in to see the lessons your academy has shared with you. You’ll come back to this page afterwards.</p>
      {/* A plain link, not a router link: the API answers with a redirect to the identity provider (Google, with an
          account chooser: builder's prompt=select_account), and afterwards back to the page the visitor asked for.
          Work order ruling 10 names the button. */}
      <a className="em-button em-button-primary" href={paths.signIn(location.pathname + location.search + location.hash)}>
        Continue with Google
      </a>
      <p className="em-hint em-signin-note">Use the Google account your academy invited. Google checks your password; this site never sees it.</p>
    </main>
  );
}
