import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signUp } from './helpers.ts';

test('the theme follows the device while the app is open, messages too; less motion is respected', async ({ page }) => {
  await signUp(page);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto('/settings/account');
  await page.getByLabel('Name', { exact: false }).first().fill('Ada Lovelace');
  await page.getByRole('button', { name: 'Save name' }).click();
  const message = page.locator('[data-sonner-toaster]');
  await expect(message.getByText('Name saved')).toBeVisible();
  await expect(message).toHaveAttribute('data-sonner-theme', 'dark');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/toast-dark.png` });
  expect((await new AxeBuilder({ page }).include('[data-sonner-toaster]').withTags(['wcag2aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  // Nothing is caught between two colours.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(message).toHaveAttribute('data-sonner-theme', 'light');
  expect(await page.getByRole('button', { name: 'Save name' }).evaluate((b) => parseFloat(getComputedStyle(b).transitionDuration))).toBeLessThan(0.001);

  // A theme the person chose stays.
  await page.evaluate(() => localStorage.setItem('crm-theme', 'light'));
  await page.reload();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByRole('button', { name: 'Save name' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
