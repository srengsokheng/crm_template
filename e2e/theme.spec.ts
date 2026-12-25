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

test('in dark mode a page is dark from its first frame', async ({ page }) => {
  await signUp(page);
  await page.evaluate(() => localStorage.setItem('crm-theme', 'dark'));
  await page.addInitScript(() => {
    const colours: string[] = [];
    Object.assign(window, { colours });
    const look = () => { if (document.body) colours.push(getComputedStyle(document.body).backgroundColor); requestAnimationFrame(look); };
    requestAnimationFrame(look);
  });
  await page.reload();
  await expect(page.getByText('Open pipeline')).toBeVisible();
  const colours = await page.evaluate(() => (window as unknown as { colours: string[] }).colours);
  expect(colours.length).toBeGreaterThan(1);
  expect([...new Set(colours)]).toEqual(['rgb(11, 15, 23)']);
});

test('with less motion a new theme is there at once, also deep in the page', async ({ page }) => {
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.getByText('Open pipeline')).toBeVisible();
  // A transition on every element would hand an inherited colour down one level per frame.
  expect(await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    let deepest: Element = document.body, most = 0;
    for (const e of document.querySelectorAll('main *')) {
      let depth = 0; for (let p: Element | null = e; p; p = p.parentElement) depth++;
      if (depth > most && getComputedStyle(e).color === getComputedStyle(document.body).color) { deepest = e; most = depth; }
    }
    document.documentElement.dataset.theme = 'light'; for (let i = 0; i < 60; i++) await frame();
    document.documentElement.dataset.theme = 'dark'; await frame();
    return getComputedStyle(deepest).color;
  })).toBe('rgb(229, 231, 235)');
});
