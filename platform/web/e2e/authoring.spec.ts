import { test, expect, type Page } from '@playwright/test';
import { VIEWPORTS, signIn } from './helpers';

const VTT = [
  'WEBVTT', '',
  '00:00:00.000 --> 00:00:05.000', 'A gauge board shows the water level in centimetres.', '',
  '00:00:06.000 --> 00:00:11.000', 'Read the mark at the water line, not the splash above it.', '',
  '00:00:12.000 --> 00:00:18.000', 'Write the time beside every reading.', '',
].join('\n');
const shot = (name: string) => `screenshots/${name}.png`;
const SAM = '30000000-0000-4000-8000-000000000002';

async function upload(page: Page, title: string) {
  await page.goto('/a/north/manage/lessons/new?player=fake');
  await page.getByLabel('YouTube link or video ID').fill('https://youtu.be/M7lc1UVf-VE');
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Captions (WebVTT)').setInputFiles({ name: 'gauges.vtt', mimeType: 'text/vtt', buffer: Buffer.from(VTT) });
  await expect(page.getByText('Length 10:00')).toBeVisible();
  await expect(page.getByText('3 captions, the last ending at 00:18')).toBeVisible();
  await page.getByRole('button', { name: 'Add chapter' }).click();
  await page.getByLabel('Chapter 1 heading').fill('Read the board');
  await page.getByRole('button', { name: 'Add chapter' }).click();
  await page.getByLabel('Chapter 2 heading').fill('Record it');
  await page.getByLabel('Chapter 2 start').fill('0:12');
  await page.getByLabel(/^Summary/).fill('Read the water line, then record the time.\n\nSplash and waves make the line look higher than it is.');
}

for (const size of [1280, 1440] as const) {
  test.describe(`authoring at ${VIEWPORTS[size].width} × ${VIEWPORTS[size].height}`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(VIEWPORTS[size]));

    test('an educator uploads a lesson, builds a course and a playlist, and chooses who sees them', async ({ page }) => {
      await signIn(page, 'dana');
      await upload(page, 'Reading gauges');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: shot(`authoring-upload-${size}`) });
      await page.getByRole('button', { name: 'Upload lesson' }).click();
      await expect(page.getByRole('status')).toHaveText('Uploaded revision 1 of Reading gauges as a draft.');

      // Publish the lesson from its page.
      await page.getByRole('link', { name: 'Go to the lesson' }).click();
      await page.getByRole('button', { name: 'Publish revision 1' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Publish revision 1' }).click();
      await expect(page.getByRole('status')).toHaveText('Published revision 1. It isn’t in any published course or playlist yet.');

      // A course for the group.
      await page.getByRole('navigation', { name: 'Authoring' }).getByRole('link', { name: 'New course' }).click();
      await page.getByLabel('Title').fill('Field measurement');
      await page.getByLabel('Intermediate').check();
      await page.getByRole('button', { name: 'Create course' }).click();
      await page.getByLabel('Add a lesson').selectOption({ label: 'Reading gauges' });
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByLabel('Add a lesson').selectOption({ label: 'Comparing observations' });
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('button', { name: 'Publish course' }).click();
      await expect(page.getByRole('status')).toHaveText('Published course revision 1.');
      const who = page.getByRole('group', { name: 'Who can see this' });
      await expect(who.getByText('Everyone in North Academy')).toHaveCount(0); // admins only
      await who.getByRole('checkbox', { name: /Morning cohort/ }).check();
      await who.getByRole('button', { name: 'Save who can see this' }).click();
      await expect(page.getByRole('status')).toHaveText('Saved. Morning cohort can see Field measurement now.');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: shot(`authoring-course-${size}`) });

      // A playlist for one learner.
      await page.getByRole('navigation', { name: 'Authoring' }).getByRole('link', { name: 'New playlist' }).click();
      await page.getByLabel('Title').fill('Gauge refresher');
      await page.getByRole('button', { name: 'Create playlist' }).click();
      await page.getByLabel('Add a lesson').selectOption({ label: 'Reading gauges' });
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('button', { name: 'Publish playlist' }).click();
      await expect(page.getByRole('status')).toHaveText('Published playlist revision 1.');
      await who.getByLabel('Find a learner').fill('sa');
      await who.getByRole('checkbox', { name: 'Sam' }).check();
      await who.getByRole('button', { name: 'Save who can see this' }).click();
      await expect(page.getByRole('status')).toHaveText('Saved. Sam can see Gauge refresher now.');
      const visibility = await (await page.request.get('/api/a/north/authoring')).json();
      expect(visibility.playlists[0].visibility).toMatchObject({ learner_ids: [SAM], group_ids: [] });
    });

    test('server problems appear by their fields', async ({ page }) => {
      await signIn(page, 'owner');
      await upload(page, 'Reading gauges');
      await page.getByLabel('Chapter 2 start').fill('9:00');
      await page.getByRole('button', { name: 'Upload lesson' }).click();
      await expect(page.getByRole('alert')).toContainText('No caption starts at or after 09:00.');
      await expect(page.getByRole('alert')).toBeFocused();
      await page.screenshot({ path: shot(`authoring-upload-error-${size}`), fullPage: true });
    });

    test('reports: a learner and a group', async ({ page }) => {
      await signIn(page, 'owner');
      await page.goto('/a/north/reports');
      await expect(page.getByRole('list', { name: 'Learners' }).getByRole('link')).toHaveCount(5);
      await page.screenshot({ path: shot(`reports-index-${size}`) });
      await page.getByRole('list', { name: 'Groups' }).getByRole('link', { name: /Morning cohort/ }).click();
      const course = page.getByRole('region', { name: 'Foundations' });
      await expect(course).toContainText('2 of 4 learners completed');
      await expect(course.getByRole('row', { name: /Comparing observations/ })).toContainText('Completed 2 · Started 2 · Not started 0');
      await expect(course.getByRole('table', { name: 'Foundations by learner' }).getByRole('row', { name: /Ada Okafor/ })).toContainText(/1 of 1 lesson$/);
      await page.screenshot({ path: shot(`reports-group-${size}`) });
      await course.getByRole('table', { name: 'Foundations by learner' }).getByRole('link', { name: 'Mei Lin' }).click();
      await expect(page.getByRole('region', { name: 'Foundations' })).toContainText(/0 of 1 lesson completed/);
      await page.screenshot({ path: shot(`reports-learner-${size}`) });
      const text = await page.locator('main').innerText();
      expect(text).not.toMatch(/\d{2}:\d{2}/); // no positions or times in a report
    });
  });
}

test('groups: an admin sets members and educators', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await signIn(page, 'owner');
  await page.goto('/a/north/manage/groups/g-morning');
  await expect(page.getByRole('heading', { level: 1, name: 'Morning cohort' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Tomás Ruiz' }).check();
  await page.getByRole('button', { name: 'Save learners' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved. Morning cohort has 5 learners.');
  await page.screenshot({ path: shot('authoring-group-1280') });
});

test('educators report only on their groups', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await signIn(page, 'dana');
  await page.goto('/a/north/reports');
  await expect(page.getByRole('list', { name: 'Learners' }).getByRole('link')).toHaveCount(4);
  await page.goto('/a/north/reports/learners/31000000-0000-4000-8000-000000000004');
  await expect(page.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
});
