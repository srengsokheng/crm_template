/**
 * Opens every page of the app in a brand-new workspace and in one with difficult data (long Khmer names, words without
 * a place to break, very large amounts), on a small phone and a tablet. No page may scroll sideways, show an error, call
 * the API in vain, or miss its main heading. Add new pages to PAGES.
 */
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { api, apiIdle, signUp, uniq } from './helpers.ts';

const SETTINGS = ['account', 'workspace', 'pipelines', 'fields', 'lists', 'users', 'roles', 'automation', 'audit-log', 'currencies', 'documents', 'targets', 'booking', 'feedback', 'channels', 'recycle-bin'];
const PAGES = ['/', '/inbox', '/leads', '/leads?view=list', '/deals', '/deals?view=list', '/contacts', '/companies', '/products', '/documents', '/activities', '/calendar', '/reports', '/broadcasts', '/broadcasts/new',
  ...SETTINGS.map((s) => `/settings/${s}`), ...['contact', 'company', 'deal', 'lead', 'product'].map((e) => `/import/${e}`), '/duplicates/contact', '/duplicates/company', '/no-such-page'];

const LONG = 'ការផ្គត់ផ្គង់គ្រឿងម៉ាស៊ីនកសិកម្មធុនធ្ងន់សម្រាប់ខេត្តបាត់ដំបង and Donaudampfschifffahrtsgesellschaftskapitän replacement parts';
const EMAIL = 'averylongmailboxnamewithoutbreaks.accounting@averylongdomainname.example.com';

async function difficultData(page: Page): Promise<string[]> {
  const company = await api(page, 'POST', '/companies', { name: LONG.slice(0, 150), methods: [{ kind: 'website', value: 'https://a-very-long-domain-name-without-any-place-to-break.example.com/path' }, { kind: 'email', value: EMAIL }] });
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Wolfeschlegelsteinhausenbergerdorff', lastName: 'វណ្ណារ៉ាសុខសោភ័ណ្ឌបញ្ញារិទ្ធ', companyIds: [company.id], primaryCompanyId: company.id, methods: [{ kind: 'email', value: EMAIL }] });
  const deal = await api(page, 'POST', '/deals', { title: LONG, companyId: company.id, contactIds: [contact.id] });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: LONG, unitPrice: '99999999.99', quantity: 12345, unit: 'pc' }] });
  await api(page, 'POST', '/activities', { kind: 'call', subject: LONG, dueAt: new Date(Date.now() - 3 * 86400e3).toISOString(), links: [{ entityType: 'deal', entityId: deal.id }] });
  const lead = await api(page, 'POST', '/leads', { title: LONG, firstName: 'Wolfeschlegelsteinhausenbergerdorff', companyName: LONG.slice(0, 120), amount: '999999999999.99' });
  await api(page, 'POST', '/products', { name: LONG, unitPrice: '99999999.99', sku: 'SKU-'.repeat(12) });
  const invoice = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  const chat = await api(page, 'POST', '/channels', { kind: 'webchat', name: LONG.slice(0, 80) });
  await page.request.post(`/api/v1/public/webchat/${chat.publicKey}/messages`, { data: { body: `https://example.com/${'averylongpath'.repeat(20)} ${LONG}`, name: 'Wolfeschlegelsteinhausenbergerdorff' }, headers: { 'x-requested-with': 'crm' } });
  const conversation = (await api(page, 'GET', '/inbox/conversations')).data[0];
  return [`/companies/${company.id}`, `/contacts/${contact.id}`, `/deals/${deal.id}`, `/leads/${lead.id}`, `/documents/${invoice.id}`, `/inbox/${conversation.id}`];
}

const SIZES = [['small phone', 360, 740], ['tablet', 834, 1112]] as const;

async function check(page: Page, paths: string[], refusals = false) {
  const problems: string[] = [];
  let here = '';
  page.on('pageerror', (e) => problems.push(`${here}: ${e.message}`));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= (refusals ? 500 : 400)) problems.push(`${here}: ${r.status()} ${new URL(r.url()).pathname}`); });
  for (const path of paths) {
    here = path;
    await page.goto(path);
    await page.locator('h1').first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => undefined); // reported below
    await apiIdle(page, 100);
    for (const [size, width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      const r = await page.evaluate(() => new Promise<{ over: number; widest?: string; headings: number }>((done) => requestAnimationFrame(() => setTimeout(() => {
        const wide = document.documentElement.clientWidth;
        const over = document.documentElement.scrollWidth - wide;
        const widest = over > 0 ? [...document.querySelectorAll('main *')].find((e) => e.getBoundingClientRect().right > wide + 1) : null;
        done({ over, widest: widest?.outerHTML.slice(0, 160), headings: document.querySelectorAll('h1').length });
      }))));
      if (r.over > 0) problems.push(`${path} on a ${size}: scrolls sideways by ${r.over}px, e.g. ${r.widest}`);
      if (r.headings < 1) problems.push(`${path} on a ${size}: no main heading`);
    }
    await page.setViewportSize({ width: SIZES[0][1], height: SIZES[0][2] });
  }
  expect(problems).toEqual([]);
}

/** The path a customer finds in the latest queued email to `to` (the test server has no mail server). */
async function linkFrom(to: string, path: RegExp): Promise<string> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgres://crm:crm@127.0.0.1:5432/crm_e2e' });
  await c.connect();
  try {
    for (let i = 0; i < 60; i++) {
      const { rows } = await c.query(`SELECT payload->>'text' AS text FROM jobs WHERE type = 'email.send' AND payload->>'to' = $1 ORDER BY id DESC LIMIT 5`, [to]);
      const m = rows.map((r) => path.exec(r.text)).find(Boolean);
      if (m) return m[0];
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error(`no email to ${to} with ${path}`);
  } finally { await c.end(); }
}

