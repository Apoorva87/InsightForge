import type { KeyboardEvent, PointerEvent } from 'react';
import type { Interval } from '../api/types';
import type { ChapterRange } from '../lib/lesson';
import { totalWatched } from '../lib/lesson';
import { formatClock, spokenTime } from '../lib/time';

interface Props {
  time: number;
  duration: number;
  intervals: Interval[];
  chapters: ChapterRange[];
  chapterIndex: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}

const STEP_S = 5;
const pct = (n: number, duration: number) => `${(Math.min(duration, Math.max(0, n)) / duration) * 100}%`;

export function previousChapterStart(chapters: ChapterRange[], t: number) {
  const earlier = chapters.filter((c) => c.start_s < t - 1);
  return earlier.length ? earlier[earlier.length - 1].start_s : 0;
}

export function nextChapterStart(chapters: ChapterRange[], t: number) {
  return chapters.find((c) => c.start_s > t + 0.01)?.start_s ?? null;
}

/** The time ruler: a keyboard slider over the watched track, chapter ticks and playhead. */
export function TimeRuler({ time, duration, intervals, chapters, chapterIndex, disabled, onSeek }: Props) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    let target: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        target = event.shiftKey ? nextChapterStart(chapters, time) : time + STEP_S;
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        target = event.shiftKey ? previousChapterStart(chapters, time) : time - STEP_S;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = duration;
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target !== null) onSeek(Math.min(duration, Math.max(0, target)));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onSeek(((event.clientX - rect.left) / rect.width) * duration);
  };

  return (
    <div className="em-ruler-wrap">
      <div className="em-ruler-head em-tnum">
        <span><b>{formatClock(time)}</b> of {formatClock(duration)}</span>
        <span>Watched {formatClock(totalWatched(intervals))} of {formatClock(duration)}</span>
      </div>
      <div
        className="em-ruler"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Lesson timeline"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={Math.round(time)}
        aria-valuetext={`${spokenTime(time)} of ${spokenTime(duration)}`}
        aria-disabled={disabled || undefined}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
      >
        <div className="em-ruler-base" />
        {intervals.map(([s, e]) => (
          <div key={`${s}-${e}`} className="em-ruler-watched" style={{ left: pct(s, duration), width: pct(e - s, duration) }} />
        ))}
        {chapters.slice(1).map((c) => (
          <div key={c.id} className="em-ruler-tick" style={{ left: pct(c.start_s, duration) }} />
        ))}
        <div className="em-ruler-playhead" style={{ left: pct(time, duration) }} />
      </div>
      <div className="em-ruler-chapters" aria-hidden="true">
        {chapters.map((c, i) => (
          <span key={c.id} data-current={i === chapterIndex || undefined} style={{ width: pct(c.end_s - c.start_s, duration) }}>
            {i + 1} {c.heading}
          </span>
        ))}
      </div>
    </div>
  );
}
