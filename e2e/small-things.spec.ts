import { expect, test } from '@playwright/test';
import { api, meta, signUp } from './helpers.ts';

test('product rows: leaving asks first, Cancel can be undone, the deal can follow them', async ({ page }) => {
  await signUp(page);
  const deal = await api(page, 'POST', '/deals', { title: 'Office chairs', amount: '999' });
  await page.goto('/deals?view=list');
  await page.getByRole('link', { name: 'Office chairs' }).click();
  const card = page.locator('section, div').filter({ has: page.getByRole('heading', { name: /^Products/ }) }).last();
  await card.getByRole('button', { name: 'Add' }).click();
  // Nothing typed yet: nothing to ask.
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  // The address changes before the page does: going back too early would find the row still there.
  await expect(page.getByRole('heading', { name: 'Contacts', level: 1 })).toBeVisible();
  await page.goBack();

  await card.getByRole('button', { name: 'Add' }).click();
  await page.getByLabel('Item', { exact: true }).click();
  await page.keyboard.type('Chair');
  await page.getByRole('option', { name: /Chair/ }).or(page.getByRole('button', { name: /[“"]Chair[”"]/ })).first().click();
  await page.getByLabel('Unit price').fill('25');
  await page.getByLabel('Qty').fill('4');
  const ask = page.getByRole('dialog', { name: 'Leave without saving?' });
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/deals\/\d+$/);
  await expect(page.getByLabel('Unit price')).toHaveValue('25');
  await page.goBack();
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Qty')).toHaveValue('4');

  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Unit price')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByLabel('Unit price')).toHaveValue('25');
  await page.getByRole('button', { name: 'Save products' }).click();
  await expect(page.getByText('The deal says $999, which was typed in')).toBeVisible();
  await page.getByRole('button', { name: 'Use $100' }).click();
  await expect(page.getByText('The amount follows the products')).toBeVisible();
  await expect(page.getByText(/The deal says/)).toHaveCount(0);

  // Saved: leaving doesn't ask any more. Left on purpose: the page is left.
  await card.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Qty').fill('5');
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await ask.getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveURL(/\/contacts$/);
  expect((await api(page, 'GET', `/deals/${deal.id}`)).amount).toBe('100.00');
});

test('a quote: items being changed are saved before it is sent; once accepted, the deal can be won from there', async ({ page }) => {
  await signUp(page);
  const deal = await api(page, 'POST', '/deals', { title: 'Garden lamps', amount: '740' });
  const quote = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'quote' });
  await page.goto(`/documents/${quote.id}`);
  await expect(page.getByRole('cell', { name: /Garden lamps/ })).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Unit price').fill('700');
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page.getByText('Save the items first, or cancel your changes to them.')).toBeVisible();
  await page.getByRole('button', { name: 'Save items' }).click();
  await expect(page.getByRole('cell', { name: '$700' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Mark as sent' }).click();
  await page.getByRole('button', { name: 'Accepted', exact: true }).click();
  await expect(page.getByText('The customer accepted, but the deal is still open.')).toBeVisible();
  await page.getByRole('button', { name: 'Mark deal as won' }).click();
  await expect(page.getByText('Won: Garden lamps')).toBeVisible();
  await expect(page.getByText(/the deal is still open/)).toHaveCount(0);
  expect((await api(page, 'GET', `/deals/${deal.id}`)).status).toBe('won');
});

test('roles: changes that aren’t saved are not lost by choosing another role', async ({ page }) => {
  await signUp(page);
  await meta(page);
  await page.goto('/settings/roles');
  await page.getByRole('button', { name: /^Sales rep/ }).click();
  await page.getByLabel('Contacts delete').selectOption('all');
  await page.getByRole('button', { name: /^Manager/ }).click();
  const ask = page.getByRole('dialog', { name: 'Leave without saving?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByLabel('Contacts delete')).toHaveValue('all');
  await page.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByText('Role saved')).toBeVisible();
  await page.getByRole('button', { name: /^Manager/ }).click();
  await expect(ask).toHaveCount(0);
});
