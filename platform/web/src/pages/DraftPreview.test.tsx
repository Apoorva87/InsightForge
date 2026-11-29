import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../test/mockApp';

const DRAFT = '/a/north/admin/drafts/comparing-observations/1';
const DRAFT2 = '/a/north/admin/drafts/comparing-observations/2';
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nFirst line.\n';
const correction = (direct: (m: string, u: string, b?: unknown) => Promise<unknown>) => direct('POST', '/api/a/north/lessons', {
  lesson_id: 'comparing-observations', title: 'Comparing observations', youtube_id: 'M1Fixture01', duration_s: 320, captions_vtt: VTT, summary: 'Corrected.' });

describe('DraftPreview', () => {
  it('shows the draft strip and the real workspace without writing progress', async () => {
    const { calls, player } = await renderApp(DRAFT, 'owner', { published: false });
    const strip = await screen.findByRole('region', { name: 'Draft revision 1' });
    expect(within(strip).getByText('Draft revision 1')).toBeInTheDocument();
    expect(within(strip).getByText('Comparing observations')).toBeInTheDocument();
    expect(within(strip).getByText('68cab24e')).toBeInTheDocument();
    expect(within(strip).getByText('Bundle checks passed')).toBeInTheDocument();
    expect(within(strip).getByRole('button', { name: 'Publish revision 1' })).toBeEnabled();

    const listbox = await screen.findByRole('listbox', { name: 'Transcript' });
    act(() => document.getElementById('cue-row-cue-5')!.focus());
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(player()!.getTime()).toBe(32);
    expect(calls.filter((c) => c.includes('/progress'))).toEqual([]);
    expect(calls).toContain('GET /api/a/north/lessons/comparing-observations/revisions/1');
  });

  it('publishes a correction everywhere the lesson appears and reports the reach', async () => {
    const { calls } = await renderApp(DRAFT2, 'owner', {}, correction);
    fireEvent.click(await screen.findByRole('button', { name: 'Publish revision 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish revision 2?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await waitFor(() => expect(dialog).toHaveTextContent(
      'Revision 2 replaces revision 1 in Foundations. Learners get it right away and keep their place. If the video changed, their progress for this lesson starts again.'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish revision 2' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Published revision 2. It reaches 1 course, no playlists and 4 learners.');
    const strip = screen.getByRole('region', { name: /Published revision 2/ });
    expect(strip).toHaveTextContent(/Published revision 2 · \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/);
    expect(within(strip).queryByRole('button', { name: 'Publish revision 2' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls).toContain('POST /api/a/north/lessons/comparing-observations/revisions/2/publish');
    expect(calls.filter((c) => c.startsWith('POST') && c.includes('/courses/'))).toEqual([]);
  });

  it('cancels without publishing', async () => {
    const { calls } = await renderApp(DRAFT, 'owner', { published: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Publish revision 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish revision 1?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.startsWith('POST') && c.endsWith('/publish'))).toEqual([]);
  });

  it('keeps the dialog open with the failure copy and the server message', async () => {
    await renderApp(DRAFT, 'owner', { published: false, publish_fails: 409 });
    fireEvent.click(await screen.findByRole('button', { name: 'Publish revision 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Publish revision 1?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish revision 1' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't publish. Revision 1 wasn't published, and learners still see what they saw before.");
    expect(alert).toHaveTextContent('A newer revision of this lesson is already live.');
    expect(screen.getByRole('dialog', { name: 'Publish revision 1?' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Draft revision 1' })).toBeInTheDocument();
  });

  it('names the current revision and who stays on it once the course is published', async () => {
    await renderApp(DRAFT, 'owner');
    const strip = await screen.findByRole('region', { name: /Published revision 1/ });
    expect(strip).toHaveTextContent('Published revision 1 · 28 Nov 2026');
  });

  it('shows the unavailable page to a learner', async () => {
    await renderApp(DRAFT, 'sam');
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
  });
});

describe('Drafts link and index', () => {
  it('appears in the account menu for admins and publishers only', async () => {
    await renderApp('/a/north', 'owner');
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    expect(screen.getByRole('link', { name: 'Drafts' })).toHaveAttribute('href', '/a/north/admin/drafts');
  });

  it('is absent for learners', async () => {
    await renderApp('/a/north', 'sam');
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    expect(screen.queryByRole('link', { name: 'Drafts' })).toBeNull();
  });

  it('lists drafts with links to their previews', async () => {
    await renderApp('/a/north/admin/drafts', 'owner', { published: false });
    const link = await screen.findByRole('link', { name: /Comparing observations/ });
    expect(link).toHaveAttribute('href', '/a/north/admin/drafts/comparing-observations/1');
    expect(link).toHaveTextContent('Draft revision 1');
  });
});
