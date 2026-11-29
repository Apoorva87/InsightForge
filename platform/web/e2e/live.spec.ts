import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { apiPort } from '../playwright.live.config';
import type { Course, ProgressEvent } from '../src/api/types';

const coursePath = '/a/north/courses/foundations';
const lessonId = 'live-playback-check';
const lessonPath = `${coursePath}/lessons/${lessonId}`;
const run = promisify(execFile);

interface MoviePlayer extends HTMLElement {
  getPlayerState(): number;
  getCurrentTime(): number;
  playVideo(): void;
  pauseVideo(): void;
}

const youtube = (page: Page) => page.frameLocator('iframe[title="Video: Live playback check"]').locator('#movie_player');
const timeline = (page: Page) => page.getByRole('slider', { name: 'Lesson timeline' });
const video = (page: Page) => youtube(page).evaluate((element: MoviePlayer) => ({
  state: element.getPlayerState(), time: element.getCurrentTime(),
}), undefined, { timeout: 3000 });
const cue = (page: Page, text: string) => page.getByRole('option').filter({ hasText: text });

function progressWrites(page: Page) {
  const writes: ProgressEvent[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api' + lessonPath) {
      writes.push(request.postDataJSON());
    }
  });
  return writes;
}

async function signInSam(page: Page) {
  await page.goto('/dev/sign-in');
  await page.getByRole('button', { name: 'Sign in as sam' }).click();
  await expect(page).toHaveURL(/\/a\/north$/);
  await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
}

async function savedResume(page: Page) {
  const response = await page.request.get('/api' + coursePath);
  expect(response.ok()).toBe(true);
  const course: Course = await response.json();
  return course.lessons.find((lesson) => lesson.lesson_id === lessonId)!.resume_s;
}

test.beforeAll(async () => {
  const script = fileURLToPath(new URL('./live/publish-fixture.mjs', import.meta.url));
  const { stdout } = await run(process.execPath, [script, String(apiPort)]);
  const receipt = JSON.parse(stdout);
  expect(receipt).toMatchObject({ lesson_id: lessonId, course_revision: 1, lesson_revision: 1, import_status: 201 });
  console.log('Live fixture publication', JSON.stringify(receipt));
});

test('YouTube seeks before playback, follows transcript cues, and preserves resume across browsers', async ({
  page, browser, baseURL, viewport,
}) => {
  await signInSam(page);
  const writes = progressWrites(page);
  await page.goto(lessonPath, { waitUntil: 'domcontentloaded' });
  await expect(timeline(page)).toBeEnabled({ timeout: 30_000 });
  expect(writes).toEqual([]);

  const first = cue(page, 'Checkpoint label at 50 seconds.');
  await first.click();
  await expect.poll(async () => {
    const { time, state } = await video(page);
    return Math.abs(time - 50) <= 1 && state !== 1 && state !== 3;
  }, { message: 'YouTube should seek to 50 seconds and stay paused before first play', timeout: 20_000 }).toBe(true);
  await expect(first).toHaveAttribute('aria-current', 'true');
  console.log('Pre-play cue reached', await video(page));

  await youtube(page).evaluate((element: MoviePlayer) => element.playVideo());
  await expect.poll(async () => {
    const { state, time } = await video(page);
    const displayed = Number(await timeline(page).getAttribute('aria-valuenow'));
    return state === 1 && Math.abs(time - displayed) <= 1;
  }, { message: 'Timeline should stay within one second of YouTube during playback', timeout: 15_000 }).toBe(true);

  const following = cue(page, 'Checkpoint label at 1 minute 0 seconds.');
  await expect(following).toHaveAttribute('aria-current', 'true', { timeout: 20_000 });
  const boundary = await video(page);
  expect(boundary.time).toBeGreaterThanOrEqual(59.5);
  expect(boundary.time).toBeLessThan(69.5);
  console.log('Highlight followed YouTube across the 60-second boundary', boundary);

  await youtube(page).evaluate((element: MoviePlayer) => element.pauseVideo());
  await expect.poll(async () => (await video(page)).state).toBe(2);
  const paused = (await video(page)).time;
  await expect.poll(async () => {
    const resume = await savedResume(page);
    return resume !== null && Math.abs(resume - paused) <= 1;
  }).toBe(true);
  const beforeOpen = (await savedResume(page))!;

  const second = await browser.newContext({ baseURL, viewport });
  try {
    const next = await second.newPage();
    await signInSam(next);
    // The learner home is now the InsightForge library; this legacy lesson page is opened directly.
    expect(await savedResume(next)).toBeCloseTo(beforeOpen, 0);
    const openingWrites = progressWrites(next);
    await next.goto(lessonPath, { waitUntil: 'domcontentloaded' });
    await expect(timeline(next)).toBeEnabled({ timeout: 30_000 });
    expect(openingWrites).toEqual([]);
    await expect.poll(async () => {
      const { time, state } = await video(next);
      return Math.abs(time - beforeOpen) <= 1 && state !== 1 && state !== 3;
    }, { message: 'Second browser should open YouTube within one second of the saved resume', timeout: 20_000 }).toBe(true);
    expect(openingWrites.filter(({ resume_s }) => resume_s === 0)).toEqual([]);
    expect(await savedResume(next)).toBe(beforeOpen);
    console.log('Second browser kept the server resume and opened YouTube at', { beforeOpen, ...await video(next) });
  } finally {
    await second.close();
  }
});
