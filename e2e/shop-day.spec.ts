import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test.use({ timezoneId: 'Asia/Phnom_Penh' });

test('a new workspace starts in the time zone of the computer; one still on UTC gets asked on Home', async ({ page }) => {
  await signUp(page);
  await expect(page.getByRole('region', { name: 'Time zone' })).toHaveCount(0);
  expect((await api(page, 'GET', '/auth/me')).workspace.timezone).toBe('Asia/Phnom_Penh');

  // A workspace from before: made in UTC without anybody having chosen it.
  await api(page, 'PATCH', '/workspace', { timezone: 'UTC' });
  await page.reload();
  const hint = page.getByRole('region', { name: 'Time zone' });
  await expect(hint).toContainText('Your workspace is on UTC time, this device on Asia/Phnom Penh.');
  await hint.getByRole('button', { name: 'Use Asia/Phnom Penh' }).click();
  await expect(page.getByText('Time zone saved')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.goto('/settings/workspace');
  await expect(page.getByLabel('Time zone')).toHaveValue('Asia/Phnom_Penh');

  // Whoever wants UTC says so once.
  await api(page, 'PATCH', '/workspace', { timezone: 'UTC' });
  await page.goto('/');
  await hint.getByRole('button', { name: 'Keep UTC' }).click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: /, Ada/ })).toBeVisible();
  await expect(hint).toHaveCount(0);
});
