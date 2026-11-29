import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePlayer } from './FakePlayer';

describe('FakePlayer', () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-11-29T00:00:00.000Z') }));
  afterEach(() => vi.useRealTimers());

  it('is ready and cued after load, at time 0', () => {
    const player = new FakePlayer({ duration: 320 });
    const ready = vi.fn();
    player.onReady(ready);
    player.load('M1Fixture01');
    expect(ready).toHaveBeenCalledOnce();
    expect(player.getState()).toBe('cued');
    expect(player.getTime()).toBe(0);
  });

  it('advances only while playing, scaled by rate', () => {
    const player = new FakePlayer({ duration: 320 });
    player.load('x');
    vi.advanceTimersByTime(5000);
    expect(player.getTime()).toBe(0);
    player.play();
    vi.advanceTimersByTime(4000);
    expect(player.getTime()).toBe(4);
    player.setRate(2);
    vi.advanceTimersByTime(1000);
    expect(player.getTime()).toBe(6);
    player.pause();
    vi.advanceTimersByTime(3000);
    expect(player.getTime()).toBe(6);
  });

  it('keeps its state on seek and clamps to the duration', () => {
    const player = new FakePlayer({ duration: 320 });
    player.load('x');
    player.play();
    player.pause();
    player.seek(500);
    expect(player.getTime()).toBe(320);
    expect(player.getState()).toBe('paused');
    player.seek(-3);
    expect(player.getTime()).toBe(0);
  });

  it('ends at the duration', () => {
    const player = new FakePlayer({ duration: 10 });
    const states: string[] = [];
    player.onState((s) => states.push(s));
    player.load('x');
    player.play();
    vi.advanceTimersByTime(12_000);
    expect(player.getTime()).toBe(10);
    expect(player.getState()).toBe('ended');
    expect(states).toEqual(['cued', 'playing', 'ended']);
  });

  it('reports embed errors', () => {
    const player = new FakePlayer({ duration: 10 });
    const onError = vi.fn();
    player.onError(onError);
    player.fail(150);
    expect(onError).toHaveBeenCalledWith(150);
  });
});
