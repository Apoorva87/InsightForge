import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePlayer } from '../player/FakePlayer';
import { PlaybackClock } from './PlaybackClock';
import type { ProgressEvent } from '../api/types';

function setup(options: { intervals?: Array<[number, number]>; initialResume?: number } = {}) {
  const player = new FakePlayer({ duration: 320 });
  const sent: ProgressEvent[] = [];
  const clock = new PlaybackClock({
    player,
    lesson: { mediaEpoch: 1, duration: 320 },
    initialIntervals: options.intervals ?? [],
    initialResume: options.initialResume,
    write: (event) => { sent.push(event); },
  });
  player.load('M1Fixture01');
  return { player, clock, sent };
}

const watches = (sent: ProgressEvent[]) =>
  sent.filter((e) => e.kind === 'watch').map((e) => (e.kind === 'watch' ? [e.start_s, e.end_s] : null));

describe('PlaybackClock', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-11-29T00:00:00.000Z') }));
  afterEach(() => vi.useRealTimers());

  it('preserves the saved resume when a slow player opens and the lesson is closed without playback', () => {
    const player = new FakePlayer({ duration: 320, readyAfterMs: 1500 });
    let savedResume = 132.5;
    const write = vi.fn((event: ProgressEvent) => { savedResume = event.resume_s; });
    const clock = new PlaybackClock({
      player, lesson: { mediaEpoch: 1, duration: 320 }, initialIntervals: [],
      initialResume: savedResume, write,
    });
    player.load('M1Fixture01');

    player.setRate(2);
    vi.advanceTimersByTime(1499);
    clock.flushHidden();
    expect(player.getTime()).toBe(0);
    expect(clock.getSnapshot().ready).toBe(false);
    expect(write).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(clock.getSnapshot()).toMatchObject({ ready: true, time: 132.5 });
    clock.flushHidden();
    clock.destroy();
    player.destroy();
    expect(write).not.toHaveBeenCalled();
    expect(savedResume).toBe(132.5);
  });

  it('applies the latest learner seek instead of the saved resume when the player becomes ready', () => {
    const player = new FakePlayer({ duration: 320, readyAfterMs: 1500 });
    const write = vi.fn();
    const clock = new PlaybackClock({
      player, lesson: { mediaEpoch: 1, duration: 320 }, initialIntervals: [],
      initialResume: 132.5, write,
    });
    player.load('M1Fixture01');
    clock.seek(50);
    clock.seek(0);
    clock.flushHidden();
    expect(write).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1500);
    expect(clock.getSnapshot()).toMatchObject({ ready: true, time: 0 });
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'seek', resume_s: 0 }), undefined);
    clock.destroy();
    player.destroy();
  });

  it('polls every 250 ms while playing and publishes one snapshot', () => {
    const { player, clock } = setup();
    player.play();
    vi.advanceTimersByTime(1000);
    expect(clock.getSnapshot().time).toBe(1);
    expect(clock.getSnapshot().state).toBe('playing');
    vi.advanceTimersByTime(125);
    expect(clock.getSnapshot().time).toBe(1); // between polls the store holds the last poll
  });

  it('keeps the player paused when seeking while paused', () => {
    const { player, clock, sent } = setup();
    player.play();
    vi.advanceTimersByTime(2000);
    player.pause();
    clock.seek(100);
    expect(player.getState()).toBe('paused');
    expect(clock.getSnapshot()).toMatchObject({ time: 100, state: 'paused' });
    vi.advanceTimersByTime(5000);
    expect(player.getTime()).toBe(100);
    expect(sent.at(-1)).toMatchObject({ kind: 'seek', resume_s: 100 });
  });

  it('closes a watch on pause', () => {
    const { player, sent } = setup();
    player.play();
    vi.advanceTimersByTime(10_000);
    player.pause();
    expect(watches(sent)).toEqual([[0, 10]]);
    expect(sent.at(-1)).toMatchObject({ kind: 'watch', resume_s: 10 });
  });

  it('closes the segment on a seek and never counts the jump as watched', () => {
    const { player, clock, sent } = setup();
    player.play();
    vi.advanceTimersByTime(10_000);
    clock.seek(200);
    expect(sent.at(-1)).toMatchObject({ kind: 'watch', start_s: 0, end_s: 10, resume_s: 200 });
    vi.advanceTimersByTime(5000);
    player.pause();
    expect(watches(sent)).toEqual([[0, 10], [200, 205]]);
    expect(clock.getSnapshot().intervals).toEqual([[0, 10], [200, 205]]);
  });

  it('treats a jump seen only by polling (YouTube controls) as a break, not as watched', () => {
    const { player, sent } = setup();
    player.play();
    vi.advanceTimersByTime(10_000);
    player.seek(150); // the learner drags YouTube's own scrubber
    vi.advanceTimersByTime(4000);
    player.pause();
    // The jump is only seen at the next 250 ms poll, so the new segment opens at the first observed time.
    expect(watches(sent)).toEqual([[0, 10], [150.25, 154]]);
  });

  it('closes the segment on a backward step', () => {
    const { player, sent } = setup();
    player.play();
    vi.advanceTimersByTime(20_000);
    player.seek(19); // a 1 s step back, below the jump threshold
    vi.advanceTimersByTime(3000);
    player.pause();
    expect(watches(sent)).toEqual([[0, 20], [19.25, 22]]);
  });

  it('extends through normal polling at 2x', () => {
    const { player, sent } = setup();
    player.setRate(2);
    player.play();
    vi.advanceTimersByTime(10_000);
    player.pause();
    expect(watches(sent)).toEqual([[0, 20]]);
  });

  it('closes a watch every 30 s of playback and opens the next at the current time', () => {
    const { player, sent } = setup();
    player.play();
    vi.advanceTimersByTime(29_750);
    expect(watches(sent)).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(watches(sent)).toEqual([[0, 30]]);
    vi.advanceTimersByTime(35_000);
    player.pause();
    expect(watches(sent)).toEqual([[0, 30], [30, 60], [60, 65]]);
  });

  it('merges local segments with the server intervals for display', () => {
    const { player, clock } = setup({ intervals: [[0, 96], [120, 140]] });
    player.seek(130);
    player.play();
    vi.advanceTimersByTime(20_000);
    expect(clock.getSnapshot().intervals).toEqual([[0, 96], [120, 150]]);
  });

  it('writes on visibilitychange to hidden with keepalive', () => {
    const player = new FakePlayer({ duration: 320 });
    const writes: Array<{ event: ProgressEvent; keepalive: boolean }> = [];
    const clock = new PlaybackClock({
      player, lesson: { mediaEpoch: 1, duration: 320 }, initialIntervals: [],
      write: (event, options) => { writes.push({ event, keepalive: Boolean(options?.keepalive) }); },
    });
    player.load('x');
    player.play();
    vi.advanceTimersByTime(8000);
    clock.flushHidden();
    expect(writes.at(-1)).toMatchObject({ keepalive: true, event: { kind: 'watch', start_s: 0, end_s: 8 } });
  });

  it('stops polling and writing after an embed error', () => {
    const { player, clock, sent } = setup();
    player.play();
    vi.advanceTimersByTime(1000);
    const before = sent.length;
    player.fail(101);
    vi.advanceTimersByTime(40_000);
    clock.seek(50);
    expect(clock.getSnapshot().error).toBe(101);
    expect(sent.length).toBe(before);
  });

  it('writes nothing on a flush before the player is ready', () => {
    const player = new FakePlayer({ duration: 320 });
    const sent: ProgressEvent[] = [];
    const clock = new PlaybackClock({
      player, lesson: { mediaEpoch: 1, duration: 320 }, initialIntervals: [], write: (event) => { sent.push(event); },
    });
    clock.flushHidden(); // e.g. React StrictMode's first unmount, or leaving before the embed loads
    expect(sent).toEqual([]);
  });

  it('writes nothing on a flush when nothing changed since the last write, so an idle tab never undoes another device', () => {
    const { clock, sent } = setup({ initialResume: 132.4567 });
    clock.flushHidden();
    expect(sent).toEqual([]);
  });

  it('still writes a moved position on a flush', () => {
    const { player, clock, sent } = setup({ initialResume: 100 });
    player.seek(140); // moved through YouTube's own controls while paused
    clock.flushHidden();
    expect(sent).toEqual([expect.objectContaining({ kind: 'seek', resume_s: 140 })]);
  });
});

