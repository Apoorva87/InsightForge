import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderApp } from '../test/mockApp';
import { stageFixtureLesson } from '../test/packageFixture';

it('opens the shared playlist from the academy tab, with a cover and count in the directory response', async () => {
  const { calls } = await renderApp('/a/north', 'sam', {}, direct => stageFixtureLesson(direct, 'llm-briefly', { group: 'g-morning' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Playlists' }));
  const tile = await screen.findByRole('link', { name: 'LLM' });
  expect(tile).toHaveAttribute('href', '/a/north/playlists/llm');
  expect(tile).toHaveAccessibleDescription('1 lesson');
  expect(tile.querySelector('img')).toHaveAttribute('src', 'https://i.ytimg.com/vi/LPZh9BOjkQs/mqdefault.jpg');
  expect(calls.filter(path => /GET .*\/(courses|playlists)/.test(path))).toEqual(['GET /api/a/north/courses']);
  expect(screen.getByRole('link', { name: 'Playlists' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(tile);
  const list = await screen.findByRole('list', { name: 'Lesson order' });
  const lesson = within(list).getByRole('link', { name: /Large Language Models/ });
  expect(lesson).toHaveAttribute('href', '/a/north/lessons/llm-briefly/view');
  expect(lesson).toHaveAccessibleDescription(/07:58 Lesson 1.*8 questions.*Quiz not taken/);
});

it('opens legacy collection URLs, keeps course lesson routes and shows progress with an unavailable thumbnail', async () => {
  await renderApp('/a/north/collections', 'sam');
  const tile = await screen.findByRole('link', { name: 'Foundations' });
  expect(screen.getByRole('link', { name: 'Playlists' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(tile);
  const lesson = await screen.findByRole('link', { name: 'Comparing observations' });
  expect(lesson).toHaveAttribute('href', '/a/north/courses/foundations/lessons/comparing-observations');
  expect(lesson).toHaveAccessibleDescription(/05:20 Lesson 1 · In progress/);
  const image = lesson.querySelector('img')!;
  fireEvent.error(image);
  expect(image.hidden).toBe(true);
  expect(lesson).toHaveAccessibleName('Comparing observations');
});

it('keeps the published order and first cover in a mixed playlist while a new outline is in draft', async () => {
  await renderApp('/a/north/playlists', 'sam', {}, async direct => {
    await stageFixtureLesson(direct, 'llm-briefly');
    const path = '/api/a/north/playlists/field-seminar';
    await direct('POST', '/api/a/north/playlists', { slug: 'field-seminar', title: 'Field seminar' }, 'owner');
    const lessons = ['comparing-observations', 'llm-briefly'].map(lesson_id => ({ lesson_id, required: true }));
    await direct('PUT', path + '/lessons', { lessons }, 'owner');
    await direct('POST', path + '/publish', undefined, 'owner');
    await direct('PUT', path + '/visibility', { everyone: true, group_ids: [], learner_ids: [] }, 'owner');
    await direct('PUT', path + '/lessons', { lessons: lessons.slice(1) }, 'owner');
  });
  const tile = await screen.findByRole('link', { name: 'Field seminar' });
  expect(tile).toHaveAccessibleDescription('2 lessons');
  expect(tile.querySelector('img')).toHaveAttribute('src', 'https://i.ytimg.com/vi/M1Fixture01/mqdefault.jpg');
  fireEvent.click(tile);
  const list = await screen.findByRole('list', { name: 'Lesson order' });
  expect(within(list).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/a/north/playlists/field-seminar/lessons/comparing-observations', '/a/north/lessons/llm-briefly/view',
  ]);
});

it('does not expose a private playlist to a learner who opens its URL', async () => {
  await renderApp('/a/north/playlists/llm', 'sam', {}, direct => stageFixtureLesson(direct, 'llm-briefly'));
  expect(await screen.findByRole('heading', { name: "This page isn't available." })).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'Lesson order' })).toBeNull();
});
