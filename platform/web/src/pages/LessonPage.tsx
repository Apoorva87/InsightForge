import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { keys, paths, putProgress } from '../api/client';
import type { CollectionKind, Course, Lesson, ProgressEvent } from '../api/types';
import { useScopedQuery, type QueryState } from '../api/useScopedQuery';
import { useApp } from '../app/AppContext';
import { useCrumbs } from '../app/AcademyShell';
import { LessonWorkspace } from '../components/LessonWorkspace';
import type { PanelState } from '../components/SidePanel';
import { UnavailablePage } from './UnavailablePage';

const PANEL_STATES: PanelState[] = ['notes', 'practice', 'review'];

/** Keeps the last loaded value of a query while it reloads, so a refetch never unmounts the workspace. */
function useLastGood<T>(query: QueryState<T>, id: string): T | undefined {
  const last = useRef<{ id: string; data: T } | null>(null);
  if (query.status === 'ok') last.current = { id, data: query.data };
  return query.status === 'ok' ? query.data : last.current?.id === id ? last.current.data : undefined;
}

/** /a/:academy/courses/:course/lessons/:lesson and (M2) /a/:academy/playlists/:course/lessons/:lesson */
export function LessonPage({ kind = 'course' }: { kind?: CollectionKind }) {
  const { academy = '', course: courseSlug = '', lesson: lessonId = '' } = useParams();
  const [search] = useSearchParams();
  const { scope, session, playerFactory, fetchImpl } = useApp();
  const [reload, setReload] = useState(0);
  const [lost, setLost] = useState(false);
  const courseQuery = useScopedQuery<Course>(scope, keys.course(academy, courseSlug, kind), paths.course(academy, courseSlug, kind), reload);
  const lessonQuery = useScopedQuery<Lesson>(scope, keys.lesson(academy, courseSlug, lessonId, kind),
    paths.lesson(academy, courseSlug, lessonId, kind), reload);
  const where = `${academy}/${kind}/${courseSlug}/${lessonId}`;
  const course = useLastGood(courseQuery, where);
  const lesson = useLastGood(lessonQuery, where);
  const academyName = session.status === 'ok' ? session.academies.find((a) => a.slug === academy)?.name ?? '' : '';
  const requested = search.get('panel') as PanelState | null;
  const panelState = requested && PANEL_STATES.includes(requested) ? requested : 'notes';

  useCrumbs({ course: course?.title, lesson: lesson?.title });
  useEffect(() => {
    if (lesson) document.title = `${lesson.title} · ${academyName}`;
  }, [lesson, academyName]);

  const send = useCallback(async (event: ProgressEvent, { keepalive }: { keepalive: boolean }) => {
    const result = await putProgress(academy, courseSlug, lessonId, event, keepalive, fetchImpl, kind);
    // A late answer after the learner switched academies changes nothing on screen.
    if (scope.academy !== academy) return { status: 0, body: null };
    if (result.status === 200) scope.invalidate([academy, 'course']);
    return result;
  }, [academy, courseSlug, lessonId, fetchImpl, scope, kind]);
  const refetch = useCallback(() => {
    scope.invalidate([academy, 'course']);
    setReload((n) => n + 1);
  }, [scope, academy]);

  if (lost || courseQuery.status === 'unavailable' || lessonQuery.status === 'unavailable') {
    return <UnavailablePage homeHref={`/a/${encodeURIComponent(academy)}`} />;
  }
  if (courseQuery.status === 'error' || lessonQuery.status === 'error') {
    return (
      <main className="em-page">
        <p role="alert">Couldn't load this lesson. Your saved progress is safe; reload the page to try again.</p>
      </main>
    );
  }
  if (!course || !lesson) return <div className="em-workspace" aria-busy="true" />;

  return (
    <LessonWorkspace
      // A new video (media epoch) remounts the player; a correction to the same video doesn't.
      key={`${lesson.lesson_id}:${lesson.media_epoch}`}
      academy={{ slug: academy, name: academyName }}
      course={{ ...course, kind: course.kind ?? kind }}
      lesson={lesson}
      playerFactory={playerFactory}
      panelState={panelState}
      send={send}
      onVideoChanged={refetch}
      onCorrection={refetch}
      onUnavailable={() => setLost(true)}
    />
  );
}
