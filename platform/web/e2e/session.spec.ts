import { test, expect } from '@playwright/test';
import { VIEWPORTS } from './helpers';

test('signing out ends the session and returns to the fixture chooser', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await page.request.post('/__mock/reset', { data: {} });
  await page.goto('/a/north');
  await expect(page).toHaveURL(/\/dev\/sign-in$/);
  await page.getByRole('button', { name: 'Sign in as sam' }).click();
  await expect(page.getByRole('heading', { name: 'Your lessons' })).toBeVisible();

  await page.getByRole('button', { name: 'Account' }).click();
  const signedOut = page.waitForResponse((r) => r.url().endsWith('/api/auth/sign-out'));
  await page.getByRole('list', { name: 'Account' }).getByRole('button', { name: 'Sign out' }).click();
  expect((await signedOut).status()).toBe(204);
  await expect(page.getByRole('heading', { name: 'Fixture sign-in' })).toBeVisible();
  expect((await page.request.get('/api/academies')).status()).toBe(404);

  // Back navigation doesn't bring the last person's page back from a cache.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Your lessons' })).toHaveCount(0);
});
