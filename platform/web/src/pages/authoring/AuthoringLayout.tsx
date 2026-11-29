import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';
import { keys, paths, StaleResponseError } from '../../api/client';
import type { Academy, AuthoringIndex } from '../../api/types';
import { useScopedQuery } from '../../api/useScopedQuery';
import { useCrumbs } from '../../app/AcademyShell';
import { useApp } from '../../app/AppContext';
import { UnavailablePage } from '../UnavailablePage';

export interface AuthoringContext {
  academy: Academy;
  index: AuthoringIndex;
  isAdmin: boolean;
  /** Reloads the authoring index after a write; resolves once the new index is in place. */
  refresh: () => Promise<void>;
  base: string;
}

export const useAuthoring = () => useOutletContext<AuthoringContext>();

/** /a/:academy/manage: the sidebar of lessons, courses, playlists and (for admins) groups, around an editor. */
export function AuthoringLayout() {
  const { academy: slug = '' } = useParams();
  const { scope, session } = useApp();
  const query = useScopedQuery<AuthoringIndex>(scope, keys.authoring(slug), paths.authoring(slug));
  const [fresh, setFresh] = useState<{ slug: string; data: AuthoringIndex } | null>(null);
  const academy = session.status === 'ok' ? session.academies.find((a) => a.slug === slug) ?? null : null;
  const refresh = useCallback(async () => {
    try {
      const data = await scope.get<AuthoringIndex>(keys.authoring(slug), paths.authoring(slug));
      setFresh({ slug, data });
    } catch (error) {
      if (!(error instanceof StaleResponseError)) throw error;
    }
  }, [scope, slug]);
  const index = fresh?.slug === slug && query.status === 'ok' ? { ...query, data: fresh.data } : query;
  useCrumbs({ lesson: 'Authoring' });
  useEffect(() => {
    document.title = `Lessons · ${academy?.name ?? 'InsightForge'}`;
  }, [academy?.name]);

  if (!academy || index.status === 'unavailable') return <UnavailablePage homeHref={`/a/${encodeURIComponent(slug)}`} />;
  if (index.status === 'error') {
    return <main className="em-page"><p role="alert">Couldn't load authoring. Nothing was changed; reload the page to try again.</p></main>;
  }
  if (!index.data) return <div className="em-authoring" aria-busy="true" />;

  const base = `/a/${encodeURIComponent(slug)}/manage`;
  const isAdmin = academy.roles.includes('admin');
  const { lessons, courses, playlists, groups } = index.data;
  const link = (to: string, label: string, meta: string) => (
    <li><NavLink to={to} className="em-side-link"><span className="em-side-title">{label}</span><span className="em-side-meta em-tnum">{meta}</span></NavLink></li>
  );
  return (
    <div className="em-authoring">
      <nav className="em-authoring-nav" aria-label="Authoring">
        <section>
          <div className="em-side-head">
            <h2>Lessons</h2>
            {/* Amendment 2: only admins upload and publish InsightForge lessons. */}
            {isAdmin && <NavLink className="em-side-add" to={`${base}/packages/new`}>Upload lesson</NavLink>}
          </div>
          {isAdmin && (
            <ul>
              <li><NavLink to={`${base}/studio`} className="em-side-link em-side-studio">
                <span className="em-side-title">Studio</span><span className="em-side-meta">Draft a lesson from a YouTube link with AI</span>
              </NavLink></li>
            </ul>
          )}
          <ul>
            {lessons.map((l) => link(`${base}/lessons/${encodeURIComponent(l.lesson_id)}`, l.title,
              l.live_revision === null ? `Draft ${l.revision}` : l.revision > l.live_revision ? `Live ${l.live_revision} · Draft ${l.revision}` : `Live ${l.live_revision}`))}
          </ul>
        </section>
        <section>
          <div className="em-side-head"><h2>Courses</h2><NavLink className="em-side-add" to={`${base}/courses/new`}>New course</NavLink></div>
          <ul>
            {courses.map((c) => link(`${base}/courses/${encodeURIComponent(c.slug)}`, c.title,
              c.published_revision === null ? 'Not published' : c.has_unpublished_changes ? 'Unpublished changes' : 'Published'))}
          </ul>
        </section>
        <section>
          <div className="em-side-head"><h2>Playlists</h2><NavLink className="em-side-add" to={`${base}/playlists/new`}>New playlist</NavLink></div>
          {playlists.length === 0 && <p className="em-side-empty">No playlists yet.</p>}
          <ul>
            {playlists.map((c) => link(`${base}/playlists/${encodeURIComponent(c.slug)}`, c.title,
              c.published_revision === null ? 'Not published' : c.has_unpublished_changes ? 'Unpublished changes' : 'Published'))}
          </ul>
        </section>
        {isAdmin && (
          <section>
            <div className="em-side-head"><h2>Groups</h2><NavLink className="em-side-add" to={`${base}/groups/new`}>New group</NavLink></div>
            <ul>
              {groups.map((g) => link(`${base}/groups/${encodeURIComponent(g.id)}`, g.name,
                `${g.learner_ids.length} ${g.learner_ids.length === 1 ? 'learner' : 'learners'}`))}
            </ul>
          </section>
        )}
      </nav>
      <div className="em-authoring-main">
        <Outlet context={{ academy, index: index.data, isAdmin, refresh, base } satisfies AuthoringContext} />
      </div>
    </div>
  );
}

export function AuthoringHome() {
  const { index, isAdmin, base } = useAuthoring();
  return (
    <main className="em-editor">
      <h1 className="em-page-title">Lessons</h1>
      <p className="em-lead">
        Draft a lesson from a YouTube link in Studio, or upload one that InsightForge prepared. Then add it to a course or
        playlist and choose who can see it. Learners see a course or playlist once you publish it, and open each lesson
        in the InsightForge viewer.
      </p>
      {isAdmin && (
        <div className="em-actions">
          <Link className="em-button em-button-primary" to={`${base}/studio`}>Draft from a YouTube link</Link>
          <Link className="em-button em-button-quiet" to={`${base}/packages/new`}>Upload a lesson zip</Link>
        </div>
      )}
      <p className="em-tnum em-muted">
        {index.lessons.length} lessons · {index.courses.length} courses · {index.playlists.length} playlists
      </p>
    </main>
  );
}
