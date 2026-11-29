import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { paths } from '../api/client';
import type { CourseLesson, LibraryItem, LibraryQuiz } from '../api/types';
import { lessonStatus } from '../lib/course';
import { formatClock } from '../lib/time';

type TileProps = {
  title: string;
  href: string;
  youtubeId?: string | null;
  badge?: string;
  metadata?: string;
  status?: ReactNode;
  collection?: boolean;
  hosted?: boolean;
};

export function LibraryTile({ title, href, youtubeId, badge, metadata, status, collection, hosted }: TileProps) {
  const id = useId();
  const props = {
    className: 'em-library-card',
    'aria-labelledby': id,
    'aria-describedby': [badge && id + '-badge', metadata && id + '-meta', status && id + '-status'].filter(Boolean).join(' ') || undefined,
  };
  const content = <>
    <span className={collection ? 'em-tile-cover em-tile-stack' : 'em-tile-cover'}>
      <span className="em-tile-image">
        <span className="em-tile-play" aria-hidden="true" />
        {youtubeId && <img key={youtubeId} className="em-library-thumb"
          src={`https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/mqdefault.jpg`}
          alt="" width={320} height={180} loading="lazy" decoding="async" referrerPolicy="no-referrer"
          onError={e => { e.currentTarget.hidden = true; }} />}
        {badge && <span id={id + '-badge'} className="em-tile-badge em-tnum">{badge}</span>}
      </span>
    </span>
    <span className="em-library-text">
      <span id={id} className="em-library-title">{title}</span>
      {metadata && <span id={id + '-meta'} className="em-library-meta">{metadata}</span>}
      {status && <span id={id + '-status'} className="em-library-status">{status}</span>}
    </span>
  </>;
  return hosted ? <a href={href} {...props}>{content}</a> : <Link to={href} {...props}>{content}</Link>;
}

type LessonTileProps = { academy: string } & (
  { libraryItem: LibraryItem; lesson?: undefined; courseHref?: undefined } |
  { libraryItem?: LibraryItem; lesson: CourseLesson; courseHref: string }
);

export function LessonTile(props: LessonTileProps) {
  const { academy, lesson, libraryItem } = props;
  const { lesson_id, title, youtube_id, duration_s } = props.lesson ? props.lesson : props.libraryItem;
  const quiz = libraryItem?.quiz;
  const progress = lesson && lessonStatus(lesson);
  const metadata = [
    lesson && `Lesson ${lesson.position}`,
    libraryItem?.channel,
    progress === 'watched' ? 'Watched' : progress === 'started' ? 'In progress' : null,
    quiz && `${quiz.graded_count} ${quiz.graded_count === 1 ? 'question' : 'questions'}`,
  ].filter(Boolean).join(' · ');
  return <LibraryTile title={title} youtubeId={youtube_id}
    href={props.lesson && !libraryItem ? props.courseHref : paths.lessonView(academy, lesson_id)} hosted={!!libraryItem}
    badge={Number.isFinite(duration_s) && duration_s > 0 ? formatClock(duration_s) : undefined}
    metadata={metadata} status={quiz && <QuizStatus quiz={quiz} />} />;
}

export function QuizStatus({ quiz }: { quiz: LibraryQuiz }) {
  const { best } = quiz;
  if (!best) return <span className="em-pill">Quiz not taken</span>;
  const score = `${best.score} of ${best.total}`;
  return best.passed
    ? <span className="em-pill em-tnum" data-tone="ok">Passed · {score}</span>
    : <span className="em-pill em-tnum" data-tone="clay">Quiz not passed · best {score}</span>;
}
