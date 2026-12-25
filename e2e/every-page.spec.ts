/**
 * Opens every page of the app in a brand-new workspace and in one with difficult data (long Khmer names, words without
 * a place to break, very large amounts), on a small phone and a tablet. No page may scroll sideways, show an error, call
 * the API in vain, or miss its main heading. Add new pages to PAGES.
 */
import { expect, test, type Page } from '@playwright/test';
import { api, apiIdle, signUp } from './helpers.ts';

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

async function check(page: Page, paths: string[]) {
  const problems: string[] = [];
  let here = '';
  page.on('pageerror', (e) => problems.push(`${here}: ${e.message}`));
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400) problems.push(`${here}: ${r.status()} ${new URL(r.url()).pathname}`); });
  for (const path of paths) {
    here = path;
    await page.goto(path);
    await page.locator('h1').first().waitFor({ state: 'attached' });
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
