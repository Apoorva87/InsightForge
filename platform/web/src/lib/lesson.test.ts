import { describe, expect, it } from 'vitest';
import lesson from '../fixtures/lesson.json';
import type { Lesson } from '../api/types';
import { activeCueIndex, chapterAt, chapterRanges, isCueWatched, mergeIntervals, totalWatched } from './lesson';

const fixture = lesson as Lesson;

describe('activeCueIndex', () => {
  it('returns the cue whose start <= t < end', () => {
    expect(activeCueIndex(fixture.cues, 0)).toBe(0);
    expect(activeCueIndex(fixture.cues, 5.99)).toBe(0);
    expect(activeCueIndex(fixture.cues, 8)).toBe(1);
    expect(activeCueIndex(fixture.cues, 317.9)).toBe(39);
  });

  it('returns -1 inside a gap, including at a cue end', () => {
    expect(activeCueIndex(fixture.cues, 6)).toBe(-1);
    expect(activeCueIndex(fixture.cues, 7.5)).toBe(-1);
    expect(activeCueIndex(fixture.cues, 318)).toBe(-1);
    expect(activeCueIndex(fixture.cues, 319.9)).toBe(-1);
  });

  it('returns -1 before the first cue and with no cues', () => {
    expect(activeCueIndex([{ id: 'c', start_s: 3, end_s: 4, text: 'x' }], 1)).toBe(-1);
    expect(activeCueIndex([], 1)).toBe(-1);
  });
});

describe('chapterRanges', () => {
  it('ends each chapter where the next begins and the last at duration', () => {
    expect(chapterRanges(fixture).map((c) => [c.start_s, c.end_s, c.firstCueIndex])).toEqual([
      [0, 80, 0], [80, 160, 10], [160, 240, 20], [240, 320, 30],
    ]);
  });

  it('finds the chapter for any time, including gaps', () => {
    const ranges = chapterRanges(fixture);
    expect(chapterAt(ranges, 0)).toBe(0);
    expect(chapterAt(ranges, 79.9)).toBe(0);
    expect(chapterAt(ranges, 80)).toBe(1);
    expect(chapterAt(ranges, 319)).toBe(3);
    expect(chapterAt(ranges, 320)).toBe(3);
  });
});

describe('watched intervals', () => {
  it('merges overlapping and touching intervals', () => {
    expect(mergeIntervals([[120, 140], [0, 50], [40, 96], [96, 100]])).toEqual([[0, 100], [120, 140]]);
  });

  it('totals the merged length', () => {
    expect(totalWatched([[0, 96], [120, 140], [90, 100]])).toBe(120);
  });

  it('counts a cue as watched only when it lies inside the intervals', () => {
    const intervals = mergeIntervals([[0, 96], [120, 140]]);
    expect(isCueWatched({ id: 'a', start_s: 88, end_s: 94, text: '' }, intervals)).toBe(true);
    expect(isCueWatched({ id: 'b', start_s: 96, end_s: 102, text: '' }, intervals)).toBe(false);
    expect(isCueWatched({ id: 'c', start_s: 136, end_s: 142, text: '' }, intervals)).toBe(false);
  });
});
