import { test, expect, type Page } from '@playwright/test';
import { LESSON, START, VIEWPORTS, openFakeLesson, player, signIn, transcriptGeometry } from './helpers';

const shot = (name: string) => `screenshots/${name}.png`;
const transcript = (page: Page) => page.getByRole('listbox', { name: 'Transcript' });

for (const size of [1280, 1440] as const) {
  test.describe(`at ${VIEWPORTS[size].width} × ${VIEWPORTS[size].height}`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize(VIEWPORTS[size]));

    test('lesson while following', async ({ page }) => {
      await signIn(page, 'sam');
      await openFakeLesson(page);
      await player.play(page);
      await page.clock.runFor(40_000);
      await player.pause(page);
      expect(await player.time(page)).toBeCloseTo(172.5, 5);

      const video = await page.locator('.em-video').boundingBox();
      expect(video!.width).toBeGreaterThanOrEqual(640);
      expect(video!.height).toBeGreaterThanOrEqual(360);
      const geometry = await transcriptGeometry(page);
      expect(geometry.visibleCount).toBeGreaterThanOrEqual(8);
      expect(geometry.active?.id).toBe('cue-row-cue-22');
      expect(geometry.activeVisible).toBe(true);
      // About a third of the way down the list.
      expect(Math.abs(geometry.activeOffset! - geometry.listHeight / 3)).toBeLessThan(30);
      await expect(page.getByRole('button', { name: 'Following playback' })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { level: 2, name: 'Explain the pattern' })).toBeVisible();

      const outline = page.getByRole('navigation', { name: 'Course outline' });
      if (size === 1440) {
        await expect(page.getByRole('button', { name: 'Hide course outline' })).toHaveAttribute('aria-expanded', 'true');
        expect((await outline.boundingBox())!.width).toBe(260);
        await expect(page.getByRole('button', { name: /Explain the pattern/ })).toHaveAttribute('aria-current', 'true');
      } else {
        await expect(page.getByRole('button', { name: 'Show course outline' })).toHaveAttribute('aria-expanded', 'false');
        expect((await outline.boundingBox())!.width).toBe(60);
      }
      expect((await page.getByTestId('side-panel').boundingBox())!.width).toBe(size === 1440 ? 400 : 380);
      await page.screenshot({ path: shot(`lesson-following-${size}`) });
    });

    test('lesson after scrolling away', async ({ page }) => {
      await signIn(page, 'sam');
      await openFakeLesson(page);
      const list = transcript(page);
      await list.hover();
      await page.mouse.wheel(0, -900);
      await expect(page.getByRole('button', { name: 'Follow playback' })).toHaveAttribute('aria-pressed', 'false');
      await player.play(page);
      await page.clock.runFor(40_000);
      await player.pause(page);
      const away = await transcriptGeometry(page);
      expect(away.active?.id).toBe('cue-row-cue-22');
      expect(away.activeVisible).toBe(false); // the list stayed where the learner put it
      await page.mouse.move(0, 0);
      await page.screenshot({ path: shot(`lesson-scrolled-away-${size}`) });

      await page.getByRole('button', { name: 'Follow playback' }).click();
      await expect(page.getByRole('button', { name: 'Following playback' })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await transcriptGeometry(page)).activeVisible).toBe(true);
    });

    test('unavailable page', async ({ page }) => {
      await signIn(page, 'sam');
      await page.goto('/a/west/courses/foundations/lessons/comparing-observations');
      await expect(page.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
      const forbidden = await page.locator('main').innerText();
      await page.screenshot({ path: shot(`unavailable-${size}`) });
      await page.goto('/a/north/courses/foundations/lessons/no-such-lesson');
      await expect(page.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
      expect(await page.locator('main').innerText()).toBe(forbidden);
      await page.goto('/a/north/courses/no-such-course/lessons/comparing-observations');
      expect(await page.locator('main').innerText()).toBe(forbidden);
      await page.goto('/a/nowhere');
      expect(await page.locator('main').innerText()).toBe(forbidden);
    });
  });
}

