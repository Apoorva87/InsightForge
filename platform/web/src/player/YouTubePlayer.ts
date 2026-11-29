import { Emitter, SCRIPT_ERROR_CODE, type Player, type PlayerState, type Unsubscribe } from './Player';

// Minimal typing for the parts of the YouTube IFrame Player API we use.
interface YTPlayer {
  getDuration(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getPlaybackRate(): number;
  getPlayerState(): number;
  getIframe(): HTMLIFrameElement;
  destroy(): void;
}
interface YTNamespace {
  Player: new (element: HTMLElement, options: Record<string, unknown>) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const API_SRC = 'https://www.youtube.com/iframe_api';
let apiPromise: Promise<YTNamespace> | null = null;

function loadIframeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT!);
    };
    const script = document.createElement('script');
    script.src = API_SRC;
    script.async = true;
    script.onerror = () => {
      apiPromise = null;
      reject(new Error('YouTube IFrame API failed to load'));
    };
    document.head.append(script);
  });
  return apiPromise;
}

const STATES: Record<number, PlayerState> = { [-1]: 'unstarted', 0: 'ended', 1: 'playing', 2: 'paused', 3: 'buffering', 5: 'cued' };

/** The real adapter over the YouTube IFrame API. YouTube's own controls stay on (controls=1). */
export class YouTubePlayer implements Player {
  private yt: YTPlayer | null = null;
  private ready = false;
  private state: PlayerState = 'unstarted';
  private pendingPause = false;
  private pendingTarget: number | null = null;
  private destroyed = false;
  private readonly states = new Emitter<PlayerState>();
  private readonly errors = new Emitter<number>();
  private readonly readies = new Emitter<void>();
  private readonly rates = new Emitter<number>();

  constructor(private readonly host: HTMLElement, private readonly title: string) {}

  load(videoId: string) {
    loadIframeApi().then((YT) => {
      if (this.destroyed) return;
      const mount = document.createElement('div');
      this.host.replaceChildren(mount);
      this.yt = new YT.Player(mount, {
        videoId,
        width: '100%',
        height: '100%',
        host: 'https://www.youtube-nocookie.com',
        playerVars: { controls: 1, rel: 0, playsinline: 1, enablejsapi: 1, origin: window.location.origin },
        events: {
          onReady: () => {
            this.ready = true;
            this.yt?.getIframe().setAttribute('title', `Video: ${this.title}`);
            this.readies.emit();
          },
          onStateChange: (event: { data: number }) => {
            const state = STATES[event.data] ?? this.state;
            if (this.pendingPause && (state === 'playing' || state === 'buffering')) {
              this.pendingPause = false;
              this.yt?.pauseVideo();
              return;
            }
            this.state = state;
            this.states.emit(this.state);
          },
          onPlaybackRateChange: (event: { data: number }) => this.rates.emit(event.data),
          onError: (event: { data: number }) => this.errors.emit(event.data),
        },
      });
    }, () => {
      if (!this.destroyed) this.errors.emit(SCRIPT_ERROR_CODE);
    });
  }

  seek(seconds: number) {
    if (!this.yt || !this.ready) return;
    this.pendingTarget = seconds;
    // Seeking from a cued or unstarted video starts it. Wait for that transition
    // before pausing so the pause command does not interrupt the seek.
    this.pendingPause = this.state === 'cued' || this.state === 'unstarted';
    this.yt.seekTo(seconds, true);
  }

  play() {
    this.pendingPause = false;
    this.yt?.playVideo();
  }

  pause() {
    this.yt?.pauseVideo();
  }

  getTime() {
    if (!this.yt || !this.ready) return 0;
    const time = this.yt.getCurrentTime();
    if (this.pendingTarget !== null && Math.abs(time - this.pendingTarget) > 1) return this.pendingTarget;
    this.pendingTarget = null;
    return time;
  }

  getDuration() {
    return this.yt && this.ready ? this.yt.getDuration() : 0;
  }

  getRate() {
    return this.yt && this.ready ? this.yt.getPlaybackRate() : 1;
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
    this.destroyed = true;
    for (const emitter of [this.states, this.errors, this.readies, this.rates]) emitter.clear();
    try {
      this.yt?.destroy();
    } catch {
      // The IFrame may already be gone.
    }
    this.yt = null;
  }
}