/** One of each page a customer opens from a link, with difficult data. */
async function customerPages(page: Page): Promise<string[]> {
  const email = `${uniq('averylongmailboxnamewithoutbreaks')}@averylongdomainname.example.com`;
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Wolfeschlegelsteinhausenbergerdorff', lastName: 'វណ្ណារ៉ាសុខសោភ័ណ្ឌបញ្ញារិទ្ធ', methods: [{ kind: 'email', value: email }] });
  const deal = await api(page, 'POST', '/deals', { title: LONG, contactIds: [contact.id] });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: LONG, unitPrice: '99999999.99', quantity: 12345, unit: 'pc' }] });
  const documents = [];
  for (const kind of ['quote', 'invoice']) {
    const d = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind });
    documents.push((await api(page, 'POST', `/documents/${d.id}/status`, { status: 'sent' })).customerUrl);
  }
  const call = await api(page, 'POST', '/calls', { title: LONG.slice(0, 150) });
  const slug = uniq('visit');
  await api(page, 'POST', '/booking-pages', { title: LONG.slice(0, 110), slug, description: LONG, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', location: LONG, hostId: (await api(page, 'GET', '/auth/me')).user.id });
  const { days } = await (await page.request.get(`/api/v1/public/book/${slug}`)).json();
  const booked = await page.request.post(`/api/v1/public/book/${slug}`, { data: { start: days[1].slots[0], name: LONG.slice(0, 100), email } });
  expect(booked.ok(), await booked.text()).toBe(true);
  const manage = await linkFrom(email, /\/booking\/[\w-]+/);
  await api(page, 'POST', `/deals/${deal.id}/close`, { outcome: 'won' });
  await api(page, 'POST', `/deals/${deal.id}/feedback`, {});
  const rate = await linkFrom(email, /\/r\/[\w-]+/);
  const roles = await api(page, 'GET', '/roles');
  const { inviteUrl } = await api(page, 'POST', '/users/invite', { email: `${uniq('new')}@averylongdomainname.example.com`, name: 'Sopheaktra Chan-Montgomery Wolfeschlegelsteinhausen', roleId: roles.data.find((r: { name: string }) => r.name === 'Viewer').id });
  return [...documents, call.guestUrl, `/book/${slug}`, manage, rate, inviteUrl].map((u: string) => u.replace(/^https?:\/\/[^/]+/, ''));
}

const SIGNED_OUT = ['/login', '/signup', '/forgot-password'];
const BROKEN = ['/reset-password', '/confirm-email', '/invite', '/join', '/d', '/unsubscribe', '/book', '/booking', '/r'].map((p) => `${p}/no-such-link-0000000000000000`);

test.describe('every page', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });
  test('works in a brand-new workspace', async ({ page }) => {
    test.setTimeout(90_000);
    await signUp(page);
    await check(page, PAGES);
  });
  test('copes with difficult data', async ({ page }) => {
    test.setTimeout(90_000);
    await signUp(page, 'Sopheaktra Chan-Montgomery Wolfeschlegelsteinhausen');
    const records = await difficultData(page);
    await check(page, [...PAGES, ...records]);
  });
  test('customers’ pages cope with difficult data, and a broken link is explained', async ({ page, browser, baseURL }) => {
    test.setTimeout(90_000);
    await signUp(page, 'Sopheaktra Chan-Montgomery Wolfeschlegelsteinhausen');
    const links = await customerPages(page);
    const guest = await (await browser.newContext({ baseURL, viewport: { width: 360, height: 740 }, hasTouch: true })).newPage();
    await check(guest, [...SIGNED_OUT, ...links]);
    await check(guest, BROKEN, true);
    await guest.goto(links[0]); // the quote: what a line costs is visible without scrolling the table
    const line = guest.getByRole('row').nth(1);
    await expect(line.getByText('12345 pc', { exact: false }).locator('visible=true')).toBeInViewport({ ratio: 1 });
    await expect(line.getByText('$1,234,499,999,876.55')).toBeInViewport({ ratio: 1 });
  });
});

test.describe('lists', () => {
  test('a row opens with the keyboard, and its name is a real link', async ({ page }) => {
    await signUp(page);
    const deal = await api(page, 'POST', '/deals', { title: 'Keyboard deal', amount: '1200' });
    await page.goto('/deals?view=list');
    const link = page.getByRole('table').getByRole('link', { name: 'Keyboard deal' });
    await expect(link).toHaveAttribute('href', `/deals/${deal.id}`);
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`/deals/${deal.id}`);
    await page.goBack();
    await page.getByRole('row', { name: /Keyboard deal/ }).getByText('$1,200').click(); // anywhere on the row
    await expect(page).toHaveURL(`/deals/${deal.id}`);
  });

  test('on a phone a deal shows its stage and amount without scrolling the list', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signUp(page);
    await api(page, 'POST', '/deals', { title: 'Phone deal', amount: '1200' });
    await page.goto('/deals?view=list');
    const row = page.getByRole('row', { name: /Phone deal/ });
    for (const text of ['New', '$1,200']) await expect(row.getByText(text, { exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Amount' }).click();
    await expect(page).toHaveURL(/sort=-?amount/);
    await page.goto('/settings/audit-log'); // a menu that scrolls sideways shows where you are
    await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Audit log' })).toBeInViewport({ ratio: 1 });
  });

  test('a record that is gone says so under a heading', async ({ page }) => {
    await signUp(page);
    await page.goto('/deals/999999');
    await expect(page.getByRole('heading', { level: 1, name: 'Record not found' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to list' }).click();
    await expect(page).toHaveURL(/\/deals$/);
  });
});
