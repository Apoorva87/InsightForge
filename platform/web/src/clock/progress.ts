import type { Interval, Progress, ProgressEvent, SeekEvent, WatchEvent } from '../api/types';

export interface LessonRef {
  /** The video identity progress belongs to (design: progress is keyed by media epoch, not revision). */
  mediaEpoch: number;
  duration: number;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number, duration: number) => round3(Math.min(duration, Math.max(0, n)));
/** A position as it would be sent: clamped to the lesson and rounded to milliseconds. */
export const wirePosition = clamp;

// Key order matters for byte-for-byte comparison with the contract in EDUMENTOR_V2_UI_SLICE.md.
export function seekEvent(lesson: LessonRef, resume: number, now = new Date()): SeekEvent {
  return {
    kind: 'seek',
    media_epoch: lesson.mediaEpoch,
    resume_s: clamp(resume, lesson.duration),
    event_time: now.toISOString(),
  };
}

/** A watch for a closed segment, or null when the segment is empty after rounding. */
export function watchEvent(lesson: LessonRef, resume: number, [start, end]: Interval, now = new Date()): WatchEvent | null {
  const start_s = clamp(start, lesson.duration);
  const end_s = clamp(end, lesson.duration);
  if (!(end_s > start_s)) return null;
  return {
    kind: 'watch',
    media_epoch: lesson.mediaEpoch,
    resume_s: clamp(resume, lesson.duration),
    event_time: now.toISOString(),
    start_s,
    end_s,
  };
}

export interface SendResult {
  status: number;
  body: unknown;
}

export interface ProgressQueueOptions {
  send: (event: ProgressEvent, options: { keepalive: boolean }) => Promise<SendResult>;
  onProgress?: (progress: Progress) => void;
  /** 409: the lesson's video changed under this tab; reload the lesson (it carries the notice). */
  onVideoChanged?: () => void;
  /** A response named a newer lesson revision than the one shown: a correction landed. */
  onCorrection?: (revision: number) => void;
  /** The lesson revision this tab is showing. */
  heldRevision?: () => number;
  /** 404: access was lost; show the unavailable page. */
  onUnavailable?: () => void;
}

interface Pending {
  event: ProgressEvent;
  keepalive: boolean;
}

/**
 * Serialises progress writes per tab: at most one PUT in flight. While one is in flight, pending seeks
 * collapse to the newest (every event carries resume_s, so a newer one supersedes them), while pending
 * watches are all kept, because each carries an interval the server can't reconstruct.
 */
export class ProgressQueue {
  private pending: Pending[] = [];
  private inFlight = false;
  private disabled = false;

  constructor(private readonly options: ProgressQueueOptions) {}

  enqueue(event: ProgressEvent, { keepalive = false }: { keepalive?: boolean } = {}) {
    if (this.disabled) return;
    if (event.kind === 'seek') this.pending = this.pending.filter((p) => p.event.kind !== 'seek');
    this.pending.push({ event, keepalive });
    void this.pump();
  }

  disable() {
    this.disabled = true;
    this.pending = [];
  }

  get size() {
    return this.pending.length + (this.inFlight ? 1 : 0);
  }

  private async pump() {
    if (this.inFlight) return;
    const next = this.pending.shift();
    if (!next) return;
    this.inFlight = true;
    try {
      const result = await this.options.send(next.event, { keepalive: next.keepalive });
      if (this.disabled) return;
      if (result.status === 200) {
        const progress = result.body as Progress;
        this.options.onProgress?.(progress);
        const held = this.options.heldRevision?.();
        if (typeof progress.revision === 'number' && held !== undefined && progress.revision > held) this.options.onCorrection?.(progress.revision);
      } else if (result.status === 409) {
        this.disable();
        this.options.onVideoChanged?.();
      } else if (result.status === 404) {
        this.disable();
        this.options.onUnavailable?.();
      }
      // 422 (position outside the duration) can't happen with clamped positions; it is dropped.
    } catch {
      // A network failure drops this write; the next one carries the newer position.
    } finally {
      this.inFlight = false;
      if (!this.disabled) void this.pump();
    }
  }
}
