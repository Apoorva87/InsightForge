import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import { useScopedQuery } from '../api/useScopedQuery';
import type { CollectionKind, Course, CourseSummary, LibraryItem } from '../api/types';
import { useApp } from '../app/AppContext';
import { lessonPath } from '../lib/course';
import { formatClock } from '../lib/time';
import { UnavailablePage } from './UnavailablePage';

const levels = { foundation: 'Foundation', intermediate: 'Intermediate', advanced: 'Advanced' };
const levelOrder = ['foundation', 'intermediate', 'advanced'];

export function StudyCollections() {
  const { academy = '' } = useParams();
  const { scope } = useApp();
  const data = useScopedQuery<CourseSummary[]>(scope, keys.courses(academy), paths.courses(academy));
  const base = '/a/' + encodeURIComponent(academy);
  useEffect(() => { document.title = 'Courses and playlists · InsightForge'; }, []);
  if (data.status === 'unavailable') return <UnavailablePage homeHref={base} />;
  return (
    <main className="em-page em-library" aria-busy={data.status === 'loading'}>
      <Link to={base}>Your lessons</Link>
      <h1 className="em-page-title">Courses and playlists</h1>
      {data.status === 'error' && <p role="alert">Couldn’t load your collections. Reload to try again.</p>}
      {data.status === 'ok' && data.data.length === 0 && <p>No courses or playlists have been shared with you yet.</p>}
      {data.status === 'ok' && (['course', 'playlist'] as const).map(kind => {
        const items = data.data.filter(item => (item.kind ?? 'course') === kind);
        if (kind === 'course') items.sort((a, b) =>
          levelOrder.indexOf(a.level ?? '') - levelOrder.indexOf(b.level ?? '') || a.title.localeCompare(b.title));
        if (!items.length) return null;
        const label = kind === 'course' ? 'Courses' : 'Playlists';
        return <section key={kind} aria-label={label}>
          <h2 className="em-section-title">{label}</h2>
          <ul className="em-study-links">{items.map(item =>
            <li key={item.id}><Link to={`${base}/${kind}s/${encodeURIComponent(item.slug)}`}>
              <span>{item.title}</span>{item.level && <small>{levels[item.level]}</small>}
            </Link></li>)}</ul>
        </section>;
      })}
    </main>
  );
}

export function StudyCollection({ kind }: { kind: CollectionKind }) {
  const { academy = '', course = '' } = useParams();
  const { scope } = useApp();
  const base = '/a/' + encodeURIComponent(academy);
  const data = useScopedQuery<Course>(scope, keys.course(academy, course, kind), paths.course(academy, course, kind));
  const library = useScopedQuery<LibraryItem[]>(scope, keys.library(academy), paths.packages(academy));
  const title = data.status === 'ok' ? data.data.title : undefined;
  useEffect(() => { if (title) document.title = title + ' · InsightForge'; }, [title]);
  if (data.status === 'unavailable' || library.status === 'unavailable') return <UnavailablePage homeHref={base} />;
  const ready = data.status === 'ok' && library.status === 'ok';
  const packages = new Set(library.status === 'ok' ? library.data.map(item => item.lesson_id) : []);
  return (
    <main className="em-page em-library" aria-busy={data.status === 'loading' || library.status === 'loading'}>
      <Link to={base + '/collections'}>Courses and playlists</Link>
      {title && <h1 className="em-page-title">{title}</h1>}
      {(data.status === 'error' || library.status === 'error') && <p role="alert">Couldn’t load these lessons. Reload to try again.</p>}
      {ready && <ol className="em-study-links em-study-lessons" aria-label="Lesson order">
        {data.data.lessons.map(lesson => {
          const content = <><span>{lesson.title}</span><small className="em-tnum">{formatClock(lesson.duration_s)}</small></>;
          return <li key={lesson.lesson_id}>{packages.has(lesson.lesson_id)
            ? <a href={paths.lessonView(academy, lesson.lesson_id)}>{content}</a>
            : <Link to={lessonPath(academy, course, lesson.lesson_id, kind)}>{content}</Link>}</li>;
        })}
      </ol>}
    </main>
  );
}
