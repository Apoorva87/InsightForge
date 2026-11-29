import { test, expect } from '@playwright/test';
import { LESSON, VIEWPORTS, signIn } from './helpers';

// The real YouTubePlayer adapter on the fixture's placeholder ID. Needs network access to youtube.com.
for (const size of [1280, 1440] as const) {
  test(`embed error with the real adapter at ${size}`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[size]);
    await signIn(page, 'sam');
    await page.goto(LESSON);
    const panel = page.locator('.em-embed-error');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("This video can't play here.")).toBeVisible();
    const code = await panel.getAttribute('data-code');
    test.info().annotations.push({ type: 'onError code', description: String(code) });
    console.log(`onError code from the real adapter: ${code}`);
    // The transcript stays usable: Enter highlights a cue, and focus never enters the IFrame.
    const row = page.locator('#cue-row-cue-5');
    await row.click();
    await expect(row).toHaveAttribute('data-highlighted', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('#cue-row-cue-6')).toHaveAttribute('data-highlighted', 'true');
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
    await expect(page.getByRole('slider', { name: 'Lesson timeline' })).toHaveAttribute('aria-disabled', 'true');
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `screenshots/lesson-embed-error-${size}.png` });
  });
}
