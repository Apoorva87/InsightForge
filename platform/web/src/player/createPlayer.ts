import { FakePlayer } from './FakePlayer';
import type { Player } from './Player';
import { YouTubePlayer } from './YouTubePlayer';

export type PlayerMode = 'youtube' | 'fake';

export type ProbeResult = { duration_s: number } | { error: number };

export interface PlayerFactory {
  mode: PlayerMode;
  create(host: HTMLElement, lesson: { title: string; duration_s: number }): Player;
  /**
   * Loads a video into `host` as a preview and reports its length, or the embed error. The length comes
   * from the player (work order rule 7). Call the returned destroy when the preview goes away.
   */
  probe(host: HTMLElement, videoId: string): { result: Promise<ProbeResult>; destroy: () => void };
}

/**
 * In fake mode every video is 10:00 long, except this ID, which can't be embedded (error 150), and the real
 * InsightForge example lesson, which reports its real length so package checks behave as they will live.
 */
export const FAKE_BLOCKED_ID = 'NoEmbed0150';
export const FAKE_PROBE_DURATION = 600;
const FAKE_KNOWN_DURATIONS: Record<string, number> = { LPZh9BOjkQs: 478 };

export function fakeProbe(host: HTMLElement, videoId: string) {
  const label = document.createElement('span');
  label.className = 'em-fake-preview';
  label.textContent = `Fixture video ${videoId}`;
  host.replaceChildren(label);
  const result: Promise<ProbeResult> = Promise.resolve(videoId === FAKE_BLOCKED_ID ? { error: 150 } : { duration_s: FAKE_KNOWN_DURATIONS[videoId] ?? FAKE_PROBE_DURATION });
  return { result, destroy: () => label.remove() };
}

function youtubeProbe(host: HTMLElement, videoId: string) {
  const player = new YouTubePlayer(host, 'Preview');
  let timer: ReturnType<typeof setInterval> | null = null;
  const result = new Promise<ProbeResult>((resolve) => {
    player.onError((code) => resolve({ error: code }));
    player.onReady(() => {
      // A cued video usually knows its length at onReady; poll briefly in case it doesn't yet.
      let tries = 0;
      const read = () => {
        const duration = player.getDuration();
        if (duration > 0 || tries >= 40) {
          if (timer) clearInterval(timer);
          resolve(duration > 0 ? { duration_s: Math.round(duration * 1000) / 1000 } : { error: 0 });
          return true;
        }
        tries += 1;
        return false;
      };
      if (!read()) timer = setInterval(read, 250);
    });
  });
  player.load(videoId);
  return { result, destroy: () => { if (timer) clearInterval(timer); player.destroy(); } };
}

declare global {
  interface Window {
    /** Dev-only handle on the fixture player, for Playwright. */
    __emPlayer?: FakePlayer;
  }
}

export const youtubeFactory: PlayerFactory = {
  mode: 'youtube',
  create: (host, lesson) => new YouTubePlayer(host, lesson.title),
  probe: youtubeProbe,
};

function makeFakeFactory(readyAfterMs: number): PlayerFactory {
  return {
    mode: 'fake',
    create: (_host, lesson) => {
      const player = new FakePlayer({ duration: lesson.duration_s, readyAfterMs });
      if (import.meta.env.DEV) window.__emPlayer = player;
      return player;
    },
    probe: fakeProbe,
  };
}

export const fakeFactory = makeFakeFactory(0);
const slowFakeFactory = makeFakeFactory(1500);

/** `?player=fake` selects the fixture clock, in dev builds only. Read once at boot. */
export function factoryFromLocation(location: Location = window.location): PlayerFactory {
  const params = new URLSearchParams(location.search);
  if (import.meta.env.DEV && params.get('player') === 'fake') {
    return params.get('ready') === 'slow' ? slowFakeFactory : fakeFactory;
  }
  return youtubeFactory;
}
