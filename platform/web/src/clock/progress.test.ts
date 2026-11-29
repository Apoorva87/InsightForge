import { describe, expect, it, vi } from 'vitest';
import { ProgressQueue, seekEvent, watchEvent, type SendResult } from './progress';

const at = new Date('2026-11-29T00:41:00.000Z');
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('progress payloads', () => {
  it('builds a seek with exactly the contract keys, in order', () => {
    const event = seekEvent({ mediaEpoch: 1, duration: 320 }, 140.2, at);
    expect(Object.keys(event)).toEqual(['kind', 'media_epoch', 'resume_s', 'event_time']);
    expect(JSON.stringify(event)).toBe(
      '{"kind":"seek","media_epoch":1,"resume_s":140.2,"event_time":"2026-11-29T00:41:00.000Z"}');
  });

  it('builds a watch with exactly the contract keys, in order', () => {
    const event = watchEvent({ mediaEpoch: 1, duration: 320 }, 140.2, [110, 140.2], at)!;
    expect(Object.keys(event)).toEqual(['kind', 'media_epoch', 'resume_s', 'event_time', 'start_s', 'end_s']);
    expect(JSON.stringify(event)).toBe(
      '{"kind":"watch","media_epoch":1,"resume_s":140.2,"event_time":"2026-11-29T00:41:00.000Z","start_s":110,"end_s":140.2}');
  });

  it('uses a UTC ISO time with milliseconds', () => {
    expect(seekEvent({ mediaEpoch: 1, duration: 320 }, 1).event_time).toMatch(ISO_MS);
  });

  it('clamps positions to the duration and rounds to milliseconds', () => {
    expect(seekEvent({ mediaEpoch: 2, duration: 320 }, 321.5, at).resume_s).toBe(320);
    expect(seekEvent({ mediaEpoch: 2, duration: 320 }, -1, at).resume_s).toBe(0);
    expect(watchEvent({ mediaEpoch: 2, duration: 320 }, 10.00049, [1.23456, 10.00049], at)).toMatchObject(
      { resume_s: 10, start_s: 1.235, end_s: 10 });
  });

  it('returns no watch for an empty segment', () => {
    expect(watchEvent({ mediaEpoch: 1, duration: 320 }, 5, [5, 5.0004], at)).toBeNull();
  });
});

function deferredSender() {
  const calls: Array<{ body: unknown; keepalive: boolean; resolve: (r: SendResult) => void }> = [];
  const send = vi.fn((body: unknown, options: { keepalive: boolean }) =>
    new Promise<SendResult>((resolve) => calls.push({ body, keepalive: options.keepalive, resolve })));
  return { calls, send };
}

const ok = (resume_s: number): SendResult => ({ status: 200, body: { resume_s, event_time: at.toISOString(), watched_intervals: [] } });
const lesson = { mediaEpoch: 1, duration: 320 };

describe('ProgressQueue', () => {
  it('reports a correction when the response carries a newer lesson revision', async () => {
    const onCorrection = vi.fn();
    const responses: SendResult[] = [
      { status: 200, body: { resume_s: 1, event_time: at.toISOString(), watched_intervals: [], revision: 1 } },
      { status: 200, body: { resume_s: 2, event_time: at.toISOString(), watched_intervals: [], revision: 2 } },
    ];
    const queue = new ProgressQueue({ send: async () => responses.shift()!, onCorrection, heldRevision: () => 1 });
    queue.enqueue(seekEvent(lesson, 1, at));
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(onCorrection).not.toHaveBeenCalled();
    queue.enqueue(seekEvent(lesson, 2, at));
    await vi.waitFor(() => expect(onCorrection).toHaveBeenCalledWith(2));
  });

  it('never has two writes in flight', async () => {
    const { calls, send } = deferredSender();
    const queue = new ProgressQueue({ send });
    queue.enqueue(seekEvent(lesson, 1, at));
    queue.enqueue(watchEvent(lesson, 5, [1, 5], at)!);
    expect(send).toHaveBeenCalledTimes(1);
    calls[0].resolve(ok(1));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect((calls[1].body as { kind: string }).kind).toBe('watch');
  });

  it('collapses pending seeks to the newest but keeps every pending watch', async () => {
    const { calls, send } = deferredSender();
    const queue = new ProgressQueue({ send });
    queue.enqueue(seekEvent(lesson, 1, at));
    queue.enqueue(seekEvent(lesson, 2, at));
    queue.enqueue(watchEvent(lesson, 9, [5, 9], at)!);
    queue.enqueue(seekEvent(lesson, 3, at));
    queue.enqueue(seekEvent(lesson, 4, at));
    for (let i = 0; i < 3; i += 1) {
      calls[i].resolve(ok(0));
      await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(i + 1 === 3 ? 2 : i + 1));
    }
    expect(calls.map((c) => [(c.body as { kind: string }).kind, (c.body as { resume_s: number }).resume_s]))
      .toEqual([['seek', 1], ['watch', 9], ['seek', 4]]);
  });

  it('reports the merged progress after a write', async () => {
    const onProgress = vi.fn();
    const queue = new ProgressQueue({ send: async () => ok(7), onProgress });
    queue.enqueue(seekEvent(lesson, 7, at));
    await vi.waitFor(() => expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ resume_s: 7 })));
  });

  it.each([
    [409, 'onVideoChanged'],
    [404, 'onUnavailable'],
  ] as const)('stops writing and reports %i through %s', async (status, callback) => {
    const handler = vi.fn();
    const send = vi.fn(async () => ({ status, body: {} }));
    const queue = new ProgressQueue({ send, [callback]: handler });
    queue.enqueue(seekEvent(lesson, 8, at));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    queue.enqueue(seekEvent(lesson, 9, at));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stops sending when disabled', () => {
    const send = vi.fn(async () => ok(0));
    const queue = new ProgressQueue({ send });
    queue.disable();
    queue.enqueue(seekEvent(lesson, 1, at));
    expect(send).not.toHaveBeenCalled();
  });

  it('passes keepalive through for hidden-page writes', () => {
    const { calls, send } = deferredSender();
    const queue = new ProgressQueue({ send });
    queue.enqueue(seekEvent(lesson, 1, at), { keepalive: true });
    expect(calls[0].keepalive).toBe(true);
  });
});
