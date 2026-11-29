import type { Interval, ProgressEvent } from '../api/types';
import { mergeIntervals } from '../lib/lesson';
import type { Player, PlayerState, Unsubscribe } from '../player/Player';
import { seekEvent, watchEvent, wirePosition, type LessonRef } from './progress';
import { SegmentTracker } from './watched';

export interface ClockSnapshot {
  time: number;
  state: PlayerState;
  rate: number;
  ready: boolean;
  /** The embed error code, or null. */
  error: number | null;
  /** Server intervals merged with this tab's closed and open segments. */
  intervals: Interval[];
}

export interface ClockOptions {
  player: Player;
  lesson: LessonRef;
  initialIntervals: Interval[];
  initialResume?: number;
  write: (event: ProgressEvent, options?: { keepalive?: boolean }) => void;
  pollMs?: number;
  flushEveryMs?: number;
  now?: () => number;
  /** Draft preview: track time but never write progress. */
  writesEnabled?: boolean;
}

/**
 * The one clock. Polls the player every 250 ms while playing and once after every seek, rate change and
 * state change; the ruler, transcript, outline and notes all read this store.
 */
export class PlaybackClock {
  private readonly player: Player;
  private readonly lesson: LessonRef;
  private readonly write: ClockOptions['write'];
  private readonly pollMs: number;
  private readonly flushEveryMs: number;
  private readonly now: () => number;
  private readonly tracker: SegmentTracker;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribers: Unsubscribe[] = [];
  private known: Interval[];
  private closed: Interval[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private segmentOpenedAt: number | null = null;
  private lastWrittenResume: number | null = null;
  private pendingSeek: number | null = null;
  private writesEnabled: boolean;
  private snapshot: ClockSnapshot;

  constructor(options: ClockOptions) {
    this.player = options.player;
    this.lesson = options.lesson;
    this.write = options.write;
    this.pollMs = options.pollMs ?? 250;
    this.flushEveryMs = options.flushEveryMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
    this.writesEnabled = options.writesEnabled ?? true;
    this.tracker = new SegmentTracker(this.pollMs);
    this.known = mergeIntervals(options.initialIntervals);
    this.snapshot = {
      time: 0, state: 'unstarted', rate: 1, ready: false, error: null, intervals: this.known,
    };
    this.unsubscribers.push(
      this.player.onState((state) => this.handleState(state)),
      this.player.onRate(() => this.poll()),
      this.player.onError((code) => this.handleError(code)),
      this.player.onReady(() => this.handleReady(options.initialResume)),
    );
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  /** A learner seek (transcript, ruler, outline, notes). Closes the open segment first. */
  seek(seconds: number) {
    if (this.snapshot.error !== null) return;
    const target = Math.min(this.lesson.duration, Math.max(0, seconds));
    if (!this.snapshot.ready) {
      this.pendingSeek = target;
      return;
    }
    const segment = this.tracker.cut(this.player.getTime(), this.player.getRate());
    this.segmentOpenedAt = null;
    this.player.seek(target);
    if (segment) this.closed.push(segment);
    this.emitWrite(segment, target);
    this.poll();
  }

  /**
   * visibilitychange to hidden, and unmount: send what changed, with keepalive. Before the player is ready
   * there is no real position, and with nothing new an idle tab must not overwrite another device's resume
   * (the server keeps the last write it receives).
   */
  flushHidden() {
    if (this.snapshot.error !== null || !this.snapshot.ready) return;
    const t = this.player.getTime();
    const segment = this.tracker.cut(t, this.player.getRate());
    if (segment) this.closed.push(segment);
    this.emitWrite(segment, t, { keepalive: true });
    if (this.player.getState() === 'playing') this.openSegment(t);
    this.publish();
  }

  /** Adopts the server's merged progress (union, so in-flight local segments are never lost). */
  adoptServerIntervals(intervals: Interval[]) {
    this.known = mergeIntervals([...this.known, ...intervals]);
    this.publish();
  }

  disableWrites() {
    this.writesEnabled = false;
  }

  destroy() {
    this.stopTimer();
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.listeners.clear();
  }

  private handleReady(initialResume?: number) {
    if (this.snapshot.ready || this.snapshot.error !== null) return;
    // The saved position is the baseline. Opening alone must not rewrite it.
    this.lastWrittenResume = wirePosition(initialResume ?? 0, this.lesson.duration);
    const target = this.pendingSeek ?? initialResume;
    if (target !== undefined) {
      this.player.seek(Math.min(this.lesson.duration, Math.max(0, target)));
    }
    if (this.snapshot.error !== null) return;
    this.snapshot = { ...this.snapshot, ready: true };
    if (this.pendingSeek !== null) {
      this.emitWrite(null, this.pendingSeek);
      this.pendingSeek = null;
    }
    this.handleState(this.player.getState());
  }

  private handleState(state: PlayerState) {
    if (!this.snapshot.ready || this.snapshot.error !== null) return;
    const active = state === 'playing' || state === 'buffering';
    if (active) this.startTimer();
    else this.stopTimer();
    this.poll(state);
  }

  private handleError(code: number) {
    this.stopTimer();
    this.tracker.close();
    this.writesEnabled = false;
    this.update({ error: code });
  }

  private poll(state: PlayerState = this.player.getState()) {
    if (!this.snapshot.ready || this.snapshot.error !== null) return;
    const t = this.player.getTime();
    const rate = this.player.getRate();
    const playing = state === 'playing';
    const active = playing || state === 'buffering';
    const wasOpen = this.tracker.current !== null;
    const closed = this.tracker.observe(t, { playing: active, rate });
    if (closed) {
      this.closed.push(closed);
      this.emitWrite(closed, t);
      this.segmentOpenedAt = null;
    } else if (!active && state === 'paused') {
      this.emitWrite(null, t);
    }
    if (this.tracker.current && (!wasOpen || closed)) this.segmentOpenedAt = this.now();
    if (active && this.segmentOpenedAt !== null && this.now() - this.segmentOpenedAt >= this.flushEveryMs) {
      const segment = this.tracker.cut(t, rate);
      if (segment) {
        this.closed.push(segment);
        this.emitWrite(segment, t);
      }
      this.openSegment(t);
    }
    this.update({ time: t, state, rate });
  }

  private openSegment(t: number) {
    this.tracker.reopen(t);
    this.segmentOpenedAt = this.now();
  }

  private emitWrite(segment: Interval | null, resume: number, options?: { keepalive?: boolean }) {
    if (!this.snapshot.ready || !this.writesEnabled) return;
    const watch = segment ? watchEvent(this.lesson, resume, segment) : null;
    if (watch) {
      this.write(watch, options);
      this.lastWrittenResume = watch.resume_s;
      return;
    }
    const seek = seekEvent(this.lesson, resume);
    if (seek.resume_s === this.lastWrittenResume) return;
    this.write(seek, options);
    this.lastWrittenResume = seek.resume_s;
  }

  private startTimer() {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.poll(), this.pollMs);
  }

  private stopTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private update(patch: Partial<ClockSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.publish();
  }

  private publish() {
    const open = this.tracker.current;
    const intervals = mergeIntervals([...this.known, ...this.closed, ...(open && open[1] > open[0] ? [open] : [])]);
    const same = intervals.length === this.snapshot.intervals.length
      && intervals.every(([s, e], i) => s === this.snapshot.intervals[i][0] && e === this.snapshot.intervals[i][1]);
    if (!same) this.snapshot = { ...this.snapshot, intervals };
    for (const listener of [...this.listeners]) listener();
  }
}
