import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('export a filtered list to CSV', async ({ page }) => {
  await signUp(page);
  for (const [f, l] of [['Alpha', 'Buyer'], ['Beta', 'Buyer'], ['Gamma', 'Seller']]) await api(page, 'POST', '/contacts', { firstName: f, lastName: l });
  await page.goto('/contacts');
  await page.getByRole('textbox', { name: 'Search' }).fill('buyer');
  await expect(page.getByText('2 total')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await readFile(await download.path(), 'utf8');
  const lines = text.trim() /* trim() also drops the BOM */.split('\r\n');
  expect(lines[0]).toMatch(/^ID,First name,Last name,/);
  expect(lines.slice(1).map((l) => l.split(',')[1]).sort()).toEqual(['Alpha', 'Beta']);

  // The deals board offers the same.
  await page.goto('/deals');
  await expect(page.getByRole('link', { name: 'Export' })).toBeVisible();
});

test('products, invoices and activities export what is on the page: search, filters and the open tab', async ({ page }) => {
  await signUp(page);
  const exported = async (): Promise<[name: string, rows: string[][]]> => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export' }).click()]);
    const text = await readFile(await download.path(), 'utf8');
    return [download.suggestedFilename(), text.trim().split('\r\n').slice(1).map((l) => l.split(','))];
  };
  await api(page, 'POST', '/products', { name: 'Robot arm', unitPrice: '900' });
  await api(page, 'POST', '/products', { name: 'Gripper', unitPrice: '50' });
  await page.goto('/products?q=robot');
  await expect(page.getByText('1 total')).toBeVisible();
  let [name, rows] = await exported();
  expect(name).toMatch(/^products-/);
  expect(rows.map((r) => [r[1], r[4]])).toEqual([['Robot arm', '900.00']]);

  const deal = await api(page, 'POST', '/deals', { title: 'Warehouse', amount: '100' });
  await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'quote' });
  await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  await page.goto('/documents');
  await page.getByRole('tab', { name: 'Quotes', exact: true }).click();
  await expect(page).toHaveURL(/view=quotes/);
  [name, rows] = await exported();
  expect(name).toMatch(/^quotes-invoices-/);
  expect(rows.map((r) => [r[1], r[5]])).toEqual([['quote', 'Warehouse']]);
  await page.getByRole('tab', { name: 'Recurring', exact: true }).click(); // schedules, not documents
  await expect(page.getByRole('link', { name: 'Export' })).toHaveCount(0);

  const soon = new Date(Date.now() + 3 * 864e5).toISOString();
  await api(page, 'POST', '/activities', { kind: 'call', subject: 'Call Dara', dueAt: soon });
  await api(page, 'POST', '/activities', { kind: 'task', subject: 'No date yet' });
  await page.goto('/activities'); // opens Upcoming by itself: that's what is exported
  await expect(page.getByText('Call Dara')).toBeVisible();
  [name, rows] = await exported();
  expect(name).toMatch(/^activities-/);
  expect(rows.map((r) => [r[1], r[2]])).toEqual([['call', 'Call Dara']]);
});
