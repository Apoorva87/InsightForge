import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { zipSync } from 'fflate';

// The InsightForge publishing scenario through this UI against the real API (see playwright.realapi.config.ts):
// work order steps 2–3a with Amendments 1 and 2. It uses Expert-coder's real LLM package when it exists
// (EM_IF_PACKAGE, default ~/experiments/InsightForge.worktrees/youtube-stream/packages/llm), else the synthetic fixture.
const REAL = process.env.EM_IF_PACKAGE ?? join(process.env.HOME ?? '', 'experiments/InsightForge.worktrees/youtube-stream/packages/llm');
const PACKAGE = existsSync(join(REAL, 'lesson.json')) ? REAL : fileURLToPath(new URL('./fixtures/if-lesson', import.meta.url));
const lesson = JSON.parse(readFileSync(join(PACKAGE, 'lesson.json'), 'utf8')) as { title: string; assets: Array<{ sha256: string }> };
const shot = (name: string) => `screenshots/realapi-${name}.png`;

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

/** The package as `insightforge package --zip` lays it out, unpacked again by the page. */
function packageZip(): Buffer {
  const entries: Record<string, Uint8Array> = { 'lesson.json': readFileSync(join(PACKAGE, 'lesson.json')) };
  for (const name of readdirSync(join(PACKAGE, 'assets'))) entries[`assets/${name}`] = readFileSync(join(PACKAGE, 'assets', name));
  return Buffer.from(zipSync(entries));
}

async function as(browser: Browser, identity: string): Promise<Page> {
  const base = test.info().project.use.baseURL!;
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  // Builder's dev session needs Origin === 'http://' + Host; the Vite proxy keeps Host (changeOrigin: false).
  const response = await page.request.post('/api/dev/sign-in', { data: { identity }, headers: { Origin: base } });
  expect(response.status()).toBe(200);
  return page;
}

