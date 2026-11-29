import type { Cue, Interval, Lesson } from '../api/types';

/** Index of the cue with start_s <= t < end_s, or -1 (gaps, before the first cue, after the last). */
export function activeCueIndex(cues: readonly Cue[], t: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start_s <= t) lo = mid + 1;
    else hi = mid - 1;
  }
  const candidate = lo - 1;
  if (candidate < 0) return -1;
  return t < cues[candidate].end_s ? candidate : -1;
}

export interface ChapterRange {
  id: string;
  heading: string;
  index: number;
  firstCueIndex: number;
  start_s: number;
  end_s: number;
}

/** A chapter ends where the next one's first cue starts; the last ends at duration_s. */
export function chapterRanges(lesson: Pick<Lesson, 'cues' | 'chapters' | 'duration_s'>): ChapterRange[] {
  const cueIndex = new Map(lesson.cues.map((cue, i) => [cue.id, i]));
  const starts = lesson.chapters.map((chapter) => {
    const i = cueIndex.get(chapter.first_cue_id) ?? 0;
    return { chapter, i, start: lesson.cues[i]?.start_s ?? 0 };
  });
  return starts.map(({ chapter, i, start }, index) => ({
    id: chapter.id,
    heading: chapter.heading,
    index,
    firstCueIndex: i,
    start_s: start,
    end_s: index + 1 < starts.length ? starts[index + 1].start : lesson.duration_s,
  }));
}

/** Chapter containing t. Times before the first chapter map to it; times at or after the end map to the last. */
export function chapterAt(ranges: readonly ChapterRange[], t: number): number {
  if (ranges.length === 0) return -1;
  let found = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    if (ranges[i].start_s <= t) found = i;
    else break;
  }
  return found;
}

export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals
    .filter(([s, e]) => e > s)
    .map(([s, e]) => [s, e] as Interval)
    .sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

export function totalWatched(intervals: readonly Interval[]): number {
  return mergeIntervals(intervals).reduce((sum, [s, e]) => sum + (e - s), 0);
}

/** Tolerance for the 250 ms poll: a segment can stop up to one poll short of a cue's end. */
const WATCHED_TOLERANCE_S = 0.3;

/** A cue counts as watched when it lies inside one merged interval. Expects merged input. */
export function isCueWatched(cue: Cue, merged: readonly Interval[]): boolean {
  return merged.some(([s, e]) => s <= cue.start_s + WATCHED_TOLERANCE_S && cue.end_s <= e + WATCHED_TOLERANCE_S);
}
