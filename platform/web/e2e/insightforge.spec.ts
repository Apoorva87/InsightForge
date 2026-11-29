import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { zipSync } from 'fflate';
import { VIEWPORTS } from './helpers';

// InsightForge publishing against the fixture mock (work order steps 2–3a with Amendments 1 and 2): an admin uploads
// the synthetic package as a folder or a zip, previews and publishes it; a learner opens it from the library.
const FIXTURE = fileURLToPath(new URL('./fixtures/if-lesson', import.meta.url));
const TITLE = 'Large Language Models explained briefly';
const shot = (name: string) => `screenshots/${name}.png`;
/** The fixture's graded key is c a d b c a d b; these answers get the first three wrong: 5 of 8, below the 75% mark. */
const GRADED_FAIL = { g1: 'a', g2: 'b', g3: 'a', g4: 'b', g5: 'c', g6: 'a', g7: 'd', g8: 'b' };

function fixtureZip(): Buffer {
  const entries: Record<string, Uint8Array> = { 'lesson.json': readFileSync(join(FIXTURE, 'lesson.json')), 'quiz.json': readFileSync(join(FIXTURE, 'quiz.json')) };
  for (const name of readdirSync(join(FIXTURE, 'assets'))) entries[`assets/${name}`] = readFileSync(join(FIXTURE, 'assets', name));
  return Buffer.from(zipSync(entries));
}

async function signInAs(page: Page, identity: string) {
  expect((await page.request.post('/api/dev/sign-in', { data: { identity } })).status()).toBe(200);
}

async function shareWithMorningCohort(page: Page, lessonId: string) {
  for (const [method, url, data] of [
    ['post', '/api/a/north/playlists', { slug: 'llm', title: 'Language models' }],
    ['put', '/api/a/north/playlists/llm/lessons', { lessons: [{ lesson_id: lessonId, required: true }] }],
    ['post', '/api/a/north/playlists/llm/publish', undefined],
    ['put', '/api/a/north/playlists/llm/visibility', { everyone: false, group_ids: ['g-morning'], learner_ids: [] }],
  ] as const) {
    const response = await page.request[method](url, { data });
    expect(response.ok()).toBe(true);
  }
}