test('an admin publishes an InsightForge lesson and a learner opens it from the library', async ({ browser }) => {
  test.setTimeout(180_000);
  console.log(`Package: ${PACKAGE}`);
  const owner = await as(browser, 'owner');

  // 1. A group for Sam.
  await owner.goto('/a/north/manage/groups/new');
  await owner.getByLabel('Group name').fill('Morning cohort');
  await owner.getByRole('checkbox', { name: 'Sam' }).check();
  await owner.getByRole('button', { name: 'Create group' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Morning cohort' })).toBeVisible();

  // 2. Upload the package as one zip, unpacked in the browser; the server parses no archive.
  await owner.getByRole('navigation', { name: 'Authoring' }).getByRole('link', { name: 'Upload lesson' }).click();
  await owner.getByLabel('Lesson zip').setInputFiles({ name: 'llm.zip', mimeType: 'application/zip', buffer: packageZip() });
  const check = owner.getByRole('region', { name: 'What’s in llm.zip' });
  await expect(check).toContainText(`${lesson.assets.length} (`);
  await owner.getByLabel('Lesson ID').fill('llm-briefly');
  await expect(owner.getByRole('button', { name: 'Upload lesson' })).toBeEnabled({ timeout: 30_000 });
  const posted = owner.waitForResponse((r) => r.url().endsWith('/api/a/north/packages') && r.request().method() === 'POST');
  await owner.getByRole('button', { name: 'Upload lesson' }).click();
  const receipt = await (await posted).json();
  console.log('Package receipt', JSON.stringify({ ...receipt, missing_assets: receipt.missing_assets.length }));
  expect(receipt).toMatchObject({ lesson_id: 'llm-briefly', revision: 1, missing_assets: expect.any(Array) });
  const result = owner.getByRole('region', { name: new RegExp(`^Revision 1 of .+ (is uploaded as a draft|is published)$`) });
  await expect(result).toContainText(`The server has ${receipt.cue_count} transcript lines, ${receipt.section_count} sections and ${receipt.still_count} pictures.`);
  await expect(result).toContainText(`${receipt.missing_assets.length} pictures were sent`);
  await owner.screenshot({ path: shot('if-upload-done-1280'), fullPage: true });

  // 3. The draft preview is the real InsightForge shell, served by the API with its CSP.
  const previewResponse = await owner.request.get('/a/north/lessons/llm-briefly/view?revision=1');
  expect(previewResponse.status()).toBe(200);
  expect(previewResponse.headers()['content-security-policy']).toMatch(/default-src 'none'/);
  expect(await previewResponse.text()).toContain('id="lesson-data"');

  // 4. Publish, then share it through a playlist for the group.
  await result.getByRole('button', { name: 'Publish revision 1' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Publish revision 1' }).click();
  await expect(result.getByRole('status')).toHaveText('Published revision 1. It isn’t in any published course or playlist yet.');
  await result.getByRole('link', { name: 'New playlist' }).click();
  await owner.getByLabel('Title').fill('Language models');
  await owner.getByRole('button', { name: 'Create playlist' }).click();
  await owner.getByLabel('Add a lesson').selectOption({ label: lesson.title });
  await owner.getByRole('button', { name: 'Add', exact: true }).click();
  await owner.getByRole('button', { name: 'Publish playlist' }).click();
  await expect(owner.getByRole('status')).toHaveText('Published playlist revision 1.');
  const who = owner.getByRole('group', { name: 'Who can see this' });
  await who.getByRole('checkbox', { name: /Morning cohort/ }).check();
  await who.getByRole('button', { name: 'Save who can see this' }).click();
  await expect(owner.getByRole('status')).toHaveText('Saved. Morning cohort can see Language models now.');

  // 5. Sam opens it from the library: a full-page navigation to the viewer, stills from the academy's asset route.
  const sam = await as(browser, 'sam');
  await sam.goto('/a/north');
  const card = sam.getByRole('list', { name: 'Lessons' }).getByRole('link', { name: new RegExp(lesson.title) });
  await expect(card).toBeVisible();
  await sam.screenshot({ path: shot('if-library-1280') });
  const requests: string[] = [];
  sam.on('request', (r) => requests.push(r.url()));
  const stills = new Set<number>();
  sam.on('response', (r) => { if (r.url().includes('/api/a/north/assets/')) stills.add(r.status()); });
  const [viewer] = await Promise.all([sam.waitForResponse((r) => r.url().endsWith('/a/north/lessons/llm-briefly/view')), card.click()]);
  expect(viewer.status()).toBe(200);
  await expect(sam).toHaveURL(/\/a\/north\/lessons\/llm-briefly\/view$/);
  await expect.poll(() => [...stills]).toEqual([200]);
  await expect(sam.locator('[id*="chat" i], [class*="chat" i]')).toHaveCount(0);
  await sam.screenshot({ path: shot('if-viewer-1280') });
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect(requests.filter((u) => u.startsWith(origin) && /\.(mp4|webm|m4v)(\?|$)/.test(u))).toEqual([]);
  expect(requests.filter((u) => u.includes('cdn.jsdelivr.net'))).toEqual([]);

  // 6. A West member gets the same answer as for a lesson that doesn't exist, for the page and a still.
  const pat = await as(browser, 'pat');
  const missingPage = await pat.request.get('/a/north/lessons/no-such-lesson/view');
  const page = await pat.request.get('/a/north/lessons/llm-briefly/view');
  expect([page.status(), await page.text()]).toEqual([missingPage.status(), await missingPage.text()]);
  const still = await pat.request.get(`/api/a/north/assets/${lesson.assets[0].sha256}`);
  const randomStill = await pat.request.get(`/api/a/north/assets/${'0'.repeat(64)}`);
  expect([still.status(), await still.text()]).toEqual([randomStill.status(), await randomStill.text()]);

  // 7. Uploading the same folder again sends no pictures: the server already has them.
  await owner.goto('/a/north/manage/packages/new');
  await owner.getByLabel('Lesson folder').setInputFiles(PACKAGE);
  await owner.getByLabel('Lesson ID').fill('llm-briefly');
  await expect(owner.getByRole('button', { name: 'Upload lesson' })).toBeEnabled({ timeout: 30_000 });
  await owner.getByRole('button', { name: 'Upload lesson' }).click();
  await expect(owner.getByRole('heading', { name: `Revision 1 of ${lesson.title} is already published` })).toBeVisible();
  await expect(owner.getByText(/It already had every picture\./)).toBeVisible();
});