test.describe('keyboard', () => {
  test.beforeEach(async ({ page }) => page.setViewportSize(VIEWPORTS[1280]));

  test('switcher: opens from the keyboard, Escape returns focus', async ({ page }) => {
    await signIn(page, 'dana');
    await page.goto('/a/west');
    await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
    await page.keyboard.press('Tab');
    const switcher = page.getByRole('button', { name: 'West Academy, Learner. Switch academy' });
    await expect(switcher).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(switcher).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'North Academy, Educator' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(switcher).toBeFocused();
    await expect(switcher).toHaveAttribute('aria-expanded', 'false');
  });

  test('full path without a mouse: shell, transcript, seek, ruler, notes', async ({ page }) => {
    await signIn(page, 'sam');
    await page.clock.install({ time: START });
    // The learner home is now the InsightForge lesson library; this legacy lesson page is opened directly.
    await page.goto(`${LESSON}?player=fake`);
    await expect(page.getByRole('listbox', { name: 'Transcript' })).toBeVisible();

    const tabTo = async (locator: ReturnType<Page['locator']>, max = 15) => {
      for (let i = 0; i < max && !(await locator.evaluate((el) => el === document.activeElement)); i += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(locator).toBeFocused();
    };
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'North Academy' })).toBeFocused();
    await page.clock.pauseAt(new Date(START.getTime() + 5_000));
    expect(await player.time(page)).toBe(132.5); // opening resumes once the player is ready

    const ruler = page.getByRole('slider', { name: 'Lesson timeline' });
    await tabTo(ruler);
    await page.keyboard.press('ArrowRight');
    expect(await player.time(page)).toBe(137.5);
    await page.keyboard.press('Shift+ArrowRight');
    expect(await player.time(page)).toBe(160);
    await page.keyboard.press('Shift+ArrowLeft');
    expect(await player.time(page)).toBe(80);
    await expect(ruler).toBeFocused();

    await page.keyboard.press('/');
    await expect(page.getByRole('searchbox', { name: 'Search this lesson' })).toBeFocused();
    await page.keyboard.press('Tab'); // following toggle
    await page.keyboard.press('Tab'); // the transcript's single tab stop, on the active cue
    await expect(page.locator('#cue-row-cue-11')).toBeFocused();
    await expect(page.locator('[role="option"][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#cue-row-cue-13')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await player.time(page)).toBe(96);
    expect(await player.state(page)).not.toBe('playing'); // seeking while paused stays paused
    await expect(page.locator('#cue-row-cue-13')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.locator('#cue-row-cue-40')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.locator('#cue-row-cue-1')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');

    // Notes follow the playhead and sit in a labelled landmark after the transcript.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('complementary', { name: 'Chapter notes' })).toContainText('Chapter 1 of 4, 00:00–01:20');
  });

  test('switching academy goes to the destination home and drops the old academy', async ({ page }) => {
    await signIn(page, 'dana');
    const libraries: string[] = [];
    page.on('request', (r) => { if (r.url().endsWith('/packages')) libraries.push(new URL(r.url()).pathname); });
    await page.goto('/a/west');
    await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
    await page.getByRole('button', { name: 'West Academy, Learner. Switch academy' }).click();
    await page.getByRole('button', { name: 'North Academy, Educator' }).click();
    await expect(page).toHaveURL(/\/a\/north$/);
    await expect(page.getByText(/Nothing has been shared with you here yet/)).toBeVisible();
    // Dev StrictMode may ask twice; what matters is the order, and that nothing for West follows the switch.
    expect([...new Set(libraries)]).toEqual(['/api/a/west/packages', '/api/a/north/packages']);
    expect(libraries.slice(libraries.indexOf('/api/a/north/packages'))).not.toContain('/api/a/west/packages');
  });
});

