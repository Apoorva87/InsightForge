import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { keys } from '../api/client';
import { renderApp } from '../test/mockApp';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const LESSON = '/a/north/courses/foundations/lessons/comparing-observations';

async function signOutFromMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
  fireEvent.click(within(screen.getByRole('list', { name: 'Account' })).getByRole('button', { name: 'Sign out' }));
}

describe('signing in and out', () => {
  it('offers the sign-in entry to a signed-out visitor in a built app', async () => {
    vi.stubEnv('DEV', false);
    await renderApp(LESSON + '?tab=transcript#cue-4', '');
    expect(await screen.findByRole('heading', { name: 'Sign in to InsightForge' })).toBeInTheDocument();
    // The API returns the visitor to the page they asked for after the identity provider (coordinator, M2c).
    expect(screen.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href',
      '/api/auth/sign-in?return_to=' + encodeURIComponent(LESSON + '?tab=transcript#cue-4'));
    expect(document.title).toBe('Sign in · InsightForge');
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('offers the same entry at the root', async () => {
    vi.stubEnv('DEV', false);
    await renderApp('/', '');
    expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', '/api/auth/sign-in');
  });

  it('keeps the fixture chooser for a signed-out visitor in a dev build', async () => {
    await renderApp('/a/north', '');
    expect(await screen.findByRole('heading', { name: 'Fixture sign-in' })).toBeInTheDocument();
  });

  it('signs out, forgets what the last person loaded, and lets someone else sign in', async () => {
    const { calls, scope } = await renderApp('/a/north', 'sam');
    expect(await screen.findByRole('heading', { name: 'Your lessons' })).toBeInTheDocument();
    expect(scope.peek(keys.library('north'))).toBeDefined();
    await signOutFromMenu();
    expect(await screen.findByRole('heading', { name: 'Fixture sign-in' })).toBeInTheDocument();
    expect(calls).toContain('POST /api/auth/sign-out');
    expect(scope.peek(keys.library('north'))).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in as dana' }));
    expect(await screen.findByRole('heading', { name: 'Your lessons' })).toBeInTheDocument();
    expect(calls.filter((c) => c === 'GET /api/academies').length).toBeGreaterThanOrEqual(3);
  });

  it('lets the last progress write from an open lesson land before ending the session', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T01:00:00.000Z'));
    const { calls, direct, player } = await renderApp(LESSON, 'sam');
    await screen.findByRole('listbox', { name: 'Transcript' });
    const before = ((await direct('GET', `/api${LESSON}`)).body as { progress: { resume_s: number } }).progress.resume_s;
    act(() => player()!.play());
    vi.setSystemTime(new Date('2026-11-29T01:00:08.000Z'));
    await signOutFromMenu();
    expect(await screen.findByRole('heading', { name: 'Fixture sign-in' })).toBeInTheDocument();

    const lastWrite = calls.map((c, i) => [c, i] as const).filter(([c]) => c.startsWith('PUT') && c.includes('/progress')).at(-1)!;
    expect(lastWrite[1]).toBeLessThan(calls.indexOf('POST /api/auth/sign-out'));
    const after = ((await direct('GET', `/api${LESSON}`)).body as { progress: { resume_s: number } }).progress.resume_s;
    expect(after).toBeCloseTo(before + 8, 0);
  });

  it('says when sign-in was cancelled or didn’t finish, and leaves that out of the way back', async () => {
    vi.stubEnv('DEV', false);
    const first = await renderApp('/?sign_in=cancelled', '');
    expect(await screen.findByRole('status')).toHaveTextContent('Sign-in was cancelled.');
    expect(screen.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', '/api/auth/sign-in');
    first.unmount();
    const second = await renderApp('/?sign_in=failed', '');
    expect(await screen.findByRole('status')).toHaveTextContent('Sign-in didn’t finish. Try again.');
    second.unmount();
    await renderApp(`${LESSON}?tab=notes&sign_in=constructor`, '');
    await screen.findByRole('heading', { name: 'Sign in to InsightForge' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href',
      '/api/auth/sign-in?return_to=' + encodeURIComponent(`${LESSON}?tab=notes`));
  });

  it('offers signing up with Google, which is the same step and keeps the way back', async () => {
    vi.stubEnv('DEV', false);
    await renderApp(`${LESSON}?tab=notes`, '');
    fireEvent.click(await screen.findByRole('link', { name: 'Sign up with Google' }));
    expect(await screen.findByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign up with Google' })).toHaveAttribute('href',
      '/api/auth/sign-in?return_to=' + encodeURIComponent(`${LESSON}?tab=notes`));
    expect(screen.getByText(/Academies add people by invitation/)).toBeInTheDocument();
    expect(document.title).toBe('Sign up · InsightForge');
    fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to InsightForge' })).toBeInTheDocument();
  });

  it('tells a new account with no academy what to do next', async () => {
    vi.stubEnv('DEV', false);
    await renderApp('/', 'owner', {}, undefined, (method, url) =>
      method === 'GET' && url === '/api/academies' ? Response.json([]) : undefined);
    expect(await screen.findByRole('heading', { name: 'You’re signed in. You’re not in an academy yet.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Check for an invitation' })).toHaveAttribute('href', '/api/auth/invitations');
    expect(screen.getByRole('button', { name: 'Sign out and use another account' })).toBeInTheDocument();
  });

  it('lands on the sign-in page after signing out of a built app', async () => {
    vi.stubEnv('DEV', false);
    await renderApp('/a/north', 'owner');
    await signOutFromMenu();
    expect(await screen.findByRole('heading', { name: 'Sign in to InsightForge' })).toBeInTheDocument();
  });
});
