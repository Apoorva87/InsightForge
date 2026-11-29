import { Link } from 'react-router-dom';
import type { Course } from '../api/types';
import { lessonPath, lessonStatus } from '../lib/course';
import type { ChapterRange } from '../lib/lesson';
import { formatClock } from '../lib/time';
import { CourseTrail } from './CourseTrail';

interface Props {
  academy: string;
  /** Null in the draft preview before the lesson is in a published course. */
  course: Course | null;
  lessonId: string;
  lessonTitle: string;
  chapters: ChapterRange[];
  chapterIndex: number;
  expanded: boolean;
  onToggle: () => void;
  onChapter: (seconds: number) => void;
}

const STATUS_TEXT = { watched: 'Watched', started: 'In progress', 'not-started': 'Not started' } as const;

/** Collapsed: the outline button and the course trail. Expanded: lessons, with this lesson's chapters. */
export function Rail({ academy, course, lessonId, lessonTitle, chapters, chapterIndex, expanded, onToggle, onChapter }: Props) {
  const chapterList = (
    <ol className="em-outline-chapters" aria-label={`Chapters in ${lessonTitle}`}>
      {chapters.map((chapter, i) => (
        <li key={chapter.id}>
          <button type="button" className="em-outline-chapter" aria-current={i === chapterIndex ? 'true' : undefined}
            onClick={() => onChapter(chapter.start_s)}>
            <span className="em-tnum">{formatClock(chapter.start_s)}</span>
            <span>{chapter.heading}</span>
          </button>
        </li>
      ))}
    </ol>
  );
  return (
    <nav className="em-rail" aria-label="Course outline" data-expanded={expanded || undefined}>
      <button type="button" className="em-outline-btn" aria-expanded={expanded} aria-controls="em-outline"
        aria-label={expanded ? 'Hide course outline' : 'Show course outline'} onClick={onToggle}>
        <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
          <path d="M1 2h14M1 7h14M1 12h14" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      {expanded && !course && (
        <div id="em-outline" className="em-outline">
          <p className="em-outline-course">{lessonTitle}</p>
          {chapterList}
        </div>
      )}
      {expanded && course && (
        <div id="em-outline" className="em-outline">
          <p className="em-outline-course">{course.title}</p>
          <ol className="em-outline-lessons">
            {course.lessons.map((lesson) => {
              const current = lesson.lesson_id === lessonId;
              return (
                <li key={lesson.lesson_id} data-current={current || undefined}>
                  <Link to={lessonPath(academy, course.slug, lesson.lesson_id, course.kind)} aria-current={current ? 'page' : undefined}
                    className="em-outline-lesson">
                    <span className="em-outline-pos em-tnum" data-status={lessonStatus(lesson)}>{lesson.position}</span>
                    <span>
                      <span className="em-outline-title">{lesson.title}</span>
                      <span className="em-outline-status">{STATUS_TEXT[lessonStatus(lesson)]}</span>
                    </span>
                  </Link>
                  {current && chapterList}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {!expanded && course && (
        <CourseTrail academy={academy} course={course} currentLessonId={lessonId} orientation="vertical" />
      )}
    </nav>
  );
}
