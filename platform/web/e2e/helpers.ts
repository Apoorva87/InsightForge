import { expect, type Page } from '@playwright/test';

export const LESSON = '/a/north/courses/foundations/lessons/comparing-observations';
export const VIEWPORTS = { 1280: { width: 1280, height: 800 }, 1440: { width: 1440, height: 900 } } as const;
export const START = new Date('2026-11-29T01:00:00.000Z');

export async function signIn(page: Page, identity: string, progress: 'fixture' | 'none' = 'fixture') {
  await page.request.post('/__mock/reset', { data: { progress } });
  const response = await page.request.post('/api/dev/sign-in', { data: { identity } });
  expect(response.status()).toBe(200);
}

/** Opens the lesson with the fixture clock, paused at a fixed wall time. */
export async function openFakeLesson(page: Page) {
  await page.clock.install({ time: START });
  await page.goto(`${LESSON}?player=fake`);
  await expect(page.getByRole('listbox', { name: 'Transcript' })).toBeVisible();
  await page.clock.pauseAt(new Date(START.getTime() + 5_000));
}

export const player = {
  play: (page: Page) => page.evaluate(() => window.__emPlayer!.play()),
  pause: (page: Page) => page.evaluate(() => window.__emPlayer!.pause()),
  time: (page: Page) => page.evaluate(() => window.__emPlayer!.getTime()),
  state: (page: Page) => page.evaluate(() => window.__emPlayer!.getState()),
};

/** Geometry of the transcript list and its cue rows, in viewport pixels. */
export function transcriptGeometry(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector('[role="listbox"][aria-label="Transcript"]') as HTMLElement;
    const box = list.getBoundingClientRect();
    const rows = [...list.querySelectorAll('[role="option"]')].map((row) => {
      const r = row.getBoundingClientRect();
      return { id: row.id, top: r.top, bottom: r.bottom, active: row.getAttribute('aria-current') === 'true' };
    });
    const visible = rows.filter((r) => r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5);
    const active = rows.find((r) => r.active) ?? null;
    return {
      listTop: box.top, listHeight: box.height, scrollTop: list.scrollTop, visibleCount: visible.length,
      active, activeOffset: active ? active.top - box.top : null,
      activeVisible: !!active && visible.some((r) => r.id === active.id),
    };
  });
}
