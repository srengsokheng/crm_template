import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('calendar link: make it, read it as a calendar app does, renew it, turn it off', async ({ page, playwright, baseURL }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const me = await api(page, 'GET', '/auth/me');
  await api(page, 'POST', '/activities', { kind: 'meeting', subject: 'Factory visit', dueAt: new Date(Date.now() + 864e5).toISOString(), assigneeId: me.user.id });
  await api(page, 'POST', '/activities', { kind: 'task', subject: 'Send the offer', dueAt: new Date(Date.now() + 864e5).toISOString(), assigneeId: me.user.id });
  const app = await playwright.request.newContext({ baseURL }); // no session
  const read = async (url: string) => { const r = await app.get(new URL(url).pathname); return r.ok() ? r.text() : r.status(); };

  await page.goto('/settings/account');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Calendar link' }) });
  await card.getByRole('button', { name: 'Make a link' }).click();
  const url = await card.getByLabel('Your calendar link').inputValue();
  expect(await read(url)).toContain('SUMMARY:Factory visit');
  expect(await read(url)).not.toContain('Send the offer');
  await expect(card.getByRole('link', { name: 'open it in Apple Calendar' })).toHaveAttribute('href', url.replace(/^https?:/, 'webcal:'));
  await card.getByLabel(/Also show tasks/).click();
  await expect(card.getByLabel(/Also show tasks/)).toBeChecked();
  await expect(page.getByText('Tasks are included')).toBeVisible();
  expect(await read(url)).toContain('Send the offer');

  await page.reload();
  await expect(card.getByText(/A calendar app last read it/)).toBeVisible();
  await expect(card.getByLabel(/Also show tasks/)).toBeChecked();
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    await card.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `at ${width}px`).toBe(true);
    if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/cal-${scheme}-${width}.png` });
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${scheme} ${width}`).toEqual([]);
  }

  await card.getByRole('button', { name: 'New link' }).click();
  await page.getByRole('dialog', { name: 'Make a new link?' }).getByRole('button', { name: 'Make new link' }).click();
  await expect(card.getByLabel('Your calendar link')).not.toHaveValue(url);
  expect(await read(url)).toBe(404);
  const renewed = await card.getByLabel('Your calendar link').inputValue();
  expect(await read(renewed)).toContain('SUMMARY:Factory visit');
  await card.getByRole('button', { name: 'Turn off' }).click();
  await expect(card.getByRole('button', { name: 'Make a link' })).toBeVisible();
  expect(await read(renewed)).toBe(404);
});
