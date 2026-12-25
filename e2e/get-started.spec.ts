import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('get started: a new workspace’s first steps, ticked off as they are done, and hidden for good', async ({ page }) => {
  await signUp(page);
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: /^Get started/ }) });
  await expect(card.getByText('0 of 5 done')).toBeVisible();
  for (const [link, heading] of [['Bring in your customers', /import/i], ['Fill in your company details', 'Settings'], ['Invite your team', 'Settings'], ['Connect your chats', 'Settings']] as const) {
    await card.getByRole('link', { name: link }).click();
    await expect(page).not.toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
    await page.goBack();
  }
  await card.getByRole('button', { name: 'Add your first deal' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Deal name').fill('Coffee beans for Umbrella');
  await form.getByRole('button', { name: /^Create/ }).first().click();
  await expect(form).toBeHidden();
  await page.goto('/');
  await expect(card.getByText('1 of 5 done')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Add your first deal' })).toHaveCount(0);
  await api(page, 'POST', '/companies', { name: 'Umbrella' });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 834], ['light', 390], ['dark', 390]] as const) {
    await page.evaluate((t) => localStorage.setItem('crm-theme', t), theme);
    await page.setViewportSize({ width, height: 844 });
    await page.reload();
    await expect(card.getByText('2 of 5 done')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px`).toBe(true);
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id} ${v.nodes[0].html} ${v.nodes[0].failureSummary}`), `${theme} ${width}`).toEqual([]);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/start-${theme}-${width}.png` });
  }

  await card.getByRole('button', { name: 'Hide' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Open pipeline')).toBeVisible();
  await expect(card).toHaveCount(0);
});
