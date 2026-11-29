import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AcademyScope, ApiError, paths, signOut, StaleResponseError } from './client';
import { useScopedQuery } from './useScopedQuery';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fetch whose responses the test releases by hand. It ignores AbortSignal, like a slow server would. */
function manualFetch() {
  const pending = new Map<string, { resolve: (r: Response) => void; init?: RequestInit }>();
  const fetchImpl = vi.fn((url: string, init?: RequestInit) =>
    new Promise<Response>((resolve) => pending.set(url, { resolve, init })));
  return { fetchImpl: fetchImpl as unknown as typeof fetch, pending };
}

describe('AcademyScope', () => {
  it('ignores a late response from the previous academy after a switch', async () => {
    const { fetchImpl, pending } = manualFetch();
    const scope = new AcademyScope(fetchImpl);
    scope.enter('north');
    const north = scope.get(['north', 'course', 'foundations'], '/api/a/north/courses/foundations');
    scope.enter('west');
    const west = scope.get(['west', 'course', 'foundations'], '/api/a/west/courses/foundations');
    pending.get('/api/a/west/courses/foundations')!.resolve(json(200, { title: 'West course' }));
    pending.get('/api/a/north/courses/foundations')!.resolve(json(200, { title: 'North course' }));
    await expect(west).resolves.toEqual({ title: 'West course' });
    await expect(north).rejects.toBeInstanceOf(StaleResponseError);
    expect(scope.peek(['north', 'course', 'foundations'])).toBeUndefined();
  });

  it('aborts in-flight requests and drops the old academy cache on switch', async () => {
    const fetchImpl = vi.fn(async () => json(200, { ok: true })) as unknown as typeof fetch;
    const scope = new AcademyScope(fetchImpl);
    scope.enter('north');
    await scope.get(['north', 'courses'], '/api/a/north/courses');
    expect(scope.peek(['north', 'courses'])).toEqual({ ok: true });
    const signal = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].signal as AbortSignal;
    scope.enter('west');
    expect(signal.aborted).toBe(true);
    expect(scope.peek(['north', 'courses'])).toBeUndefined();
  });

  it('refuses a request keyed to an academy other than the current one', async () => {
    const scope = new AcademyScope(vi.fn() as unknown as typeof fetch);
    scope.enter('west');
    await expect(scope.get(['north', 'courses'], '/api/a/north/courses')).rejects.toBeInstanceOf(StaleResponseError);
  });

  it('turns a 404 into an unavailable ApiError and sends credentials same-origin', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => json(404, { error: 'Unavailable' }));
    const scope = new AcademyScope(fetchImpl as unknown as typeof fetch);
    scope.enter('north');
    const error: unknown = await scope.get(['north', 'courses'], '/api/a/north/courses').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
  });
});

describe('useScopedQuery', () => {
  it('never shows the previous academy after a switch, even when its response lands last', async () => {
    const { fetchImpl, pending } = manualFetch();
    const scope = new AcademyScope(fetchImpl);
    scope.enter('north');
    const { result, rerender } = renderHook(({ academy }) =>
      useScopedQuery<{ title: string }>(scope, [academy, 'course'], `/api/a/${academy}/courses/foundations`),
    { initialProps: { academy: 'north' } });
    act(() => scope.enter('west'));
    rerender({ academy: 'west' });
    await act(async () => {
      pending.get('/api/a/west/courses/foundations')!.resolve(json(200, { title: 'West course' }));
    });
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ok', data: { title: 'West course' } }));
    await act(async () => {
      pending.get('/api/a/north/courses/foundations')!.resolve(json(200, { title: 'North course' }));
    });
    expect(result.current).toMatchObject({ status: 'ok', data: { title: 'West course' } });
  });
});

describe('signOut', () => {
  it('posts to the sign-out entry and accepts 204', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    await expect(signOut(fetchImpl as unknown as typeof fetch)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith('/api/auth/sign-out', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
  });

  it('throws when the server refuses, so the menu can say so', async () => {
    const fetchImpl = vi.fn(async () => json(500, { error: 'Internal' }));
    await expect(signOut(fetchImpl as unknown as typeof fetch)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('paths.signIn', () => {
  it('passes a same-origin relative return path and nothing else', () => {
    expect(paths.signIn()).toBe('/api/auth/sign-in');
    expect(paths.signIn('/')).toBe('/api/auth/sign-in');
    expect(paths.signIn('/a/north/courses/foundations/lessons/x?player=fake'))
      .toBe('/api/auth/sign-in?return_to=%2Fa%2Fnorth%2Fcourses%2Ffoundations%2Flessons%2Fx%3Fplayer%3Dfake');
    expect(paths.signIn('//evil.example/a')).toBe('/api/auth/sign-in');
    expect(paths.signIn('/\\evil.example')).toBe('/api/auth/sign-in');
    expect(paths.signIn('https://evil.example/a')).toBe('/api/auth/sign-in');
  });
});
