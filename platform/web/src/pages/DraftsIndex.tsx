import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import type { DraftIndex } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { useCrumbs } from '../app/AcademyShell';
import { UnavailablePage } from './UnavailablePage';

/** /a/:academy/admin/drafts: every lesson revision in the academy, newest first (admins and publishers). */
export function DraftsIndex() {
  const { academy = '' } = useParams();
  const { scope } = useApp();
  const index = useScopedQuery<DraftIndex>(scope, keys.drafts(academy), paths.drafts(academy));
  useCrumbs({ lesson: 'Drafts' });
  useEffect(() => {
    document.title = 'Drafts · InsightForge';
  }, []);

  if (index.status === 'unavailable') return <UnavailablePage homeHref={`/a/${encodeURIComponent(academy)}`} />;
  if (index.status === 'error') {
    return <main className="em-page"><h1 className="em-page-title">Drafts</h1><p role="alert">Couldn't load drafts. Nothing was changed; reload the page to try again.</p></main>;
  }
  if (index.status === 'loading') return <main className="em-page" aria-busy="true"><h1 className="em-page-title">Drafts</h1></main>;

  const { drafts } = index.data;
  return (
    <main className="em-page">
      <h1 className="em-page-title">Drafts</h1>
      {drafts.length === 0 ? (
        <p className="em-empty">No lesson revisions in this academy yet.</p>
      ) : (
        <ul className="em-course-list">
          {drafts.map((draft) => (
            <li key={`${draft.lesson_id}:${draft.revision}`}>
              <Link className="em-draft-row" to={`/a/${encodeURIComponent(academy)}/admin/drafts/${encodeURIComponent(draft.lesson_id)}/${draft.revision}`}>
                <span className="em-course-title">{draft.title}</span>
                <span className="em-draft-meta em-tnum">
                  {draft.published_at ? `Published revision ${draft.revision}` : `Draft revision ${draft.revision}`}
                  <span aria-hidden="true"> · </span>
                  <span>{draft.digest.slice(0, 8)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
