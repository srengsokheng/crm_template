import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { api, signUp, uniq } from './helpers.ts';

async function mailsTo(to: string): Promise<{ subject: string; text: string }[]> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgres://crm:crm@127.0.0.1:5432/crm_e2e' });
  await c.connect();
  try {
    return (await c.query(`SELECT payload->>'subject' AS subject, payload->>'text' AS text FROM jobs WHERE type = 'email.send' AND payload->>'to' = $1 ORDER BY id`, [to])).rows;
  } finally { await c.end(); }
}

test('the team moves and cancels a booking from Settings → Booking pages; the customer is emailed each time', async ({ page }) => {
  await signUp(page);
  const me = await api(page, 'GET', '/auth/me');
  const slug = uniq('demo');
  const bp = await api(page, 'POST', '/booking-pages', { title: 'Product demo', slug, hostId: me.user.id, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 5, video: false, location: 'Office' });
  const info = await (await page.request.get(`/api/v1/public/book/${slug}`)).json();
  const email = `${uniq('dara')}@example-customer.test`;
  const r = await page.request.post(`/api/v1/public/book/${slug}`, { data: { start: info.days[0].slots[0], name: 'Dara Sok', email } });
  expect(r.status()).toBe(201);

  await page.goto('/settings/booking');
  await page.getByRole('button', { name: '1 upcoming' }).click();
  await page.getByRole('button', { name: 'Move Dara Sok’s booking' }).click();
  const d = new Date(Date.now() + 2 * 86_400_000);
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T10:15`;
  await page.getByLabel('New date and time').fill(local);
  await page.getByRole('button', { name: 'Move and email' }).click();
  await expect(page.getByText('Moved — Dara Sok was emailed the new time')).toBeVisible();
  const moved = (await mailsTo(email)).at(-1)!;
  expect(moved.subject).toMatch(/^Moved: Product demo to /);
  expect(moved.text).toContain(`${me.user.name} moved your booking.`);

  await page.getByRole('button', { name: 'Cancel Dara Sok’s booking' }).click();
  await page.getByLabel('Message to the customer (optional)').fill('Sorry, the office is closed that day. Please pick another time.');
  await page.getByRole('button', { name: 'Cancel and email' }).click();
  await expect(page.getByText('Canceled — Dara Sok was emailed')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Bookings' }).getByText('Canceled', { exact: true })).toBeVisible();
  const canceled = (await mailsTo(email)).at(-1)!;
  expect(canceled.subject).toMatch(/^Canceled: Product demo on /);
  expect(canceled.text).toContain('Sorry, the office is closed that day.');
  expect(bp.id).toBeTruthy();
});

test('a booked meeting edited in Activities, dragged in the calendar and deleted: it says so first, and the customer is emailed', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const me = await api(page, 'GET', '/auth/me');
  const slug = uniq('demo');
  await api(page, 'POST', '/booking-pages', { title: 'Product demo', slug, hostId: me.user.id, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 7, video: false, location: 'Showroom' });
  const info = await (await page.request.get(`/api/v1/public/book/${slug}`)).json();
  const email = `${uniq('dara')}@example-customer.test`;
  const subjects = async () => (await mailsTo(email)).map((m) => m.subject.split(':')[0]);
  expect((await page.request.post(`/api/v1/public/book/${slug}`, { data: { start: info.days[1].slots[20], name: 'Dara Sok', email } })).status()).toBe(201);
  const local = (d: Date, time: string) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}${time}`;
  const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
  const looksRight = async (name: string) => {
    for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['dark', 1440], ['light', 1440]] as const) {
      await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/booked-${name}-${scheme}-${width}.png` });
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${name}, ${scheme} ${width}`).toEqual([]);
    }
  };

  // Changing something of ours says nothing to the customer.
  await page.goto('/activities?bucket=upcoming');
  await expect(page.getByText('Booked online', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit activity' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByText('Dara Sok booked this online.')).toBeVisible();
  await form.getByLabel('Priority').selectOption('high');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Activity updated')).toBeVisible();
  // A new time does, and the button says so.
  await page.getByRole('button', { name: 'Edit activity' }).click();
  await form.getByLabel('Due').fill('');
  await form.getByRole('button', { name: 'Save and email' }).click();
  await expect(form.getByText('Pick a time', { exact: true })).toBeVisible();
  await expect(page.getByText('A booked meeting needs a time. To call it off, delete it.')).toBeVisible();
  await form.getByLabel('Due').fill(local(day(1), 'T10:15'));
  await looksRight('form');
  await form.getByRole('button', { name: 'Save and email' }).click();
  await expect(page.getByText('Saved — Dara Sok gets an email')).toBeVisible();
  expect(await subjects()).toEqual(['Booked', 'Moved']);

  // The calendar asks before it moves it.
  await page.goto('/calendar');
  const chip = page.locator('[data-item]').filter({ hasText: 'Product demo — Dara Sok' });
  const drag = async (to: string) => {
    const a = (await chip.boundingBox())!, b = (await page.locator(`[data-day="${to}"]`).boundingBox())!;
    await page.mouse.move(a.x + 10, a.y + a.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + 10 + (b.x + 20 - a.x - 10) * (i / 10), a.y + a.height / 2 + (b.y + 40 - a.y - a.height / 2) * (i / 10));
    await page.mouse.up();
  };
  const ask = page.getByRole('dialog', { name: 'Move Dara Sok’s booking?' });
  await drag(local(day(2), ''));
  await expect(ask).toBeVisible();
  await looksRight('calendar');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator(`[data-day="${local(day(1), '')}"]`).getByText('Product demo — Dara Sok')).toBeVisible();
  expect(await subjects()).toHaveLength(2);
  await drag(local(day(2), ''));
  await ask.getByRole('button', { name: 'Move and email' }).click();
  await expect(page.getByText('Moved — Dara Sok gets an email with the new time')).toBeVisible();
  await expect(page.locator(`[data-day="${local(day(2), '')}"]`).getByText('Product demo — Dara Sok')).toBeVisible();
  expect(await subjects()).toEqual(['Booked', 'Moved', 'Moved']);

  await page.goto('/activities?bucket=upcoming');
  await page.getByRole('button', { name: 'Delete activity' }).click();
  await looksRight('delete');
  await page.getByRole('dialog', { name: 'Delete this booked meeting?' }).getByRole('button', { name: 'Delete and email' }).click();
  await expect(page.getByText('Canceled — Dara Sok gets an email')).toBeVisible();
  expect(await subjects()).toEqual(['Booked', 'Moved', 'Moved', 'Canceled']);
});
