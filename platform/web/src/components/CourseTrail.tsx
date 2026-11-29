import { Link } from 'react-router-dom';
import type { Course } from '../api/types';
import { lessonPath, lessonStatus, stationLabel } from '../lib/course';

interface Props {
  academy: string;
  course: Course;
  currentLessonId: string | null;
  orientation: 'vertical' | 'horizontal';
}

/** Stations for lessons on a 2 px line: watched, current, in progress and not started. */
export function CourseTrail({ academy, course, currentLessonId, orientation }: Props) {
  return (
    <ol className="em-trail" data-orientation={orientation} aria-label={`${course.title} lessons`}>
      {course.lessons.map((lesson) => {
        const current = lesson.lesson_id === currentLessonId;
        return (
          <li key={lesson.lesson_id}>
            <Link
              className="em-station em-tnum"
              data-status={lessonStatus(lesson)}
              data-current={current || undefined}
              aria-label={stationLabel(lesson, current)}
              aria-current={current ? 'step' : undefined}
              to={lessonPath(academy, course.slug, lesson.lesson_id, course.kind)}
            >
              {lesson.position}
            </Link>
          </li>
        );
      })}
    </ol>
  );
}
