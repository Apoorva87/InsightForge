import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderApp } from '../test/mockApp';
import { stageFixtureLesson } from '../test/packageFixture';

describe('lesson library', () => {
  it('lists the lessons shared with a learner, each opening the viewer as a full page', async () => {
    await renderApp('/a/north', 'sam', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your lessons' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Lessons' });
    const link = within(list).getByRole('link', { name: /Large Language Models explained briefly/ });
    expect(link).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
    expect(link).toHaveTextContent('Synthetic fixture · 07:58');
    expect(link.querySelector('img')).toHaveAttribute('src', 'https://i.ytimg.com/vi/LPZh9BOjkQs/mqdefault.jpg');
    expect(link.querySelector('img')).toHaveAttribute('alt', '');
    // Not a router link: nothing prevents the browser's own navigation to the server-rendered viewer.
    expect(fireEvent.click(link)).toBe(true);
    expect(document.title).toBe('Your lessons · North Academy');
  });

  it('shows nothing for lessons that aren’t InsightForge packages or aren’t shared', async () => {
    await renderApp('/a/north', 'sam', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly'));
    expect(await screen.findByText(/Nothing has been shared with you here yet/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Lessons' })).toBeNull();
  });

  it('asks for the package list, not the old course pages', async () => {
    const { calls } = await renderApp('/a/north', 'sam');
    await screen.findByText(/Nothing has been shared/);
    expect(calls).toContain('GET /api/a/north/packages');
    expect(calls.filter((c) => c.includes('/courses'))).toEqual([]);
  });
});
