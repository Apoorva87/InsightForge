import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import type { LibraryItem, LibraryQuiz } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { canAuthor, canReport, isAdmin, roleLabel } from '../lib/roles';
import { formatClock } from '../lib/time';
import { UnavailablePage } from './UnavailablePage';

/**
 * /a/:academy: the learner's home (work order decision 9). One card per lesson shared with them. Opening one is a
 * full-page navigation to InsightForge's own viewer, which the API serves; it's never embedded in this app.
 */
export function LessonLibrary() {
  const { academy = '' } = useParams();
  const { scope, session } = useApp();
  const membership = session.status === 'ok' ? session.academies.find((a) => a.slug === academy) : undefined;
  const academyName = membership?.name;
  const library = useScopedQuery<LibraryItem[]>(scope, keys.library(academy), paths.packages(academy));
  useEffect(() => {
    document.title = `Your lessons · ${academyName ?? 'InsightForge'}`;
  }, [academyName]);

  if (library.status === 'unavailable') return <UnavailablePage homeHref="/" />;
  return (
    <main className="em-page em-library" aria-busy={library.status === 'loading' || undefined}>
      {membership && canAuthor(membership.roles) && <StaffBand academy={academy} name={membership.name} roles={membership.roles} />}
      <div className="em-library-head">
        <h1 className="em-page-title">Your lessons</h1>
        <nav className="em-actions" aria-label="Library">
          <Link className="em-library-badges" to={`/a/${encodeURIComponent(academy)}/collections`}>Courses and playlists</Link>
          <Link className="em-library-badges" to={`/a/${encodeURIComponent(academy)}/badges`}>My badges</Link>
        </nav>
      </div>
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
                    {[item.channel, formatClock(item.duration_s), item.quiz ? questions(item.quiz.graded_count) : null].filter(Boolean).join(' · ')}
                  </span>
                  {item.quiz && <span className="em-library-status"><QuizStatus quiz={item.quiz} /></span>}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

const questions = (n: number) => `${n} ${n === 1 ? 'question' : 'questions'}`;

/** The learner's standing on a lesson's graded quiz: best score, passed or not. Text carries the state; colour repeats it. */
export function QuizStatus({ quiz }: { quiz: LibraryQuiz }) {
  const { best } = quiz;
  if (!best) return <span className="em-pill">Quiz not taken</span>;
  const score = `${best.score} of ${best.total}`;
  return best.passed
    ? <span className="em-pill em-tnum" data-tone="ok">Passed · {score}</span>
    : <span className="em-pill em-tnum" data-tone="clay">Quiz not passed · best {score}</span>;
}

/**
 * The staff's landing (M3 slice 2, plan "Make the academy and its controls visible"): what they can do here, by the
 * role the server grants in this academy. Admins get Upload lesson as the first, prominent action.
 */
function StaffBand({ academy, name, roles }: { academy: string; name: string; roles: readonly string[] }) {
  const base = `/a/${encodeURIComponent(academy)}`;
  const admin = isAdmin(roles);
  return (
    <section className="em-card em-staff-band" aria-labelledby="staff-band-title">
      <div>
        <p className="em-kicker">{name} · {roleLabel(roles)}</p>
        <h2 id="staff-band-title" className="em-card-title">{admin ? 'Publish a lesson' : 'Build courses and playlists'}</h2>
        <p className="em-muted">
          {admin
            ? 'Upload the zip or folder InsightForge prepared, preview it, publish it, then share it through a course or playlist.'
            : 'Add published lessons to courses and playlists, and choose who sees them.'}
        </p>
      </div>
      <div className="em-actions">
        {admin && <Link className="em-button em-button-primary" to={`${base}/manage/packages/new`}>Upload lesson</Link>}
        <Link className="em-button em-button-quiet" to={`${base}/manage`}>Lessons</Link>
        {admin && <Link className="em-button em-button-quiet" to={`${base}/members`}>Members</Link>}
        {canReport(roles) && <Link className="em-button em-button-quiet" to={`${base}/reports`}>Progress</Link>}
      </div>
    </section>
  );
}
