import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import chapters from '../../fixtures/bundles/north/chapters.json' with { type: 'json' };
import cues from '../../fixtures/bundles/north/transcript.json' with { type: 'json' };
import manifest from '../../fixtures/bundles/north/manifest.json' with { type: 'json' };
import { apiPort } from '../playwright.integration.config';
import { LESSON, player } from './helpers';
import { startIntegrationApi } from './integration-api.mjs';

const run = promisify(execFile);
const v2 = new URL('../../', import.meta.url);
const unavailableHeading = "This page isn't available.";
const progressPath = '/api' + LESSON;
const sessionName = 'edumentor_v2_session';

interface PublicationReceipt {
  academy: string;
  course: string;
  digest: string;
  import_status: number;
  lesson_id: string;
  lesson_revision: number;
  course_revision: number;
}

async function publish(academy: 'north' | 'west'): Promise<PublicationReceipt> {
  const { stdout } = await run('npm', [
    'run', '--silent', 'publish:local', '--', '--academy', academy, '--course', 'foundations', '--port', String(apiPort),
    'fixtures/bundles/' + academy,
  ], { cwd: v2 });
  return JSON.parse(stdout);
}

async function signInSam(page: Page, playerQuery = '?player=fake') {
  await page.goto('/dev/sign-in' + playerQuery);
  const signedIn = page.waitForResponse((response) => response.url().endsWith('/api/dev/sign-in')
    && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Sign in as sam' }).click();
  expect((await signedIn).status()).toBe(200);
  await expect(page).toHaveURL(/\/a\/north$/);
  await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
}

let api: Awaited<ReturnType<typeof startIntegrationApi>>;
test.beforeEach(async () => { api = await startIntegrationApi(apiPort); });
test.afterEach(async () => { await api?.close(); });

test('owner publishes, Sam resumes with a slow player, and access is enforced', async ({
  page, browser, baseURL, viewport,
}, testInfo) => {
  const receipt = await publish('north');
  expect(receipt).toEqual({
    academy: 'north', course: 'foundations', digest: expect.stringMatching(/^[a-f0-9]{64}$/), import_status: 201,
    lesson_id: manifest.lesson_id, lesson_revision: 1, course_revision: 1,
  });
  await testInfo.attach('North publication receipt', { body: JSON.stringify(receipt), contentType: 'application/json' });
  console.log('North publication receipt', JSON.stringify(receipt));

  // Apply the same publication flow to West so the forbidden course really exists.
  expect(await publish('west')).toMatchObject({ academy: 'west', course_revision: 1 });

  await page.clock.install({ time: new Date() });
  await signInSam(page);
  // The learner home is now the InsightForge library, which lists packages only; this M1 captions lesson is opened
  // by its address instead.
  await page.goto(`${LESSON}?player=fake`);
  await expect(page).toHaveURL(new RegExp(`${LESSON}\\?player=fake$`));
  await expect(page.getByRole('listbox', { name: 'Transcript' })).toBeVisible();
  await page.clock.pauseAt(new Date(Date.now() + 5_000));

  const chapterStart = cues.find(({ id }) => id === chapters[2].first_cue_id)!;
  const row = page.locator('#cue-row-' + chapterStart.id);
  await row.click();
  expect(await player.time(page)).toBeCloseTo(chapterStart.start_s, 5);
  await expect(row).toHaveAttribute('aria-current', 'true');

  await player.play(page);
  await page.clock.runFor(40_000);
  await player.pause(page);
  const paused = await player.time(page);
  expect(paused).toBeCloseTo(chapterStart.start_s + 40, 5);
  await expect.poll(async () => {
    const response = await page.request.get(progressPath);
    const { progress } = await response.json();
    return progress;
  }).toMatchObject({ resume_s: paused, watched_intervals: [[chapterStart.start_s, paused]] });

  const second = await browser.newContext({ baseURL, viewport });
  try {
    expect((await second.cookies()).length).toBe(0);
    const next = await second.newPage();
    await next.clock.install({ time: new Date() });
    await signInSam(next, '?player=fake&ready=slow');
    const firstCookie = (await page.context().cookies()).find((cookie) => cookie.name === sessionName);
    const secondCookie = (await second.cookies()).find((cookie) => cookie.name === sessionName);
    expect(Boolean(firstCookie && secondCookie && firstCookie.value !== secondCookie.value)).toBe(true);

    // The learner home is now the InsightForge library, so the saved position is read from the API.
    const saved = (await (await next.request.get(progressPath)).json()).progress.resume_s as number;
    expect(Math.abs(saved - paused)).toBeLessThanOrEqual(30);
    const openingWrites: string[] = [];
    next.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().endsWith(progressPath)) {
        openingWrites.push(request.postData() ?? '');
      }
    });
    await next.clock.pauseAt(new Date(Date.now() + 5_000));
    await next.goto(`${LESSON}?player=fake&ready=slow`);
    await expect(next.getByRole('listbox', { name: 'Transcript' })).toBeVisible();
    await expect(next.getByRole('slider')).toBeDisabled();
    expect(await player.time(next)).toBe(0);
    expect(openingWrites).toEqual([]);
    await next.clock.runFor(1500);
    await expect(next.getByRole('slider')).toBeEnabled();
    await expect.poll(() => player.time(next)).toBeCloseTo(paused, 5);
    expect(openingWrites).toEqual([]);
    console.log(`Sam sought to ${chapterStart.start_s}s, paused at ${paused}s and resumed at ${await player.time(next)}s in a second browser context`);

    const third = await browser.newContext({ baseURL, viewport });
    try {
      const fresh = await third.newPage();
      await signInSam(fresh);
      const response = await fresh.request.get(progressPath);
      expect(response.ok()).toBe(true);
      expect(await response.json()).toMatchObject({ progress: { resume_s: 200 } });
      console.log('Slow player sent no progress PUT on open; a third context still read 03:20 from the API');
    } finally {
      await third.close();
    }

    const unavailable = next.getByRole('heading', { name: unavailableHeading });
    let previous: string | undefined;
    for (const path of [
      '/a/west/courses/foundations',
      '/a/west/courses/missing',
      '/a/west/courses/foundations/lessons/' + manifest.lesson_id,
      '/a/west/courses/foundations/lessons/missing',
    ]) {
      await next.goto(path);
      await expect(unavailable).toBeVisible();
      await expect(next.getByText('West Academy', { exact: true })).toHaveCount(0);
      await expect(next.locator('.em-mark')).toHaveCount(0);
      const visible = await next.locator('body').innerText();
      if (previous !== undefined) expect(visible).toBe(previous);
      previous = visible;
    }
    for (const path of ['/api/a/west/courses/foundations', '/api/a/west/courses/missing']) {
      const response = await next.request.get(path);
      expect(response.status()).toBe(404);
      expect(await response.json()).toEqual({ error: 'Unavailable' });
    }
    console.log('Existing and missing West courses and lessons showed the same unbranded unavailable page');

    await api.revokeSam();
    await next.goto(LESSON + '?player=fake');
    await expect(unavailable).toBeVisible();
    const revoked = await next.request.get(progressPath);
    expect(revoked.status()).toBe(404);
    expect(await revoked.json()).toEqual({ error: 'Unavailable' });
    console.log('The existing Sam session lost access on the next navigation after service SQL revocation');
  } finally {
    await second.close();
  }
});

