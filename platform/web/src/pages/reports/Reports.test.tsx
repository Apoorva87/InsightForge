import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/mockApp';
import { gradedAnswers, stageFixtureLesson } from '../../test/packageFixture';
import { learnerQuizText } from './ReportsPages';

describe('reports', () => {
  it("lists groups and learners, and shows a learner's completion without history", async () => {
    await renderApp('/a/north/reports', 'owner');
    const groups = await screen.findByRole('list', { name: 'Groups' });
    expect(within(groups).getByRole('link', { name: /Morning cohort/ })).toHaveTextContent('4 learners');
    const learners = screen.getByRole('list', { name: 'Learners' });
    expect(within(learners).getAllByRole('link')).toHaveLength(5);
    fireEvent.click(within(learners).getByRole('link', { name: /Sam/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sam' })).toBeInTheDocument();
    const course = screen.getByRole('region', { name: 'Foundations' });
    expect(course).toHaveTextContent(/0 of 1 lesson completed/);
    expect(course).not.toHaveTextContent(/of 1 lessons/);
    expect(course).toHaveTextContent('No checks yet');
    expect(within(course).getByRole('listitem')).toHaveTextContent('Comparing observationsStarted');
    expect(screen.getByText('Reports show completion and quiz scores. Watch history, positions and each learner’s answers stay private.')).toBeInTheDocument();
  });

  it('shows group statistics per course, per lesson and per learner, with links to members', async () => {
    await renderApp('/a/north/reports/groups/g-morning', 'owner');
    expect(await screen.findByRole('heading', { level: 1, name: 'Morning cohort' })).toBeInTheDocument();
    const course = screen.getByRole('region', { name: 'Foundations' });
    expect(course).toHaveTextContent('2 of 4 learners completed');
    expect(course).toHaveTextContent('No checks yet');
    const lesson = within(course).getByRole('row', { name: /Comparing observations/ });
    expect(lesson).toHaveTextContent('Completed 2 · Started 2 · Not started 0');
    const learners = within(course).getByRole('table', { name: 'Foundations by learner' });
    const names = within(learners).getAllByRole('link').map((l) => l.textContent);
    expect(names).toEqual(['Ada Okafor', 'Mei Lin', 'Ravi Menon', 'Sam']);
    expect(within(learners).getByRole('row', { name: /Ada Okafor/ })).toHaveTextContent(/1 of 1 lesson(?!s)/);
    expect(within(learners).getByRole('row', { name: /Sam/ })).toHaveTextContent(/0 of 1 lesson(?!s)/);
  });

  it("limits educators to their groups' learners", async () => {
    await renderApp('/a/north/reports', 'dana');
    const learners = await screen.findByRole('list', { name: 'Learners' });
    expect(within(learners).queryByRole('link', { name: /Tomás Ruiz/ })).toBeNull();
    expect(within(learners).getAllByRole('link')).toHaveLength(4);
  });

  it('is unavailable to publishers and learners', async () => {
    const pat = await renderApp('/a/west/reports', 'pat');
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
    pat.unmount();
    await renderApp('/a/north/reports/learners/30000000-0000-4000-8000-000000000002', 'sam');
    expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
  });

  it('shows named quiz scores and attempt counts', async () => {
    await renderApp('/a/north/reports/learners/30000000-0000-4000-8000-000000000002', 'owner', {}, async (direct) => {
      await stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' });
      await direct('POST', '/api/a/north/lessons/llm-briefly/quiz/attempts', { revision: 1, answers: gradedAnswers(3) }, 'sam');
    });
    const playlist = await screen.findByRole('region', { name: 'LLM' });
    expect(within(playlist).getByRole('listitem')).toHaveTextContent('Large Language Models explained brieflyQuiz not passed; best 5 of 8, 1 attemptStarted');
  });

  it('words a pass with the attempt it came on', () => {
    expect(learnerQuizText({ best_score: 8, total: 8, passed: true, attempts: 3, passed_attempt: 2 })).toBe('Quiz passed on attempt 2; best 8 of 8, 3 attempts');
    expect(learnerQuizText({ best_score: null, total: 8, passed: false, attempts: 0, passed_attempt: null })).toBe('Quiz not taken');
  });

  it('labels first attempts and displays suppression for a small group', async () => {
    await renderApp('/a/north/reports/groups/g-morning', 'owner', {}, async (direct) => {
      await stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' });
      await direct('POST', '/api/a/north/lessons/llm-briefly/quiz/attempts', { revision: 1, answers: gradedAnswers(3) }, 'sam');
    });
    const playlist = await screen.findByRole('region', { name: 'LLM' });
    const byLesson = within(playlist).getByRole('table', { name: 'LLM by lesson' });
    expect(byLesson).toHaveTextContent('Quiz passed 0 of 4 · attempted 1');
    fireEvent.click(within(byLesson).getByText('First attempts (current grading version)'));
    const questions = within(byLesson).getByRole('table', { name: 'Large Language Models explained briefly quiz questions' });
    expect(within(questions).getAllByRole('row')[1]).toHaveTextContent('1. Synthetic graded question 1?Too few responses');
    expect(within(questions).getAllByRole('row')[4]).toHaveTextContent('4. Synthetic graded question 4?Too few responses');
  });
});
