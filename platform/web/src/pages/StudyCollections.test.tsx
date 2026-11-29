import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderApp } from '../test/mockApp';
import { stageFixtureLesson } from '../test/packageFixture';

it('lets a learner follow a shared playlist from Learn into its hosted quiz viewer', async () => {
  await renderApp('/a/north', 'sam', {}, direct => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Courses and playlists' }));
  fireEvent.click(await screen.findByRole('link', { name: 'LLM' }));
  const list = await screen.findByRole('list', { name: 'Lesson order' });
  expect(within(list).getByRole('link', { name: /Large Language Models/ }))
    .toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
});

it('does not expose a private playlist to a learner who opens its URL', async () => {
  await renderApp('/a/north/playlists/llm', 'sam', {}, direct => stageFixtureLesson(direct, 'llm-briefly'));
  expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'Lesson order' })).toBeNull();
});
