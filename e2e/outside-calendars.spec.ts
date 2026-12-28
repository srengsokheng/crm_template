import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

/** A fake calendar website; `answer` is the file it gives, or null when the calendar is gone. */
let site: Server, answer: string | null = null;
test.beforeAll(async () => {
  site = createServer((_req, res) => { res.writeHead(answer === null ? 404 : 200, { 'content-type': 'text/calendar' }).end(answer ?? ''); });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
});
test.afterAll(() => { site.close(); });

const ics = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
const file = (d: Date, more = '') => `BEGIN:VCALENDAR\r\nX-WR-CALNAME:Sokha at the workshop\r\nBEGIN:VEVENT\r\nUID:1\r\nSUMMARY:Dentist\r\nDTSTART:${ics(d)}\r\nDURATION:PT1H\r\n${more}END:VEVENT\r\nEND:VCALENDAR\r\n`;

test('a calendar kept elsewhere blocks booking times: add it, see it work, see why it fails, remove it', async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const me = await api(page, 'GET', '/auth/me');
  const slug = `oc-${Date.now().toString(36)}`;
  await api(page, 'POST', '/booking-pages', { title: 'Visit', slug, hostIds: [me.user.id], hostId: me.user.id, durationMinutes: 60, days: [1, 2, 3, 4, 5, 6, 7], start: '08:00', end: '18:00', minNoticeHours: 1, daysAhead: 3 });
  const days = async () => (await api(page, 'GET', `/public/book/${slug}`)).days as { date: string; slots: string[] }[];
  const day = (await days()).at(-1)!.date; // not today: the first free time may pass while the test runs
  const slots = async () => (await days()).find((d) => d.date === day)!.slots;
  const free = await slots(), taken = free[free.length - 2];

  await page.goto('/settings/account');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Calendars that block bookings' }) });
  const address = card.getByLabel('Secret address of your calendar'), url = `http://localhost:${(site.address() as AddressInfo).port}/private/basic.ics`;
  await address.fill('my calendar');
  await card.getByRole('button', { name: 'Add calendar' }).click();
  await expect(card.getByText('Paste the whole address, starting with https:// or webcal://')).toBeVisible();
  await expect(address).toHaveAttribute('aria-invalid', 'true');
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/oc-wrong.png` });

  answer = file(new Date(taken));
  await address.fill(url);
  await address.press('Enter');
  await expect(card.getByText('Sokha at the workshop')).toBeVisible();
  await expect(card.getByText(/busy 1 time in the next 7 days · read/)).toBeVisible();
  await expect(address).toBeHidden();
  expect(await slots()).toEqual(free.filter((s) => Math.abs(Date.parse(s) - Date.parse(taken)) >= 36e5));

  answer = null;
  await card.getByRole('button', { name: 'Check now' }).click();
  await expect(card.getByText(/Until this works again, new appointments there don’t block booking times/)).toBeVisible();
  expect(await slots()).not.toContain(taken); // what it knew still counts
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 });
  await card.getByRole('button', { name: 'Add another calendar' }).click();
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    await card.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `at ${width}px`).toBe(true);
    if (process.env.SHOTS) { await page.waitForTimeout(300); await card.screenshot({ path: `${process.env.SHOTS}/oc-${scheme}-${width}.png` }); }
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${scheme} ${width}`).toEqual([]);
  }
  await card.getByRole('button', { name: 'Cancel' }).click();

  answer = file(new Date(taken), 'RRULE:FREQ=HOURLY\r\n');
  await card.getByRole('button', { name: 'Check now' }).click();
  await expect(card.getByText('One event repeats in a way we can’t read: only its first date blocks bookings.')).toBeVisible();
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/oc-skipped.png` });
  await card.getByRole('button', { name: 'Remove Sokha at the workshop' }).click();
  await page.getByRole('dialog', { name: 'Remove “Sokha at the workshop”?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(address).toBeVisible();
  expect(await slots()).toEqual(free);
});
