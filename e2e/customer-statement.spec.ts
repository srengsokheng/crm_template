import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('customer balance: what a company owes on its page, and a statement to preview, download and email', async ({ page }) => {
  await signUp(page);
  const company = await api(page, 'POST', '/companies', { name: 'Angkor Hotels', methods: [{ kind: 'email', value: 'ap@angkor.test' }] });
  await page.goto(`/companies/${company.id}`);
  await expect(page.getByText('No deals yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Statement' })).toHaveCount(0); // nothing billed yet

  const invoice = async (amount: string, currency = 'USD') => {
    const deal = await api(page, 'POST', '/deals', { title: 'Order', companyId: company.id, currency });
    await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Rooms', unitPrice: amount, quantity: 1, unit: 'pcs' }] });
    const doc = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
    await api(page, 'PATCH', `/documents/${doc.id}`, { dueDate: '2026-01-15' });
    return api(page, 'POST', `/documents/${doc.id}/status`, { status: 'sent' });
  };
  const first = await invoice('1000');
  await api(page, 'POST', `/documents/${first.id}/payments`, { amount: '400', paidOn: '2026-01-10', method: 'KHQR' });
  for (let n = 0; n < 5; n++) await invoice('100');
  await invoice('400000', 'KHR');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Invoices (7)' })).toBeVisible();
  await expect(page.getByText('$1,100', { exact: true })).toBeVisible();
  await expect(page.getByText('$1,500 billed · $400 paid')).toBeVisible();
  await expect(page.getByText('$1,100 overdue')).toBeVisible();

  // The statement for a period.
  await page.getByRole('button', { name: 'Statement' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Period').selectOption({ label: 'Other dates…' });
  await dialog.getByLabel('From').fill('2026-02-01');
  await dialog.getByLabel('Until').fill('2026-01-01');
  await expect(dialog.getByText('Must be on or before the last day')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Email…' })).toBeDisabled();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/statement-dates.png` });
  await dialog.getByLabel('Period').selectOption({ label: 'Everything so far' });
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('link', { name: 'Download' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^Statement \d{4}-\d\d-\d\d\.pdf$/);
  await dialog.getByRole('button', { name: 'Email…' }).click();
  await expect(dialog.getByRole('heading', { name: 'Email a statement to Angkor Hotels' })).toBeVisible();
  await expect(dialog.getByText('ap@angkor.test')).toBeVisible();
  await expect(dialog.getByLabel('Message')).toHaveValue(/The balance due is \$1,100 and .*400,000\./);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/statement-mail.png` });
  await dialog.getByRole('button', { name: 'Send email' }).click();
  await expect(page.getByText('Statement emailed to ap@angkor.test')).toBeVisible();
  await expect(page.getByText('Emailed a statement of account to ap@angkor.test')).toBeVisible();

  // Three sizes, light and dark: nothing sticks out.
  for (const [name, width, height] of [['phone', 390, 844], ['tablet', 834, 1112], ['desktop', 1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name).toBe(true);
      if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/balance-${name}-${theme}.png`, fullPage: true }); }
    }
  }

  // Only a few are listed; the rest are on the Invoices page, for this customer only.
  await api(page, 'POST', '/deals', { title: 'Someone else' }).then(async (deal) => {
    await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Other', unitPrice: '5', quantity: 1, unit: 'pcs' }] });
    await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' }).then((d) => api(page, 'POST', `/documents/${d.id}/status`, { status: 'sent' }));
  });
  await page.getByRole('link', { name: 'All 7 unpaid invoices' }).click();
  await expect(page.getByText('Customer: Angkor Hotels')).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(8); // the header and seven invoices
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/balance-list.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/balance-list-phone.png` });
  await page.getByRole('button', { name: 'Show all customers' }).click();
  await expect(page.getByRole('row')).toHaveCount(9);
});
