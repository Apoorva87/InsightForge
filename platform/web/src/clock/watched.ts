import type { Interval } from '../api/types';

/**
 * Builds watched segments from polled times. A segment starts on PLAYING and extends while consecutive
 * polls advance by at most 2 x interval x rate + 0.5 s. A larger jump or any backward step closes it,
 * so a seek is never counted as watched.
 */
export class SegmentTracker {
  private open: { start: number; last: number } | null = null;

  constructor(private readonly pollMs: number) {}

  get current(): Interval | null {
    return this.open ? [this.open.start, this.open.last] : null;
  }

  /** Records a poll. Returns the segment it closed, if any. */
  observe(t: number, { playing, rate }: { playing: boolean; rate: number }): Interval | null {
    if (!this.open) {
      if (playing) this.open = { start: t, last: t };
      return null;
    }
    const delta = t - this.open.last;
    const limit = 2 * (this.pollMs / 1000) * rate + 0.5;
    if (delta < 0 || delta > limit) {
      const closed = this.close();
      if (playing) this.open = { start: t, last: t };
      return closed;
    }
    this.open.last = t;
    return playing ? null : this.close();
  }

  /** Extends the open segment to t when that is a continuous step, then closes it (for seeks and flushes). */
  cut(t: number, rate: number): Interval | null {
    if (!this.open) return null;
    const delta = t - this.open.last;
    if (delta >= 0 && delta <= 2 * (this.pollMs / 1000) * rate + 0.5) this.open.last = t;
    return this.close();
  }

  /** Starts a new segment at t (after a periodic flush while still playing). */
  reopen(t: number) {
    this.open = { start: t, last: t };
  }

  close(): Interval | null {
    const open = this.open;
    this.open = null;
    if (!open || !(open.last > open.start)) return null;
    return [open.start, open.last];
  }
}
