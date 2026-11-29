import { useEffect } from 'react';
import { Link } from 'react-router-dom';

/**
 * One page for a non-member, a revoked member, a withdrawn lesson and a nonexistent ID alike: the same
 * copy, so nobody can tell which case they hit. The API answers all of them with the same 404.
 */
export function UnavailablePage({ homeHref }: { homeHref: string }) {
  useEffect(() => {
    document.title = 'Page not available · InsightForge';
  }, []);
  return (
    <main className="em-page em-unavailable" aria-labelledby="unavailable-title">
      <h1 id="unavailable-title" className="em-page-title">This page isn't available.</h1>
      <p>It may have moved, or your account may not have access to it in this academy.</p>
      <Link className="em-button em-button-primary" to={homeHref}>Go to your courses</Link>
    </main>
  );
}
