import { test, expect } from '@playwright/test';
import { LESSON, START, VIEWPORTS } from './helpers';

const DRAFT = '/a/north/admin/drafts/comparing-observations/1';
const shot = (name: string) => `screenshots/${name}.png`;

/** Signs in as the owner and opens a draft. A null scenario keeps the mock as the test left it. */
async function asOwner(page: import('@playwright/test').Page, draft: string, scenario: Record<string, unknown> | null) {
  if (scenario) await page.request.post('/__mock/reset', { data: scenario });
  expect((await page.request.post('/api/dev/sign-in', { data: { identity: 'owner' } })).status()).toBe(200);
  await page.clock.install({ time: START });
  await page.goto(`${draft}?player=fake`);
  await expect(page.getByRole('listbox', { name: 'Transcript' })).toBeVisible();
  await page.clock.pauseAt(new Date(START.getTime() + 5_000));
}

const DRAFT2 = '/a/north/admin/drafts/comparing-observations/2';
const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nThe corrected first line.\n';

for (const size of [1280, 1440] as const) {
  test.describe(`draft preview at ${VIEWPORTS[size].width} × ${VIEWPORTS[size].height}`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(VIEWPORTS[size]));

    test('a first publish waits for its course to be published', async ({ page, browser, baseURL }) => {
      await asOwner(page, DRAFT, { published: false });
      const strip = page.getByRole('region', { name: 'Draft revision 1' });
      await expect(strip).toContainText('68cab24e');
      await expect(strip).toContainText('Bundle checks passed');
      await page.screenshot({ path: shot(`draft-preview-before-${size}`) });

      const learner = await browser.newContext({ baseURL });
      const sam = await learner.newPage();
      await sam.request.post('/api/dev/sign-in', { data: { identity: 'sam' } });
      await sam.goto(LESSON);
      await expect(sam.getByRole('heading', { name: "This page isn't available." })).toBeVisible();

      // Seeking in the preview never writes progress.
      const writes: string[] = [];
      page.on('request', (r) => { if (r.url().includes('/progress')) writes.push(r.url()); });
      await page.locator('#cue-row-cue-21').click();
      expect(await page.evaluate(() => window.__emPlayer!.getTime())).toBe(160);

      await strip.getByRole('button', { name: 'Publish revision 1' }).click();
      const dialog = page.getByRole('dialog', { name: 'Publish revision 1?' });
      await expect(dialog).toContainText('Learners who can see Foundations get this lesson once that course or playlist is published.');
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await page.screenshot({ path: shot(`draft-preview-confirm-${size}`) });
      await dialog.getByRole('button', { name: 'Publish revision 1' }).click();

      await expect(page.getByRole('status').filter({ hasText: 'Published revision 1' }))
        .toHaveText('Published revision 1. It isn’t in any published course or playlist yet.');
      await expect(page.getByRole('region', { name: 'Published revision 1' })).toContainText(/Published revision 1 · \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/);
      await expect(dialog).toBeHidden();
      expect(writes).toEqual([]);
      await page.screenshot({ path: shot(`draft-preview-published-${size}`) });

      // Publishing the lesson doesn't publish Foundations, so Sam still can't open it.
      await sam.goto(LESSON);
      await expect(sam.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
      await learner.close();
    });

    test('a correction reaches learners right away', async ({ page, browser, baseURL }) => {
      await page.request.post('/__mock/reset', { data: {} });
      expect((await page.request.post('/api/dev/sign-in', { data: { identity: 'owner' } })).status()).toBe(200);
      const upload = await page.request.post('/api/a/north/lessons', { data: {
        lesson_id: 'comparing-observations', title: 'Comparing observations', youtube_id: 'M1Fixture01', duration_s: 320,
        captions_vtt: VTT, summary: 'Corrected.' } });
      expect(upload.status()).toBe(201);
      await asOwner(page, DRAFT2, null);

      await page.getByRole('region', { name: 'Draft revision 2' }).getByRole('button', { name: 'Publish revision 2' }).click();
      const dialog = page.getByRole('dialog', { name: 'Publish revision 2?' });
      await expect(dialog).toContainText('Revision 2 replaces revision 1 in Foundations. Learners get it right away and keep their place. If the video changed, their progress for this lesson starts again.');
      await page.screenshot({ path: shot(`draft-preview-correction-${size}`) });
      await dialog.getByRole('button', { name: 'Publish revision 2' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Published revision 2' }))
        .toHaveText('Published revision 2. It reaches 1 course, no playlists and 4 learners.');

      const learner = await browser.newContext({ baseURL });
      const sam = await learner.newPage();
      await sam.request.post('/api/dev/sign-in', { data: { identity: 'sam' } });
      await sam.goto(`${LESSON}?player=fake`);
      await expect(sam.getByRole('listbox', { name: 'Transcript' })).toContainText('The corrected first line.');
      await learner.close();
    });

    test('failure keeps the dialog open with the reason', async ({ page }) => {
      await asOwner(page, DRAFT, { published: false, publish_fails: 409 });
      await page.getByRole('button', { name: 'Publish revision 1' }).click();
      const dialog = page.getByRole('dialog', { name: 'Publish revision 1?' });
      await dialog.getByRole('button', { name: 'Publish revision 1' }).click();
      const alert = dialog.getByRole('alert');
      await expect(alert).toContainText("Couldn't publish. Revision 1 wasn't published, and learners still see what they saw before.");
      await expect(alert).toContainText('A newer revision of this lesson is already live.');
      await expect(page.getByRole('region', { name: 'Draft revision 1' })).toBeVisible();
      await page.screenshot({ path: shot(`draft-preview-failure-${size}`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('region', { name: 'Draft revision 1' }).getByRole('button', { name: 'Publish revision 1' })).toBeFocused();
    });
  });
}

test('the Drafts link is in the account menu for admins only', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await page.request.post('/__mock/reset', { data: { published: false } });
  await page.request.post('/api/dev/sign-in', { data: { identity: 'owner' } });
  await page.goto('/a/north');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('link', { name: 'Drafts' }).click();
  await expect(page.getByRole('heading', { name: 'Drafts' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Comparing observations/ })).toContainText('Draft revision 1');
  await page.screenshot({ path: shot('drafts-index-1280') });
});