test('group quiz reports display eligible first attempts and explicitly suppress small cells', async ({ page, baseURL }) => {
  const { groupId, finish } = await api.seedReportingCohort();
  const signIn = await page.request.post('/api/dev/sign-in', { data: { identity: 'dana' }, headers: { Origin: baseURL! } });
  expect(signIn.status()).toBe(200);

  const reportPath = `/a/north/reports/groups/${groupId}`;
  async function openReport() {
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api' + reportPath);
    await page.goto(reportPath);
    const report = await (await response).json();
    await page.getByText('First attempts (current grading version)', { exact: true }).click();
    return report.courses.find(({ slug }: { slug: string }) => slug === 'reporting').lessons[0].quiz.questions;
  }
  const table = page.getByRole('table', { name: 'Reading observations quiz questions' });
  const suppressed = [
    { id: 'g1', prompt: 'Which reading is unusual?', suppressed: true },
    { id: 'g2', prompt: 'Which reading is invalid?', suppressed: true },
    { id: 'g3', prompt: 'Which reading comes first?', suppressed: true },
  ];
  expect(await openReport()).toEqual(suppressed);
  await expect(table.getByText('Too few responses', { exact: true })).toHaveCount(3);
  await expect(table).not.toContainText(/\d+ of \d+|NaN/);

  await finish();
  expect(await openReport()).toEqual([
    ...suppressed.slice(0, 2),
    { ...suppressed[2], suppressed: false, answered: 36, correct: 18 },
  ]);
  await expect(table.getByRole('row', { name: /Which reading comes first/ })).toContainText('18 of 36');
  await expect(table.getByText('Too few responses', { exact: true })).toHaveCount(2);
});
