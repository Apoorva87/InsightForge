import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QuizStatus } from '../components/LibraryTile';
import { renderApp } from '../test/mockApp';
import { gradedAnswers, stageFixtureLesson } from '../test/packageFixture';

describe('lesson library', () => {
  it('lists the lessons shared with a learner, each opening the viewer as a full page', async () => {
    await renderApp('/a/north', 'sam', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your lessons' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Lessons' });
    const link = within(list).getByRole('link', { name: /Large Language Models explained briefly/ });
    expect(link).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
    expect(within(link).getByText('07:58')).toHaveClass('em-tile-badge');
    expect(link).toHaveAccessibleDescription(/Synthetic fixture/);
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

  it('shows each lesson’s graded quiz and the learner’s best score, in words as well as colour', async () => {
    await renderApp('/a/north', 'sam', {}, async (direct) => {
      await stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' });
      await direct('POST', '/api/a/north/lessons/llm-briefly/quiz/attempts', { revision: 1, answers: gradedAnswers(3) });
    });
    const link = await screen.findByRole('link', { name: /Large Language Models explained briefly/ });
    expect(link).toHaveAccessibleDescription(/07:58 Synthetic fixture · 8 questions/);
    expect(within(link).getByText('Quiz not passed · best 5 of 8')).toHaveAttribute('data-tone', 'clay');
  });

  it('says when the quiz hasn’t been taken, and shows no quiz for a lesson without one', async () => {
    await renderApp('/a/north', 'sam', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }));
    expect(within(await screen.findByRole('link', { name: /Large Language Models/ })).getByText('Quiz not taken')).toBeInTheDocument();
  });

  it('shows a pass with the best score', async () => {
    render(<QuizStatus quiz={{ graded_count: 8, pass_percent: 75, attempts: 3, best: { score: 7, total: 8, passed: true } }} />);
    expect(screen.getByText('Passed · 7 of 8')).toHaveAttribute('data-tone', 'ok');
  });

  it('leaves the quiz out for a lesson that has none', async () => {
    await renderApp('/a/north', 'sam', {}, (direct) => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }, { quiz: false }));
    const link = await screen.findByRole('link', { name: /Large Language Models/ });
    expect(link).not.toHaveTextContent(/question|Quiz/);
  });

  it('lands an admin on a page with Upload lesson first and prominent (M3 slice 2)', async () => {
    await renderApp('/a/north', 'owner');
    const band = await screen.findByRole('region', { name: 'Publish a lesson' });
    expect(band).toHaveTextContent('North Academy · Admin, publisher');
    const actions = within(band).getAllByRole('link');
    expect(actions.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Upload lesson', '/a/north/manage/packages/new'], ['Lessons', '/a/north/manage'], ['Members', '/a/north/members'], ['Progress', '/a/north/reports']]);
    expect(actions[0]).toHaveClass('em-button-primary');
  });

  it('gives an educator their own actions and no upload, and a learner none', async () => {
    const dana = await renderApp('/a/north', 'dana');
    const band = await screen.findByRole('region', { name: 'Build courses and playlists' });
    expect(within(band).getAllByRole('link').map((a) => a.textContent)).toEqual(['Lessons', 'Progress']);
    dana.unmount();
    await renderApp('/a/north', 'sam');
    await screen.findByRole('heading', { level: 1, name: 'Your lessons' });
    expect(screen.queryByRole('region', { name: /Publish a lesson|Build courses/ })).toBeNull();
  });
});
