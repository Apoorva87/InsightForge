// The playback boundary. Everything above this interface (clock, ruler, transcript, notes) works the same
// with YouTubePlayer in the browser and FakePlayer in tests and fixture screenshots.
export type PlayerState = 'unstarted' | 'cued' | 'playing' | 'paused' | 'buffering' | 'ended';

/** YouTube IFrame API error codes that mean the video can't play in this embed. */
export const EMBED_ERROR_CODES = [2, 5, 100, 101, 150] as const;
/** The owner disallowed embedding (101, 150): offer "Watch on YouTube". */
export const OFFSITE_ERROR_CODES = [101, 150] as const;
/** Our own code for "the IFrame API script couldn't load" (offline, blocked). */
export const SCRIPT_ERROR_CODE = 0;

export type Unsubscribe = () => void;

export interface Player {
  load(videoId: string): void;
  /** Seeks without changing play state: a paused player stays paused. */
  seek(seconds: number): void;
  play(): void;
  pause(): void;
  getTime(): number;
  getRate(): number;
  /** Video length in seconds, once known; 0 before. */
  getDuration(): number;
  getState(): PlayerState;
  onState(listener: (state: PlayerState) => void): Unsubscribe;
  onError(listener: (code: number) => void): Unsubscribe;
  /** Fires once the player accepts commands; fires immediately if it already does. */
  onReady(listener: () => void): Unsubscribe;
  onRate(listener: (rate: number) => void): Unsubscribe;
  destroy(): void;
}

export class Emitter<T> {
  private listeners = new Set<(value: T) => void>();
  on(listener: (value: T) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(value: T) {
    for (const listener of [...this.listeners]) listener(value);
  }
  clear() {
    this.listeners.clear();
  }
}
