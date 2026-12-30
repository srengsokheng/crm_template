import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

// Whoever holds an invitation link must not get into an account that already exists without its password.
test('someone who has an account joins another workspace with their own password', async ({ browser, page }) => {
  const other = await (await browser.newContext()).newPage();
  const email = await signUp(other, 'Nita Existing');
  await signUp(page);
  const roles = await api(page, 'GET', '/roles');
  const role = roles.data.find((r: { name: string }) => r.name === 'Viewer');
  const { inviteUrl } = await api(page, 'POST', '/users/invite', { email, name: 'Somebody Else', roleId: role.id });

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(new URL(inviteUrl).pathname);
  await expect(guest.getByRole('heading', { name: 'Join E2E Robotics' })).toBeVisible();
  await expect(guest.getByText('You already have an account: enter its password to join.')).toBeVisible();
  await expect(guest.getByLabel('Your name')).toHaveCount(0);
  await expect(guest.getByRole('link', { name: 'Forgot your password?' })).toBeVisible();
  for (const [scheme, width] of [['light', 1440], ['light', 834], ['light', 390], ['dark', 390]] as const) {
    await guest.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await guest.setViewportSize({ width, height: 800 });
    await guest.reload(); // the page chooses its theme when it opens
    await expect(guest.locator('html')).toHaveAttribute('data-theme', scheme);
    await expect(guest.getByLabel('Password')).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px`).toBe(true);
    if (process.env.SHOTS) await guest.screenshot({ path: `${process.env.SHOTS}/invite-${scheme}-${width}.png` });
    expect((await new AxeBuilder({ page: guest }).analyze()).violations.map((v) => v.id), `${scheme} ${width}`).toEqual([]);
  }

  await guest.getByLabel('Password').fill('not-the-password');
  await guest.getByRole('button', { name: 'Join workspace' }).click();
  await expect(guest.getByText('This is not the password of your account')).toBeVisible();
  await guest.getByLabel('Password').fill('password123');
  await guest.getByRole('button', { name: 'Join workspace' }).click();
  await expect(guest.getByRole('heading', { name: /, Nita/ })).toBeVisible(); // the name stays theirs
  await guest.goto(new URL(inviteUrl).pathname);
  await expect(guest.getByRole('heading', { name: 'Invitation not valid' })).toBeVisible();
});
