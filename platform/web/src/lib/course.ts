import type { Course, CourseLesson } from '../api/types';

export type LessonStatus = 'watched' | 'started' | 'not-started';

/** Watched at >= 90% coverage (coordinator, Phase A3). "Passed" waits for quizzes. */
export function lessonStatus(lesson: CourseLesson): LessonStatus {
  const watched = lesson.watched_s ?? 0;
  if (lesson.duration_s > 0 && watched / lesson.duration_s >= 0.9) return 'watched';
  if (lesson.resume_s !== null) return 'started';
  return 'not-started';
}

const STATUS_WORDS: Record<LessonStatus, string> = { watched: 'watched', started: 'in progress', 'not-started': 'not started' };

export function stationLabel(lesson: CourseLesson, current: boolean): string {
  return `Lesson ${lesson.position}, ${STATUS_WORDS[lessonStatus(lesson)]}${current ? ', current' : ''}`;
}

/**
 * The Continue target: in the first course (list order) with any progress, the highest-position lesson
 * that has a resume point. The Course payload has no per-lesson timestamps, so "furthest" stands in
 * for "most recent".
 */
export function continueTarget(courses: readonly Course[]): { course: Course; lesson: CourseLesson } | null {
  for (const course of courses) {
    const started = course.lessons.filter((l) => l.resume_s !== null);
    if (started.length) {
      const lesson = started.reduce((a, b) => (b.position > a.position ? b : a));
      return { course, lesson };
    }
  }
  return null;
}

export const lessonPath = (academy: string, course: string, lesson: string, kind: 'course' | 'playlist' = 'course') =>
  `/a/${encodeURIComponent(academy)}/${kind === 'playlist' ? 'playlists' : 'courses'}/${encodeURIComponent(course)}/lessons/${encodeURIComponent(lesson)}`;
