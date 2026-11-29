import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import type { LibraryItem } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { useCrumbs } from '../app/AcademyShell';
import { formatClock } from '../lib/time';
import { UnavailablePage } from './UnavailablePage';

/**
 * /a/:academy: the learner's home (work order decision 9). One card per lesson shared with them. Opening one is a
 * full-page navigation to InsightForge's own viewer, which the API serves; it's never embedded in this app.
 */
export function LessonLibrary() {
  const { academy = '' } = useParams();
  const { scope, session } = useApp();
  const academyName = session.status === 'ok' ? session.academies.find((a) => a.slug === academy)?.name : undefined;
  const library = useScopedQuery<LibraryItem[]>(scope, keys.library(academy), paths.packages(academy));
  useCrumbs({});
  useEffect(() => {
    document.title = `Your lessons · ${academyName ?? 'Edumentor'}`;
  }, [academyName]);

  if (library.status === 'unavailable') return <UnavailablePage homeHref="/" />;
  return (
    <main className="em-page em-library" aria-busy={library.status === 'loading' || undefined}>
      <h1 className="em-page-title">Your lessons</h1>
      {library.status === 'error' && (
        <p role="alert">Couldn’t load your lessons. Reload the page to try again.</p>
      )}
      {library.status === 'ok' && library.data.length === 0 && (
        <p className="em-empty">Nothing has been shared with you here yet. When your academy shares a lesson, it appears here.</p>
      )}
      {library.status === 'ok' && library.data.length > 0 && (
        <ul className="em-library-list" aria-label="Lessons">
          {library.data.map((item) => (
            <li key={item.lesson_id}>
              {/* A plain link: the viewer is a separate page, so this is a full navigation, not a route change. */}
              <a className="em-library-card" href={paths.lessonView(academy, item.lesson_id)}>
                <img className="em-library-thumb" src={`https://i.ytimg.com/vi/${encodeURIComponent(item.youtube_id)}/mqdefault.jpg`}
                  alt="" width={320} height={180} loading="lazy" referrerPolicy="no-referrer" />
                <span className="em-library-text">
                  <span className="em-library-title">{item.title}</span>
                  <span className="em-library-meta em-tnum">
                    {[item.channel, formatClock(item.duration_s)].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
