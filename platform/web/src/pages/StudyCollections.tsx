import { useEffect } from 'react';
import { Link, useParams } from 'react-router-dom';
import { keys, paths } from '../api/client';
import { useScopedQuery } from '../api/useScopedQuery';
import type { CollectionKind, Course, CourseSummary, LibraryItem } from '../api/types';
import { useApp } from '../app/AppContext';
import { LibraryTile, LessonTile } from '../components/LibraryTile';
import { lessonPath } from '../lib/course';
import { UnavailablePage } from './UnavailablePage';

const levels = { foundation: 'Foundation', intermediate: 'Intermediate', advanced: 'Advanced' };
const levelOrder = Object.keys(levels);

export function StudyCollections() {
  const { academy = '' } = useParams();
  const { scope } = useApp();
  const data = useScopedQuery<CourseSummary[]>(scope, keys.courses(academy), paths.courses(academy));
  const base = '/a/' + encodeURIComponent(academy);
  useEffect(() => { document.title = 'Playlists · InsightForge'; }, []);
  if (data.status === 'unavailable') return <UnavailablePage homeHref={base} />;
  return (
    <main className="em-page em-library" aria-busy={data.status === 'loading'}>
      <h1 className="em-page-title">Playlists</h1>
      {data.status === 'error' && <p role="alert">Couldn’t load your playlists. Reload to try again.</p>}
      {data.status === 'ok' && (['playlist', 'course'] as const).map(kind => {
        const items = data.data.filter(item => (item.kind ?? 'course') === kind);
        if (kind === 'course') items.sort((a, b) =>
          levelOrder.indexOf(a.level ?? '') - levelOrder.indexOf(b.level ?? '') || a.title.localeCompare(b.title));
        if (!items.length) return kind === 'playlist'
          ? <p key={kind} className="em-empty">No playlists have been shared with you yet.</p> : null;
        const label = kind === 'course' ? 'Courses' : 'Playlists';
        return <section key={kind} aria-label={label}>
          {kind === 'course' && <h2 className="em-collection-heading">Courses</h2>}
          <ul className="em-library-list" aria-label={label}>{items.map(item =>
            <li key={item.id}><LibraryTile collection title={item.title} youtubeId={item.cover_youtube_id}
              href={`${base}/${kind}s/${encodeURIComponent(item.slug)}`}
              badge={item.lesson_count === undefined ? undefined : `${item.lesson_count} ${item.lesson_count === 1 ? 'lesson' : 'lessons'}`}
              metadata={item.level ? levels[item.level] : undefined} /></li>)}</ul>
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
  const packages = new Map(library.data?.map(item => [item.lesson_id, item]));
  return (
    <main className="em-page em-library" aria-busy={data.status === 'loading' || library.status === 'loading'}>
      <Link className="em-collection-back" to={base + '/playlists'}>All playlists and courses</Link>
      {title && <h1 className="em-page-title">{title}</h1>}
      {(data.status === 'error' || library.status === 'error') && <p role="alert">Couldn’t load these lessons. Reload to try again.</p>}
      {ready && (data.data.lessons.length
        ? <ol className="em-library-list" aria-label="Lesson order">{data.data.lessons.map(lesson =>
          <li key={lesson.lesson_id}><LessonTile academy={academy} lesson={lesson} libraryItem={packages.get(lesson.lesson_id)}
            courseHref={lessonPath(academy, course, lesson.lesson_id, kind)} /></li>)}</ol>
        : <p className="em-empty">There are no lessons in this {kind} yet.</p>)}
    </main>
  );
}
