import { expect, test } from '@playwright/test';
import { signUp } from './helpers.ts';

test('too many wrong passwords: the page says how long to wait; a browser used before still gets in', async ({ page, browser, baseURL }) => {
  const email = await signUp(page);
  const stranger = await (await browser.newContext({ baseURL })).newPage();
  for (let i = 0; i < 9; i++) await stranger.request.post('/api/v1/auth/login', { data: { email, password: `guess-${i}` }, headers: { 'x-requested-with': 'crm' } });
  await stranger.goto('/login');
  await stranger.getByLabel('Email').fill(email);
  await stranger.getByLabel('Password').fill('guess-10');
  await stranger.getByRole('button', { name: 'Sign in' }).click();
  await expect(stranger.getByRole('alert')).toContainText('incorrect');
  await stranger.getByLabel('Password').fill('password123');
  await stranger.getByRole('button', { name: 'Sign in' }).click();
  await expect(stranger.getByRole('alert')).toHaveText('Too many wrong passwords. Try again in 15 minutes, or reset your password.');
  await stranger.emulateMedia({ reducedMotion: 'reduce' });
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await stranger.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await stranger.setViewportSize({ width, height: 800 });
    expect(await stranger.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px`).toBe(true);
    if (process.env.SHOTS) await stranger.screenshot({ path: `${process.env.SHOTS}/limit-${scheme}-${width}.png` });
  }

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Ada/ })).toBeVisible();
});