for (const size of [1280, 1440] as const) {
  test(`an admin uploads a lesson folder, previews it and publishes it at ${size}`, async ({ page, context }) => {
    await page.setViewportSize(VIEWPORTS[size]);
    // A short delay on every mock response, so the picture progress is visible.
    await page.request.post('/__mock/reset', { data: { delay_ms: 150 } });
    await signInAs(page, 'owner');
    await page.goto('/a/north/manage/packages/new?player=fake');
    await page.getByLabel('Lesson folder').setInputFiles(FIXTURE);

    const check = page.getByRole('region', { name: 'What’s in if-lesson' });
    await expect(check).toContainText('2 to jump between, in 1 top-level section');
    await expect(check).toContainText('3 practice questions and 8 graded questions; pass mark 75%');
    await expect(check.getByLabel('Worth a look')).toContainText('overlaps “How Large Language Models Work and Learn” (00:00–06:07) by 25 s');
    await expect(page.getByLabel('Lesson ID')).toHaveValue('large-language-models-explained-briefly');
    await page.getByLabel('Lesson ID').fill('llm-briefly');
    await expect(page.getByRole('button', { name: 'Upload lesson' })).toBeEnabled();
    await page.evaluate(() => window.scrollTo(0, 0)); // a full-page capture of a scrolled page misplaces the sticky top bar
    await page.screenshot({ path: shot(`if-upload-check-${size}`), fullPage: true });

    await page.getByRole('button', { name: 'Upload lesson' }).click();
    await expect(page.getByText(/^Uploading pictures: [1-5] of 6/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Uploading…' })).toBeDisabled();
    await page.screenshot({ path: shot(`if-upload-progress-${size}`) });

    const result = page.getByRole('region', { name: new RegExp(`^Revision 1 of ${TITLE} (is uploaded as a draft|is published)$`) });
    await expect(result).toContainText('The server has 110 transcript lines, 2 sections and 6 pictures, with 3 practice questions and 8 graded questions. 6 pictures were sent');
    const [preview] = await Promise.all([context.waitForEvent('page'), result.getByRole('link', { name: /^Preview revision 1/ }).click()]);
    await expect(preview).toHaveURL(/\/a\/north\/lessons\/llm-briefly\/view\?revision=1$/);
    await expect(preview.getByRole('heading', { name: TITLE })).toBeVisible();
    await preview.close();

    await result.getByRole('button', { name: 'Publish revision 1' }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish revision 1?' });
    await expect(dialog).toContainText('It isn’t in any course or playlist yet.');
    await page.screenshot({ path: shot(`if-upload-publish-${size}`) });
    await dialog.getByRole('button', { name: 'Publish revision 1' }).click();
    await expect(result.getByRole('status')).toHaveText('Published revision 1. It isn’t in any published course or playlist yet.');
    await expect(page.getByRole('heading', { name: `Revision 1 of ${TITLE} is published` })).toBeVisible();
    await expect(result.getByRole('link', { name: 'New playlist' })).toBeVisible();
    await expect(page.getByLabel('Lesson ID')).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: shot(`if-upload-done-${size}`), fullPage: true });
  });

  test(`a zip upload, and a learner opening the lesson from the library at ${size}`, async ({ page, browser, baseURL }) => {
    await page.setViewportSize(VIEWPORTS[size]);
    await page.request.post('/__mock/reset', { data: {} });
    await signInAs(page, 'owner');
    await page.goto('/a/north/manage/packages/new?player=fake');
    await page.getByLabel('Lesson zip').setInputFiles({ name: 'llm.zip', mimeType: 'application/zip', buffer: fixtureZip() });
    await expect(page.getByRole('region', { name: 'What’s in llm.zip' })).toContainText('110 lines');
    await page.getByLabel('Lesson ID').fill('llm-briefly');
    await page.getByRole('button', { name: 'Upload lesson' }).click();
    await page.getByRole('button', { name: 'Publish revision 1' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish revision 1' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Published revision 1' })).toBeVisible();
    await shareWithMorningCohort(page, 'llm-briefly');

    const learner = await browser.newContext({ baseURL, viewport: VIEWPORTS[size] });
    const sam = await learner.newPage();
    await signInAs(sam, 'sam');
    // Thumbnails come from YouTube's image host; stand in a local picture so the screenshot doesn't depend on it.
    await sam.route('https://i.ytimg.com/**', (route) => route.fulfill({ path: join(FIXTURE, 'assets', readdirSync(join(FIXTURE, 'assets'))[0]) }));
    // One failed graded attempt, so the card shows the learner's standing (the viewer's quiz page is Expert-coder's).
    const attempt = await sam.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts', { data: { revision: 1, answers: GRADED_FAIL } });
    expect(attempt.status()).toBe(200);
    await sam.goto('/a/north');
    const card = sam.getByRole('list', { name: 'Lessons' }).getByRole('link', { name: new RegExp(TITLE) });
    await expect(card).toHaveAccessibleDescription(/07:58 Synthetic fixture · 8 questions/);
    await expect(card).toContainText('Quiz not passed · best 5 of 8');
    await sam.screenshot({ path: shot(`if-library-${size}`) });

    await card.click();
    await expect(sam).toHaveURL(/\/a\/north\/lessons\/llm-briefly\/view$/);
    await expect(sam.getByRole('heading', { name: TITLE })).toBeVisible();
    const stills = sam.locator('img');
    await expect(stills).toHaveCount(6);
    await expect.poll(() => stills.evaluateAll((imgs) => imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await learner.close();
  });
}

test('only admins see the upload link and page', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await page.request.post('/__mock/reset', { data: {} });
  await signInAs(page, 'dana');
  await page.goto('/a/north/manage');
  await expect(page.getByRole('navigation', { name: 'Authoring' }).getByRole('link', { name: 'Upload lesson' })).toHaveCount(0);
  await page.goto('/a/north/manage/packages/new');
  await expect(page.getByText('Only academy admins can upload and publish lessons.')).toBeVisible();
});

// M3 work order Amendment 1: light and dark follow the device, with no in-page switch, and keep AA contrast in both.
test('library and upload follow the device appearance, switching without a reload, at AA contrast', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await page.request.post('/__mock/reset', { data: {} });
  await signInAs(page, 'owner');
  const pkg = JSON.parse(readFileSync(join(FIXTURE, 'lesson.json'), 'utf8'));
  const quiz = JSON.parse(readFileSync(join(FIXTURE, 'quiz.json'), 'utf8'));
  expect((await page.request.post('/api/a/north/packages', { data: { lesson_id: 'llm-briefly', package: pkg, quiz } })).status()).toBe(201);
  for (const name of readdirSync(join(FIXTURE, 'assets'))) {
    await page.request.put(`/api/a/north/assets/${name.split('.')[0]}`, { data: readFileSync(join(FIXTURE, 'assets', name)), headers: { 'Content-Type': 'image/png' } });
  }
  expect((await page.request.post('/api/a/north/lessons/llm-briefly/revisions/1/publish')).ok()).toBe(true);
  await shareWithMorningCohort(page, 'llm-briefly');
  await page.request.post('/api/a/north/lessons/llm-briefly/quiz/attempts', { data: { revision: 1, answers: GRADED_FAIL } });
  await page.route('https://i.ytimg.com/**', (route) => route.fulfill({ path: join(FIXTURE, 'assets', readdirSync(join(FIXTURE, 'assets'))[0]) }));

  /** WCAG 2.2 contrast of an element's text against the first opaque background behind it. */
  const contrast = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    let bg: number[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const c = rgb(getComputedStyle(node).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] === 1)) { bg = c; break; }
    }
    const fg = rgb(getComputedStyle(el).color);
    const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  });
  const bodyBackground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/a/north');
  await expect(page.getByText('Quiz not passed · best 5 of 8')).toBeVisible();
  expect(await bodyBackground()).toBe('rgb(242, 244, 248)');
  const checks = ['.em-page-title', '.em-library-title', '.em-library-meta', '.em-pill[data-tone="clay"]'];
  for (const selector of checks) expect(await contrast(selector), `${selector} in light`).toBeGreaterThanOrEqual(4.5);

  // Switch without reloading, as the device would.
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await bodyBackground()).toBe('rgb(10, 15, 28)');
  for (const selector of checks) expect(await contrast(selector), `${selector} in dark`).toBeGreaterThanOrEqual(4.5);
  await page.getByRole('link', { name: new RegExp(TITLE) }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineColor);
  expect(ring).toBe('rgb(122, 162, 255)'); // --em-focus in dark: 7.6:1 on the page
  await page.screenshot({ path: shot('if-library-dark-1280') });

  await page.goto('/a/north/manage/packages/new?player=fake');
  await page.getByLabel('Lesson folder').setInputFiles(FIXTURE);
  await page.getByLabel('Lesson ID').fill('llm-briefly');
  await expect(page.getByLabel('Lesson ID')).toHaveValue('llm-briefly');
  await expect(page.getByRole('region', { name: 'What’s in if-lesson' })).toContainText('8 graded questions');
  for (const selector of ['.em-page-title', '.em-lead', '.em-package-facts dt', '.em-hint']) {
    expect(await contrast(selector), `${selector} in dark`).toBeGreaterThanOrEqual(4.5);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: shot('if-upload-check-dark-1280'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await bodyBackground()).toBe('rgb(242, 244, 248)');
});
