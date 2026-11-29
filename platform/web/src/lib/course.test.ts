import { describe, expect, it } from 'vitest';
import type { Course, CourseLesson } from '../api/types';
import { continueTarget, lessonStatus, stationLabel } from './course';

const lesson = (position: number, patch: Partial<CourseLesson> = {}): CourseLesson => ({
  lesson_id: `l${position}`, lesson_revision: 1, position, title: `Lesson ${position}`, youtube_id: 'x',
  duration_s: 100, resume_s: null, watched_s: 0, ...patch,
});
const course = (slug: string, lessons: CourseLesson[]): Course => ({ id: slug, slug, title: slug, revision: 1, lessons });

describe('course progress', () => {
  it('marks a lesson watched at 90% coverage, started with a resume point, else not started', () => {
    expect(lessonStatus(lesson(1, { watched_s: 90, resume_s: 99 }))).toBe('watched');
    expect(lessonStatus(lesson(1, { watched_s: 89.9, resume_s: 50 }))).toBe('started');
    expect(lessonStatus(lesson(1))).toBe('not-started');
  });

  it('names stations for screen readers', () => {
    expect(stationLabel(lesson(2, { resume_s: 10, watched_s: 10 }), true)).toBe('Lesson 2, in progress, current');
    expect(stationLabel(lesson(1, { resume_s: 99, watched_s: 95 }), false)).toBe('Lesson 1, watched');
    expect(stationLabel(lesson(3), false)).toBe('Lesson 3, not started');
  });

  it('continues the furthest lesson with a resume point in the first course that has one', () => {
    const courses = [
      course('a', [lesson(1), lesson(2)]),
      course('b', [lesson(1, { resume_s: 80, watched_s: 95 }), lesson(2, { resume_s: 12 }), lesson(3)]),
    ];
    expect(continueTarget(courses)).toMatchObject({ course: { slug: 'b' }, lesson: { position: 2, resume_s: 12 } });
    expect(continueTarget([course('a', [lesson(1)])])).toBeNull();
  });
});
