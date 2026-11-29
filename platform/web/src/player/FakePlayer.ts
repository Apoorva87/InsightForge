import { Emitter, type Player, type PlayerState, type Unsubscribe } from './Player';

/**
 * A deterministic player. Media time advances from an injected wall clock (Date.now by default, which
 * Vitest's and Playwright's fake timers control) while playing, scaled by the rate.
 */
export class FakePlayer implements Player {
  readonly duration: number;
  videoId: string | null = null;
  private readonly now: () => number;
  private readonly readyAfterMs: number;
  private base = 0;
  private anchor = 0;
  private state: PlayerState = 'unstarted';
  private rate = 1;
  private ready = false;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly states = new Emitter<PlayerState>();
  private readonly errors = new Emitter<number>();
  private readonly readies = new Emitter<void>();
  private readonly rates = new Emitter<number>();

  constructor(options: { duration: number; now?: () => number; readyAfterMs?: number }) {
    this.duration = options.duration;
    this.now = options.now ?? (() => Date.now());
    this.readyAfterMs = options.readyAfterMs ?? 0;
  }

  load(videoId: string) {
    this.clearReady();
    this.clearEnd();
    this.videoId = videoId;
    this.base = 0;
    this.ready = false;
    const finish = () => {
      this.readyTimer = null;
      this.ready = true;
      this.setState('cued');
      this.readies.emit();
    };
    if (this.readyAfterMs > 0) {
      this.setState('unstarted');
      this.readyTimer = setTimeout(finish, this.readyAfterMs);
    } else {
      finish();
    }
  }

  play() {
    if (!this.ready || this.state === 'playing') return;
    if (this.state === 'ended') this.base = 0;
    this.anchor = this.now();
    this.setState('playing');
    this.scheduleEnd();
  }

  pause() {
    if (this.state !== 'playing') return;
    this.base = this.rawTime();
    this.clearEnd();
    this.setState('paused');
  }

  seek(seconds: number) {
    this.base = Math.min(this.duration, Math.max(0, seconds));
    this.anchor = this.now();
    if (this.state === 'playing') this.scheduleEnd();
  }

  setRate(rate: number) {
    this.base = this.rawTime();
    this.anchor = this.now();
    this.rate = rate;
    if (this.state === 'playing') this.scheduleEnd();
    this.rates.emit(rate);
  }

  /** Simulates an embed error from the IFrame API. */
  fail(code: number) {
    this.clearEnd();
    this.errors.emit(code);
  }

  getTime() {
    return this.ready ? this.rawTime() : 0;
  }

  getDuration() {
    return this.duration;
  }

  getRate() {
    return this.rate;
  }

  getState() {
    return this.state;
  }

  onState(listener: (state: PlayerState) => void): Unsubscribe {
    return this.states.on(listener);
  }

  onError(listener: (code: number) => void): Unsubscribe {
    return this.errors.on(listener);
  }

  onReady(listener: () => void): Unsubscribe {
    if (this.ready) listener();
    return this.readies.on(listener);
  }

  onRate(listener: (rate: number) => void): Unsubscribe {
    return this.rates.on(listener);
  }

  destroy() {
    this.clearReady();
    this.clearEnd();
    for (const emitter of [this.states, this.errors, this.readies, this.rates]) emitter.clear();
  }

  private clearReady() {
    if (this.readyTimer !== null) clearTimeout(this.readyTimer);
    this.readyTimer = null;
  }

  private rawTime() {
    if (this.state !== 'playing') return this.base;
    const t = this.base + ((this.now() - this.anchor) / 1000) * this.rate;
    return Math.min(this.duration, t);
  }

  private setState(state: PlayerState) {
    this.state = state;
    this.states.emit(state);
  }

  private scheduleEnd() {
    this.clearEnd();
    const remainingMs = ((this.duration - this.base) / this.rate) * 1000;
    this.endTimer = setTimeout(() => {
      this.base = this.duration;
      this.endTimer = null;
      this.setState('ended');
    }, Math.max(0, remainingMs));
  }

  private clearEnd() {
    if (this.endTimer !== null) clearTimeout(this.endTimer);
    this.endTimer = null;
  }
}
