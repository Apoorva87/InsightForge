import { test, expect } from '@playwright/test';
import { signIn, VIEWPORTS } from './helpers';

// M3 slice 2 against the mock (work order walkthrough steps 6 and 8): the admin's landing with Upload lesson, the
// academy and role in the navigation, the Members page, and a person with different roles in two academies.
const shot = (name: string) => `screenshots/${name}.png`;

for (const size of [1280, 1440] as const) {
  test(`an admin lands on Upload lesson and manages members at ${size}`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[size]);
    await signIn(page, 'owner');
    await page.goto('/a/north');
    const band = page.getByRole('region', { name: 'Publish a lesson' });
    await expect(band.getByRole('link', { name: 'Upload lesson' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'North Academy, Admin, publisher. Switch academy' })).toBeVisible();
    await page.screenshot({ path: shot(`admin-landing-${size}`) });

    // The first prominent action is the upload: one Tab past the navigation reaches it.
    await band.getByRole('link', { name: 'Upload lesson' }).click();
    await expect(page).toHaveURL(/\/a\/north\/manage\/packages\/new$/);

    await page.getByRole('navigation', { name: 'Academy' }).getByRole('link', { name: 'Members' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
    await page.getByLabel('Email address').fill('priya@edumentor.test');
    await page.getByLabel('Role', { exact: true }).selectOption('educator');
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByRole('status')).toHaveText(/Invitation sent to priya@edumentor\.test as educator\./);
    const pending = page.getByRole('table', { name: 'Pending invitations' });
    await expect(pending).toContainText('priya@edumentor.testEducatorin 7 days');

    const members = page.getByRole('table', { name: 'Members' });
    await members.getByRole('button', { name: 'Change roles for Sam' }).click();
    const dialog = page.getByRole('dialog', { name: 'Roles for Sam' });
    await dialog.getByRole('checkbox', { name: /^Educator/ }).check();
    if (size === 1280) await page.screenshot({ path: shot('members-roles-1280') });
    await dialog.getByRole('button', { name: 'Save roles' }).click();
    await expect(page.getByRole('status')).toHaveText('Sam is now educator, learner in North Academy.');

    // The last admin can't lose the role: the box is locked, and the row says why.
    await expect(members.getByRole('row', { name: /Owner/ })).toContainText('Last admin, can’t be removed');
    await members.getByRole('button', { name: 'Change roles for Owner' }).click();
    await expect(page.getByRole('dialog', { name: 'Roles for Owner' }).getByRole('checkbox', { name: /^Admin/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.screenshot({ path: shot(`members-${size}`), fullPage: true });

    await pending.getByRole('button', { name: 'Revoke the invitation for priya@edumentor.test' }).click();
    await expect(page.getByText('No invitations are waiting.')).toBeVisible();
  });
}

test('a person with different roles in two academies is offered only what each role allows', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await signIn(page, 'dana'); // an educator in North, a learner in West
  await page.goto('/a/north');
  const nav = page.getByRole('navigation', { name: 'Academy' });
  await expect(nav.getByRole('link')).toHaveText(['Learn', 'Playlists', 'Lessons', 'Progress']);
  await expect(page.getByRole('region', { name: 'Build courses and playlists' })).toBeVisible();
  await page.getByRole('button', { name: 'North Academy, Educator. Switch academy' }).click();
  await expect(page.getByRole('list', { name: 'Your academies' }).getByRole('button', { name: 'West Academy, Learner' })).toBeVisible();
  await page.screenshot({ path: shot('academy-switcher-1280') });
  await page.getByRole('list', { name: 'Your academies' }).getByRole('button', { name: /West Academy/ }).click();
  await expect(page.getByRole('button', { name: 'West Academy, Learner. Switch academy' })).toBeVisible();
  await expect(nav.getByRole('link')).toHaveText(['Learn', 'Playlists']);
  await expect(page.getByRole('region', { name: /Build courses|Publish a lesson/ })).toHaveCount(0);
  // Typing a staff address in West gets the same page as anything else she can't open.
  await page.goto('/a/west/members');
  await expect(page.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
  await page.goto('/a/west/reports');
  await expect(page.getByRole('heading', { name: "This page isn't available." })).toBeVisible();
});

test('the admin landing and Members page in the dark appearance', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS[1280]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, 'owner');
  await page.goto('/a/north');
  await expect(page.getByRole('region', { name: 'Publish a lesson' })).toBeVisible();
  await page.screenshot({ path: shot('admin-landing-dark-1280') });
  await page.goto('/a/north/members');
  await expect(page.getByRole('table', { name: 'Members' })).toBeVisible();
  await page.screenshot({ path: shot('members-dark-1280'), fullPage: true });
});
