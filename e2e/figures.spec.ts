import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString();
const noSideways = (page: import('@playwright/test').Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test('Home’s numbers open the list or report that shows the same number', async ({ page }) => {
  await signUp(page);
  const me = (await api(page, 'GET', '/auth/me')).user;
  for (const n of [1, 2]) await api(page, 'POST', '/activities', { kind: 'task', subject: `Late ${n}`, dueAt: day(-n), assigneeId: me.id });
  const d = await api(page, 'POST', '/deals', { title: 'Cold room', amount: '1200' });
  await api(page, 'POST', `/deals/${d.id}/close`, { outcome: 'won' });
  await api(page, 'POST', '/deals', { title: 'Freezer', amount: '800' });
  await page.goto('/');
  await page.getByRole('link', { name: 'Overdue', exact: true }).click();
  await expect(page).toHaveURL(/bucket=overdue/);
  await expect(page.getByRole('tab', { name: /^Overdue/ })).toContainText('2');
  await expect(page.getByText('Late 2')).toBeVisible();
  // Other filters change the numbers on the tabs too.
  await page.getByPlaceholder('Search activities').fill('Late 1');
  await expect(page.getByRole('tab', { name: /^Overdue/ })).toContainText('1');
  await page.goto('/');
  await page.getByRole('link', { name: /^Won / }).click();
  await expect(page.getByRole('heading', { name: 'Won deals' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Cold room' })).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: 'Open pipeline' }).click();
  await expect(page.getByText('Open deals $800')).toBeVisible();
  await page.getByRole('tab', { name: 'List' }).click();
  await expect(page.getByText('Open, won and lost $2,000')).toBeVisible();
});

test('an invoice adds up from the lines to the total, for the team and the customer; payments are in a report', async ({ page }) => {
  await signUp(page);
  const deal = await api(page, 'POST', '/deals', { title: 'Shop fit-out' });
  const doc = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  await api(page, 'PATCH', `/documents/${doc.id}`, { billToName: 'Mekong Mart', items: [
    { name: 'Freezer', unitPrice: '1000', quantity: 2, unit: 'pcs', taxRate: 10, discountType: 'percent', discountValue: 5 }, { name: 'Delivery', unitPrice: '110', quantity: 1, unit: 'pcs', taxRate: 10, taxIncluded: true }] });
  const sent = await api(page, 'POST', `/documents/${doc.id}/status`, { status: 'sent' });
  const sums = [['Before discount', '$2,110'], ['Discount', '−$100'], ['Subtotal', '$2,010'], ['Tax', '$190'], ['Total', '$2,200'], ['Tax included in prices', '$10']];
  for (const [url, width] of [[`/documents/${doc.id}`, 1440], [new URL(sent.customerUrl).pathname, 1440], [new URL(sent.customerUrl).pathname, 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    await expect(page.getByRole('cell', { name: '$1,900', exact: true })).toBeVisible(); // the line after its discount, before tax
    for (const [label, amount] of sums) await expect(page.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })).toContainText(amount);
    await noSideways(page);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await api(page, 'POST', `/documents/${doc.id}/payments`, { amount: '500', paidOn: new Date().toISOString().slice(0, 10), method: 'ABA' });
  await page.goto('/reports?report=payments-received');
  await expect(page.getByRole('row', { name: /Mekong Mart ABA/ })).toContainText('$500');
  await expect(page.getByText('ABA (1)')).toBeVisible();
  await page.getByRole('link', { name: sent.number }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${doc.id}$`));
  await expect(page.getByText('$1,700 due')).toBeVisible();

  // Repeating: says when the first one comes, and warns before a second schedule bills the customer twice.
  await page.getByRole('button', { name: 'Repeat…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Repeat this invoice' });
  await expect(dialog.getByText('The first one is made within 10 minutes')).toBeVisible();
  await expect(dialog.getByText('already repeats')).toHaveCount(0);
  const next = new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10);
  await dialog.getByLabel('First invoice on').fill(next);
  await expect(dialog.getByText('The first one is made within 10 minutes')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Set up' }).click();
  await expect(page.getByText('Repeating invoice set up')).toBeVisible();
  await page.getByRole('button', { name: 'Repeat…' }).click();
  await expect(dialog.getByRole('status')).toContainText('This invoice already repeats: every month, next on');
  await expect(dialog.getByRole('button', { name: 'Set up another' })).toBeVisible();
});
