import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/mockApp';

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
    expect(screen.getByText('Reports show completion only. Watch history, positions and answers stay private.')).toBeInTheDocument();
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
});
