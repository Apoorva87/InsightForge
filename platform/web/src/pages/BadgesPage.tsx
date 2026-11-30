import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import type { Badge, LibraryItem } from '../api/types';
import { useScopedQuery } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { BADGES, badgeArtPosition, longDate } from '../lib/community';
import badgeSheet from '../assets/insightforge-animal-badges.png';
import { UnavailablePage } from './UnavailablePage';

/**
 * /a/:academy/badges, "My badges" (M3 slice 3; plan "Earned badges"): the caller's own awards in this academy, with
 * what earned each one and when, and the rest of the set still to earn. Private: no sharing and no leaderboard in
 * this milestone (ruling 7). Awards are made by the server when a quiz is graded or a reply posted, never here.
 */
export function BadgesPage() {
  const { academy: slug = '' } = useParams();
  const { scope, session } = useApp();
  const academyName = session.status === 'ok' ? session.academies.find((a) => a.slug === slug)?.name : undefined;
  const badges = useScopedQuery<{ badges: Badge[] }>(scope, keys.badges(slug), paths.badges(slug));
  const library = useScopedQuery<LibraryItem[]>(scope, keys.library(slug), paths.packages(slug));
  useEffect(() => {
    document.title = `My badges · ${academyName ?? 'InsightForge'}`;
  }, [academyName]);

  if (badges.status === 'unavailable') return <UnavailablePage homeHref={`/a/${encodeURIComponent(slug)}`} />;
  const earned = badges.status === 'ok' ? badges.data.badges : null;
  const lessons = library.status === 'ok' ? library.data : [];
  const scopeText = (b: Badge) => {
    if (!b.scope) return null;
    const lesson = lessons.find((l) => l.lesson_id === b.scope);
    if (lesson) return `In ${lesson.title}`;
    return b.badge === 'course_complete' ? 'For a course' : null;
  };
  const toEarn = earned ? BADGES.filter((b) => !earned.some((e) => e.badge === b.badge)) : [];

  return (
    <main className="em-page em-badges" aria-busy={!earned || undefined}>
      <p className="em-kicker">{academyName}</p>
      <h1 className="em-page-title">My badges</h1>
      {badges.status === 'error' && <p role="alert">Couldn’t load your badges. Reload the page to try again.</p>}
      {earned && earned.length === 0 && (
        <p className="em-lead">No badges yet. Pass a lesson’s graded quiz to earn <b>First lesson</b>. <Link to={`/a/${encodeURIComponent(slug)}`}>Your lessons</Link></p>
      )}
      {earned && earned.length > 0 && (
        <section aria-labelledby="earned-title">
          <h2 id="earned-title" className="em-section-title">Earned in {academyName ?? 'this academy'}</h2>
          <ul className="em-badge-list">
            {earned.map((b) => (
              <li key={`${b.badge}:${b.scope}`} className="em-card em-badge-card">
                <span className="em-badge-mark" data-earned="" aria-hidden="true" style={{ backgroundImage: `url(${badgeSheet})`, backgroundPosition: badgeArtPosition[b.badge] }} />
                <span className="em-badge-text">
                  <b className="em-badge-title">{b.title}</b>
                  <span>{b.criterion}</span>
                  {scopeText(b) && <span className="em-muted">{scopeText(b)}</span>}
                  <span className="em-muted em-tnum">Earned {longDate(b.earned_at)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {earned && toEarn.length > 0 && (
        <section aria-labelledby="to-earn-title">
          <h2 id="to-earn-title" className="em-section-title">Still to earn</h2>
          <ul className="em-badge-list">
            {toEarn.map((b) => (
              <li key={b.badge} className="em-badge-card em-badge-todo">
                <span className="em-badge-mark" aria-hidden="true" style={{ backgroundImage: `url(${badgeSheet})`, backgroundPosition: badgeArtPosition[b.badge] }} />
                <span className="em-badge-text">
                  <b className="em-badge-title">{b.title}</b>
                  <span className="em-muted">{b.criterion}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="em-privacy">Only you can see your badges. Sharing a badge or joining a leaderboard isn’t available yet.</p>
    </main>
  );
}
