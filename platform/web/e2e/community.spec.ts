import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Browser } from '@playwright/test';
import { VIEWPORTS } from './helpers';

// M3 slice 3 against the mock (work order walkthrough steps 4 and 7): an admin opens a topic, Sam replies, the admin
// hides a post and locks the topic; a West member gets nothing; markup stays text; My badges after a pass.
const FIXTURE = fileURLToPath(new URL('./fixtures/if-lesson', import.meta.url));
const shot = (name: string) => `screenshots/${name}.png`;
const TOPIC = 'Large Language Models: questions and ideas';

async function as(browser: Browser, identity: string, size: 1280 | 1440, colorScheme: 'light' | 'dark' = 'light') {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: VIEWPORTS[size], colorScheme });
  const page = await context.newPage();
  expect((await page.request.post('/api/dev/sign-in', { data: { identity } })).status()).toBe(200);
  return page;
}

for (const size of [1280, 1440] as const) {
  test(`an admin opens a topic, Sam replies, the admin moderates at ${size}`, async ({ browser, request }) => {
    await request.post('/__mock/reset', { data: {} });
    const owner = await as(browser, 'owner', size);
    await owner.goto('/a/north/community');
    await expect(owner.getByRole('link', { name: 'Create the first topic' })).toBeVisible();
    await owner.getByRole('link', { name: 'New topic' }).click();
    await owner.getByLabel('Title').fill(TOPIC);
    await owner.getByLabel('Opening post').fill('What was the least obvious idea in this lesson for you? Post a question, or explain one part in your own words.');
    await owner.getByRole('button', { name: 'Open topic' }).click();
    await expect(owner.getByRole('heading', { level: 2, name: TOPIC })).toBeVisible();

    const sam = await as(browser, 'sam', size);
    await sam.goto('/a/north');
    await sam.getByRole('navigation', { name: 'Academy' }).getByRole('link', { name: 'Community' }).click();
    await sam.getByRole('link', { name: new RegExp(TOPIC.replace(/[:?]/g, '.')) }).click();
    const composer = sam.getByRole('form', { name: 'Post to this topic' });
    await composer.getByRole('textbox', { name: 'Post to this topic' }).fill('<b>I didn’t expect</b> that the model gives a probability for every word. Is that why answers change each time?');
    await composer.getByRole('button', { name: 'Post' }).click();
    const replies = sam.getByRole('list', { name: 'Replies' });
    await expect(replies).toContainText('<b>I didn’t expect</b>'); // markup stays visible characters
    await expect(replies.locator('b', { hasText: 'I didn’t expect' })).toHaveCount(0);

    // The owner replies to Sam, then hides an off-topic post and locks the topic.
    await owner.reload();
    await owner.getByRole('button', { name: 'Reply to Sam' }).click();
    await expect(owner.locator('.em-replying')).toContainText('Replying to Sam: “<b>I didn’t expect</b> that the model gives');
    await owner.getByRole('textbox', { name: 'Post to this topic' }).fill('Yes. It sometimes picks a less likely word on purpose; that is covered at 01:07.');
    await owner.getByRole('button', { name: 'Post reply' }).click();
    await expect(owner.getByText('Replied to Sam.')).toBeVisible();
    await composer.getByRole('textbox', { name: 'Post to this topic' }).fill('Buy cheap watches here.');
    await composer.getByRole('button', { name: 'Post' }).click();
    await owner.reload();
    await owner.getByRole('button', { name: 'Hide the post by Sam' }).last().click();
    const dialog = owner.getByRole('dialog', { name: 'Hide the post by Sam?' });
    await dialog.getByLabel('Reason').fill('off topic');
    await dialog.getByRole('button', { name: 'Hide post' }).click();
    await expect(owner.getByText('Removed by an admin: off topic')).toBeVisible();
    await owner.screenshot({ path: shot(`community-${size}`), fullPage: true });

    await sam.reload();
    await expect(sam.getByText('Removed by an admin.')).toBeVisible();
    await expect(sam.getByText(/off topic/)).toHaveCount(0);
    await sam.screenshot({ path: shot(`community-learner-${size}`), fullPage: true });

    await owner.getByRole('group', { name: 'Moderate this topic' }).getByRole('button', { name: 'Lock topic' }).click();
    await expect(owner.getByText('This topic is locked: no new posts for now.')).toBeVisible();
    await sam.reload();
    await expect(sam.getByRole('form', { name: 'Post to this topic' })).toHaveCount(0);

    // A West member: the same answer as for a topic that doesn't exist, for the page and the API.
    const pat = await as(browser, 'pat', size);
    const topicId = new URL(sam.url()).pathname.split('/').pop()!;
    const missing = await pat.request.get('/api/a/north/forum/topics/no-such-topic');
    const real = await pat.request.get(`/api/a/north/forum/topics/${topicId}`);
    expect([real.status(), await real.text()]).toEqual([missing.status(), await missing.text()]);
    await pat.goto(`/a/north/community/${topicId}`);
    await expect(pat.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
    for (const page of [owner, sam, pat]) await page.context().close();
  });
}

test('an over-rate post waits, keeping the text', async ({ browser, request }) => {
  await request.post('/__mock/reset', { data: {} });
  const owner = await as(browser, 'owner', 1280);
  const topic = await (await owner.request.post('/api/a/north/forum/topics', { data: { title: TOPIC, body: 'Opening.' } })).json();
  const sam = await as(browser, 'sam', 1280);
  for (let i = 0; i < 10; i += 1) await sam.request.post(`/api/a/north/forum/topics/${topic.id}/posts`, { data: { body: `Note ${i + 1}` } });
  await sam.goto(`/a/north/community/${topic.id}`);
  await sam.getByRole('textbox', { name: 'Post to this topic' }).fill('One more thought.');
  await sam.getByRole('button', { name: 'Post' }).click();
  await expect(sam.getByRole('alert')).toHaveText('You’ve posted a lot in the last minute. Your text is still here.');
  await expect(sam.getByRole('button', { name: /^Post again in \d+ s$/ })).toBeDisabled();
  await expect(sam.getByRole('textbox', { name: 'Post to this topic' })).toHaveValue('One more thought.');
});

test('a hidden reply target loses its quote without losing the draft', async ({ browser, request }) => {
  await request.post('/__mock/reset', { data: {} });
  const owner = await as(browser, 'owner', 1280);
  const topic = await (await owner.request.post('/api/a/north/forum/topics', { data: { title: TOPIC, body: 'Opening.' } })).json();
  const dana = await as(browser, 'dana', 1280);
  await dana.request.post(`/api/a/north/forum/topics/${topic.id}/posts`, { data: { body: 'A removed quotation.' } });
  const sam = await as(browser, 'sam', 1280);
  await sam.goto(`/a/north/community/${topic.id}`);
  await sam.getByRole('button', { name: 'Reply to Dana' }).click();
  await sam.getByRole('textbox', { name: 'Post to this topic' }).fill('Keep this draft.');
  await owner.goto(`/a/north/community/${topic.id}`);
  await owner.getByRole('button', { name: 'Hide the post by Dana' }).click();
  const dialog = owner.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('removed');
  await dialog.getByRole('button', { name: 'Hide post' }).click();
  await sam.bringToFront();
  await sam.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(sam.getByText('The post you were replying to is no longer shown. Your draft is still here.')).toBeVisible();
  await expect(sam.getByText('A removed quotation.')).toHaveCount(0);
  await expect(sam.getByRole('textbox', { name: 'Post to this topic' })).toHaveValue('Keep this draft.');
  await expect(sam.getByRole('button', { name: 'Post', exact: true })).toBeDisabled();
  for (const page of [owner, dana, sam]) await page.context().close();
});

test('My badges after a perfect pass, in light and dark', async ({ browser, request }) => {
  await request.post('/__mock/reset', { data: {} });
  const owner = await as(browser, 'owner', 1280);
  const pkg = JSON.parse(readFileSync(join(FIXTURE, 'lesson.json'), 'utf8'));
  const quiz = JSON.parse(readFileSync(join(FIXTURE, 'quiz.json'), 'utf8'));
  await owner.request.post('/api/a/north/packages', { data: { lesson_id: 'llm-briefly', package: pkg, quiz } });
  for (const name of readdirSync(join(FIXTURE, 'assets'))) {
    await owner.request.put(`/api/a/north/assets/${name.split('.')[0]}`, { data: readFileSync(join(FIXTURE, 'assets', name)), headers: { 'Content-Type': 'image/png' } });
  }
  await owner.request.post('/api/a/north/lessons/llm-briefly/revisions/1/publish');
  for (const [method, url, data] of [['post', '/api/a/north/playlists', { slug: 'llm', title: 'LLM' }],
    ['put', '/api/a/north/playlists/llm/lessons', { lessons: [{ lesson_id: 'llm-briefly', required: true }] }],
    ['post', '/api/a/north/playlists/llm/publish', undefined],
    ['put', '/api/a/north/playlists/llm/visibility', { everyone: false, group_ids: ['g-morning'], learner_ids: [] }]] as const) {
    expect((await owner.request[method](url, { data })).ok()).toBe(true);
  }
  const sam = await as(browser, 'sam', 1280);
  const right = { g1: 'c', g2: 'a', g3: 'd', g4: 'b', g5: 'c', g6: 'a', g7: 'd', g8: 'b' };
  const pass = await (await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts', { data: { revision: 1, answers: right } })).json();
  expect(pass.awarded.map((a: { badge: string }) => a.badge)).toEqual(['first_lesson', 'perfect_score']);
  await sam.goto('/a/north');
  await sam.getByRole('link', { name: 'My badges' }).click();
  const earned = sam.getByRole('region', { name: 'Earned in North Academy' });
  await expect(earned.getByRole('listitem')).toHaveCount(2);
  await expect(earned).toContainText('In Large Language Models explained briefly');
  await sam.screenshot({ path: shot('badges-1280'), fullPage: true });
  const dark = await as(browser, 'sam', 1280, 'dark');
  await dark.goto('/a/north/badges');
  await expect(dark.getByRole('region', { name: 'Earned in North Academy' }).getByRole('listitem')).toHaveCount(2);
  await dark.screenshot({ path: shot('badges-dark-1280'), fullPage: true });
});
