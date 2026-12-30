import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('quote from a deal → sent → accepted → invoice → paid, with PDF', async ({ page }) => {
  await signUp(page);
  const d = await api(page, 'POST', '/deals', { title: 'Warehouse robots' });
  await api(page, 'PUT', `/deals/${d.id}/line-items`, { items: [{ name: 'Picker robot', unitPrice: '1500', quantity: 2, unit: 'pcs', taxRate: 10 }] });
  await page.goto(`/deals/${d.id}`);
  const card = page.locator('section').filter({ hasText: /^Quotes & invoices \(/ });
  await expect(card.getByText('No quotes or invoices yet')).toBeVisible();

  await card.getByRole('button', { name: 'Quote', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Quote Draft' })).toBeVisible();
  await expect(page.getByText('Picker robot')).toBeVisible();
  await expect(page.getByText('$3,300').first()).toBeVisible();
  await page.getByLabel('Notes on the document').fill('Delivery within 3 weeks');
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByText('Quote Q-0001 is ready to send')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Quote Q-0001/ })).toBeVisible();
  await expect(page.getByText('Sent quotes can’t be changed')).toBeVisible();
  await expect(page.getByText('Delivery within 3 weeks')).toBeVisible();

  await page.getByRole('button', { name: 'Accepted' }).click();
  await expect(page.getByText('Marked as accepted')).toBeVisible();
  await page.getByRole('button', { name: 'Create invoice' }).click();
  await expect(page.getByRole('heading', { name: 'Invoice Draft' })).toBeVisible();
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByRole('heading', { name: /Invoice INV-0001/ })).toBeVisible();
  // Money is recorded in one place, which asks for the day and the method and has the whole balance filled in.
  await expect(page.getByRole('button', { name: 'Mark as paid' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  await page.getByRole('dialog').getByLabel('Method').fill('Cash');
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText('Invoice INV-0001 is paid in full')).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'PDF', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('INV-0001.pdf');
  const pdf = await readFile(await download.path(), 'latin1');
  expect(pdf.startsWith('%PDF-1.4')).toBe(true);
  expect(pdf).toContain('(INV-0001)');

  await page.getByRole('link', { name: 'Warehouse robots' }).click();
  await expect(card.getByText('Invoice INV-0001')).toBeVisible();
  await expect(card.getByText('Quote Q-0001')).toBeVisible();
  await expect(page.getByText(/for invoice INV-0001 — p/)).toBeVisible(); // history
});

test('an invoice for a Khmer-named company downloads with Khmer text, not "?"', async ({ page }) => {
  await signUp(page);
  const co = await api(page, 'POST', '/companies', { name: 'ក្រុមហ៊ុន អង្គរ' });
  const d = await api(page, 'POST', '/deals', { title: 'Website', companyId: co.id });
  await api(page, 'PUT', `/deals/${d.id}/line-items`, { items: [{ name: 'ការរចនាគេហទំព័រ', unitPrice: '1000', quantity: 1, unit: 'pc' }] });
  const inv = await api(page, 'POST', `/deals/${d.id}/documents`, { kind: 'invoice' });
  await page.goto(`/documents/${inv.id}`);
  await expect(page.getByText('ការរចនាគេហទំព័រ')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'PDF', exact: true }).click()]);
  const pdf = await readFile(await download.path(), 'latin1');
  expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansKhmer-Bold/); // embedded as a subset
  // The company name, as UTF-16 for copy & search (ក្រុមហ៊ុន).
  expect(pdf).toContain('/ActualText <FEFF178017d2179a17bb179817a017ca17bb1793>');
  expect(pdf).not.toMatch(/\(\?+\)/);
});

test('an invoice for a Thai company downloads with Thai text, not "?"', async ({ page }) => {
  await signUp(page);
  const co = await api(page, 'POST', '/companies', { name: 'บริษัท สยาม จำกัด' });
  const d = await api(page, 'POST', '/deals', { title: 'Bangkok office', companyId: co.id });
  await api(page, 'PUT', `/deals/${d.id}/line-items`, { items: [{ name: 'ติดตั้งระบบ', unitPrice: '500', quantity: 2, unit: 'pc' }] });
  const inv = await api(page, 'POST', `/deals/${d.id}/documents`, { kind: 'invoice' });
  await page.goto(`/documents/${inv.id}`);
  await expect(page.getByText('ติดตั้งระบบ')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'PDF', exact: true }).click()]);
  const pdf = await readFile(await download.path(), 'latin1');
  expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSansThai-Bold/);
  expect(pdf).not.toContain('NotoSansKhmer'); // only the fonts a document uses
  expect(pdf).toContain('/ActualText <FEFF0e1a0e230e340e290e310e17>'); // บริษัท
  expect(pdf).not.toMatch(/\(\?+\)/);
});

test('an invoice for a Vietnamese company downloads with all accents, using a small embedded font subset', async ({ page }) => {
  await signUp(page);
  const co = await api(page, 'POST', '/companies', { name: 'Công ty TNHH Việt Nam' });
  const d = await api(page, 'POST', '/deals', { title: 'Hanoi office', companyId: co.id });
  await api(page, 'PUT', `/deals/${d.id}/line-items`, { items: [{ name: 'Thiết kế website', unitPrice: '500', quantity: 1, unit: 'pc' }] });
  const inv = await api(page, 'POST', `/deals/${d.id}/documents`, { kind: 'invoice' });
  await page.goto(`/documents/${inv.id}`);
  await expect(page.getByText('Thiết kế website')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'PDF', exact: true }).click()]);
  const pdf = await readFile(await download.path(), 'latin1');
  expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans-Bold/);
  expect(pdf).not.toMatch(/\(\?+\)/);
  expect(pdf.length).toBeLessThan(60_000);
});