test.describe('layout and contrast', () => {
  test('200% zoom reflows to one column with nothing clipped', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 400 }); // 1280 × 800 at 200%
    await signIn(page, 'sam');
    await openFakeLesson(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const stage = (await page.locator('.em-stage').boundingBox())!;
    const tx = (await page.getByRole('region', { name: 'Transcript', exact: true }).boundingBox())!;
    const notes = (await page.getByTestId('side-panel').boundingBox())!;
    expect(stage.x).toBe(tx.x);
    expect(tx.x).toBe(notes.x);
    expect(stage.y).toBeLessThan(tx.y);
    expect(tx.y).toBeLessThan(notes.y);
    expect(notes.x + notes.width).toBeLessThanOrEqual(640);
    await page.screenshot({ path: shot('lesson-zoom-200'), fullPage: true });
  });

  test('watched, unwatched, active cue and current chapter differ by shape, not only colour', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[1280]);
    await signIn(page, 'sam');
    await openFakeLesson(page);
    const styles = await page.evaluate(() => {
      const mark = (id: string) => getComputedStyle(document.querySelector(`#${id} .em-cue-mark`)!, '::before').width;
      const weight = (sel: string) => getComputedStyle(document.querySelector(sel)!).fontWeight;
      return {
        watched: mark('cue-row-cue-16'), unwatched: mark('cue-row-cue-18'),
        activeWeight: weight('[aria-current="true"] .em-cue-text'), otherWeight: weight('#cue-row-cue-18 .em-cue-text'),
        currentChapter: weight('.em-ruler-chapters [data-current]'), otherChapter: weight('.em-ruler-chapters span:not([data-current])'),
      };
    });
    expect(styles).toEqual({ watched: '3px', unwatched: '1px', activeWeight: '600', otherWeight: '400', currentChapter: '600', otherChapter: '400' });
    await expect(page.getByText('Now playing', { exact: true })).toBeVisible();
    await page.addStyleTag({ content: 'html { filter: grayscale(1); }' });
    await page.screenshot({ path: shot('lesson-greyscale-1280') });
  });
});

test.describe('following with smooth scrolling', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' } });

  test("the transcript's own smooth scrolls never turn following off", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[1280]);
    await signIn(page, 'sam');
    await openFakeLesson(page);
    await player.play(page);
    for (let step = 0; step < 8; step += 1) {
      await page.clock.runFor(8_000); // one cue per step, so each step scrolls the list
      await page.waitForTimeout(700); // let the browser finish the smooth scroll in real time
      const geometry = await transcriptGeometry(page);
      expect(geometry.activeVisible).toBe(true);
      await expect(page.getByRole('button', { name: 'Following playback' })).toHaveAttribute('aria-pressed', 'true');
    }
    await player.pause(page);
    const geometry = await transcriptGeometry(page);
    expect(Math.abs(geometry.activeOffset! - geometry.listHeight / 3)).toBeLessThan(30);
  });
});

test.describe('leaving a lesson never rewinds the saved position', () => {
  const resume = async (page: Page) =>
    (await (await page.request.get('/api/a/north/courses/foundations')).json()).lessons[0].resume_s as number;

  test('with the real adapter, before the player is ready', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[1280]);
    await signIn(page, 'sam');
    await page.goto(LESSON); // dev StrictMode mounts, unmounts and remounts before YouTube is ready
    await expect(page.getByRole('listbox', { name: 'Transcript' })).toBeVisible();
    await page.getByRole('link', { name: 'North Academy' }).click();
    await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
    expect(await resume(page)).toBe(132.5);
  });

  test('an idle tab closing after another device saved a later position', async ({ browser, baseURL }) => {
    const contexts = await Promise.all([1, 2].map(() => browser.newContext({ baseURL })));
    const [idle, active] = await Promise.all(contexts.map((c) => c.newPage()));
    await signIn(idle, 'sam');
    await active.request.post('/api/dev/sign-in', { data: { identity: 'sam' } });
    await idle.goto(`${LESSON}?player=fake`);
    await expect(idle.getByText('Now playing', { exact: true })).toBeVisible();

    await active.clock.install({ time: START });
    await active.goto(`${LESSON}?player=fake`);
    await expect(active.getByText('Now playing', { exact: true })).toBeVisible();
    await active.clock.pauseAt(new Date(START.getTime() + 5_000));
    await player.play(active);
    await active.clock.runFor(40_000);
    await player.pause(active);
    await expect.poll(() => resume(active)).toBe(172.5);

    await idle.getByRole('link', { name: 'North Academy' }).click(); // the idle tab leaves the lesson
    await expect(idle.getByRole('heading', { name: 'Your lessons' })).toBeVisible();
    expect(await resume(idle)).toBe(172.5);
    await Promise.all(contexts.map((c) => c.close()));
  });
});
