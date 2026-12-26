import { createServer, type Server } from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

/** A fake Meta Graph API on the port the e2e server uses (META_GRAPH_URL in playwright.config.ts). */
const WA = '3333333';
const SECRET = '0123456789abcdef0123456789abcdef';
const sent: any[] = [];
let server: Server;
test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const reply = (s: number, b: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (!String(req.headers.authorization).startsWith('Bearer GOOD')) return reply(400, { error: { code: 190, message: 'Invalid token' } });
      if (req.method === 'GET' && req.url?.startsWith(`/${WA}?`)) return reply(200, { verified_name: 'E2E Robotics', display_phone_number: '+855 23 999 000' });
      if (req.method === 'GET' && req.url?.startsWith('/4444444?')) return reply(200, { id: '4444444' });
      if (req.method === 'GET' && req.url?.startsWith('/4444444/message_templates?')) {
        return reply(200, { data: [{ name: 'payment_due', language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, {{2}} is due. Pay here: {{3}}' }] },
          { name: 'booking_confirmed', language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, {{2}} is booked for {{3}}.' }] },
          { name: 'booking_canceled', language: 'en_US', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, we had to cancel {{2}} on {{3}}. Pick a new time: {{4}}' }] }] });
      }
      if (req.method === 'POST' && req.url === `/${WA}/messages`) { sent.push(JSON.parse(raw)); return reply(200, { messages: [{ id: `wamid.n.${sent.length}` }] }); }
      reply(404, { error: { code: 803, message: 'Unknown' } });
    });
  });
  await new Promise<void>((r) => server.listen(47123, '127.0.0.1', r));
});
test.afterAll(() => { server.close(); });

test('WhatsApp payment reminders: pick the template and blanks in settings, send one, the customer gets it', async ({ page }) => {
  await signUp(page);
  const ch = await api(page, 'POST', '/channels', { kind: 'whatsapp', accountId: WA, accessToken: 'GOOD_e2e_token_abcdefghijklmnopqrstu', appSecret: SECRET });
  await api(page, 'PATCH', `/channels/${ch.id}`, { businessAccountId: '4444444' });

  await page.goto('/settings/documents');
  await page.getByLabel('Remind customers automatically about sent invoices that aren’t paid yet').check();
  await page.getByLabel('Also on WhatsApp').selectOption(String(ch.id));
  await page.getByLabel('Approved template').selectOption('payment_due|en_US');
  await expect(page.getByLabel('Blank {{1}}')).toHaveValue('name');
  await page.getByLabel('Blank {{2}}').selectOption('amount');
  await page.getByLabel('Blank {{3}}').selectOption('link');
  await expect(page.getByLabel('WhatsApp preview')).toHaveText('Hi Umbrella Foods, $1,250.00 is due. Pay here: https://…/d/…');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Blank {{2}}')).toHaveValue('amount');

  // An invoice for a contact with only a phone number.
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Dara', lastName: 'Sok', methods: [{ kind: 'phone', value: '+855 12 345 678' }] });
  const deal = await api(page, 'POST', '/deals', { title: 'Robot arms', contactIds: [contact.id] });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Robot arm', unitPrice: '500', quantity: 1, unit: 'pcs' }] });
  const inv = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  await api(page, 'PATCH', `/documents/${inv.id}`, { billToName: 'Dara Sok' });
  await api(page, 'POST', `/documents/${inv.id}/status`, { status: 'sent' });

  await page.goto(`/documents/${inv.id}`);
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Payment reminders' }) });
  await expect(card).toContainText('To 1 WhatsApp chat');
  await card.getByRole('button', { name: 'Send reminder now' }).click();
  await expect(page.getByText('Reminder sent')).toBeVisible();
  await expect(card.getByRole('list', { name: 'Reminders sent' })).toContainText('1 WhatsApp chat');
  // The worker delivers it to WhatsApp.
  await expect.poll(() => sent.find((m) => m.to === '85512345678')?.template?.name, { timeout: 15_000 }).toBe('payment_due');
  const values = sent.find((m) => m.to === '85512345678').template.components[0].parameters.map((p: any) => p.text);
  expect(values[0]).toBe('Dara Sok');
  expect(values[1]).toBe('$500.00');
  expect(values[2]).toMatch(/\/d\/[\w-]+$/);
  // It's in the Inbox, in a chat started with Dara.
  await page.goto('/inbox');
  await expect(page.getByText('Dara Sok').first()).toBeVisible();
});

test('booking page: a template for bookings your team cancels, and the customer hears it on WhatsApp', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const ch = await api(page, 'POST', '/channels', { kind: 'whatsapp', accountId: WA, accessToken: 'GOOD_e2e_token_abcdefghijklmnopqrstu', appSecret: SECRET });
  await api(page, 'PATCH', `/channels/${ch.id}`, { businessAccountId: '4444444' });
  const slug = `wa-${Date.now().toString(36)}`;

  await page.goto('/settings/booking');
  await page.getByRole('button', { name: 'New booking page' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New booking page' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Showroom visit');
  await dialog.getByRole('textbox', { name: 'Link' }).fill(slug);
  for (const d of ['Sat', 'Sun']) await dialog.getByLabel(d, { exact: true }).check();
  await dialog.getByLabel('Notice (hours)').fill('1');
  const cancel = dialog.getByRole('group', { name: 'WhatsApp when your team cancels' });
  await expect(cancel).toHaveCount(0); // only once WhatsApp is on for the page
  await dialog.getByLabel('Also on WhatsApp').selectOption(String(ch.id));
  await dialog.getByLabel('Approved template').selectOption('booking_confirmed|en_US');
  await cancel.getByLabel('WhatsApp when your team cancels').selectOption(String(ch.id));
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(cancel.getByText('Pick an approved template')).toBeVisible();
  await cancel.getByLabel('Approved template').selectOption('booking_canceled|en_US');
  await expect(cancel.getByText('Pick an approved template')).toHaveCount(0);
  await expect(cancel.getByLabel('WhatsApp preview')).toHaveText(new RegExp(`^Hi Dara Sok, we had to cancel Showroom visit on Fri 20 Nov 2026, 10:30. Pick a new time: http.*/book/${slug}$`));
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 }); // a fading message has little contrast
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 1000 });
    await cancel.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `at ${width}px`).toBe(true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/wac-${scheme}-${width}.png` });
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${scheme} ${width}`).toEqual([]);
  }
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toHaveCount(0);

  const pub = await (await page.request.get(`/api/v1/public/book/${slug}`)).json();
  const res = await page.request.post(`/api/v1/public/book/${slug}`, { data: { start: pub.days.flatMap((d: any) => d.slots)[0], name: 'Vanna Chea', email: 'vanna@example.com', phone: '+855 98 222 333' } });
  expect(res.status()).toBe(201);
  const to = () => sent.filter((m) => m.to === '85598222333').map((m) => m.template.name);
  await expect.poll(to, { timeout: 15_000 }).toEqual(['booking_confirmed']);
  const { data } = await api(page, 'GET', '/booking-pages');
  const [booking] = (await api(page, 'GET', `/booking-pages/${data.find((p: any) => p.slug === slug).id}/bookings`)).data;
  await api(page, 'POST', `/bookings/${booking.id}/cancel`, { reason: '' });
  await expect.poll(to, { timeout: 15_000 }).toEqual(['booking_confirmed', 'booking_canceled']);
});
