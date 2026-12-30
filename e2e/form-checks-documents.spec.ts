import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const toasts = (page: Page) => page.locator('[data-sonner-toast]');
const day = (n: number) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const item = (name: string, unitPrice: string, more: object = {}) => ({ name, unitPrice, quantity: 1, unit: 'pcs', ...more });
async function dealWith(page: Page, items: object[]) {
  const d = await api(page, 'POST', '/deals', { title: 'Hotel rooms', currency: 'USD' });
  if (items.length) await api(page, 'PUT', `/deals/${d.id}/line-items`, { items });
  return d.id as number;
}

test('product rows: a wrong number stays, with what is wrong; nothing typed is lost', async ({ page }) => {
  await signUp(page);
  const id = await dealWith(page, [item('Cooler', '469', { quantity: 3, taxRate: 10 })]);
  await page.goto(`/deals/${id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
  const first = page.getByRole('group', { name: 'Row 1' }), qty = first.getByLabel('Qty'), price = first.getByLabel('Unit price'), discount = first.getByLabel('Discount', { exact: true }), tax = first.getByLabel('Tax %');
  // As people write it, and typing replaces it.
  await expect(qty).toHaveValue('3');
  await expect(tax).toHaveValue('10');
  await qty.click();
  await page.keyboard.type('4');
  await expect(qty).toHaveValue('4');

  // A comma used to take the whole page down.
  await price.fill('12,5');
  await expect(page.getByRole('heading', { name: 'Hotel rooms' })).toBeVisible();
  await expect(first.getByRole('alert')).toHaveCount(0);
  await qty.focus();
  await expect(price).toHaveAccessibleDescription('Enter an amount like 1500 or 1500.50');
  await price.fill('12.50');
  await expect(first.getByRole('alert')).toHaveCount(0);

  // More than everything off, or no number, is refused instead of saved as something else.
  await discount.fill('150');
  await tax.fill('ten');
  await qty.fill('');
  await page.getByRole('button', { name: 'Save products' }).click({ delay: 120 });
  await expect(qty).toBeFocused();
  await expect(qty).toHaveAccessibleDescription('Must be more than 0');
  await expect(discount).toHaveAccessibleDescription('Enter a number from 0 to 100');
  await expect(tax).toHaveAccessibleDescription('Enter a number from 0 to 100');
  await expect(toasts(page)).toHaveCount(0);
  await qty.fill('4'); await discount.fill('10'); await tax.fill('');

  // A new row is no mistake; one with a price but no name is, and its message goes with it.
  await page.getByRole('button', { name: 'Add row' }).click();
  await page.getByRole('button', { name: 'Add row' }).click();
  const third = page.getByRole('group', { name: 'Row 3' });
  await third.getByLabel('Unit price').fill('20');
  await page.getByRole('button', { name: 'Save products' }).click();
  await expect(page.getByRole('group')).toHaveCount(2); // the empty one is gone
  const second = page.getByRole('group', { name: 'Row 2' });
  await expect(second.getByRole('alert')).toHaveText('Required');
  await expect(second.getByRole('button', { name: 'Item', exact: true })).toBeFocused();
  await first.getByRole('button', { name: 'Remove row' }).click();
  await expect(first.getByRole('alert')).toHaveText('Required');
  await first.getByRole('button', { name: 'Item', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill('Bracket');
  await page.getByRole('option', { name: 'Create “Bracket”' }).click();
  await expect(first.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save products' }).click();
  await expect(page.getByText('Products saved')).toBeVisible();
  const saved = (await api(page, 'GET', `/deals/${id}`)).lineItems;
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ name: 'Bracket', unitPrice: '20.00' });
});

test('product rows are readable where the page is narrow', async ({ page }) => {
  await signUp(page);
  const id = await dealWith(page, [item('Cooler', '12469.00', { discountType: 'amount', discountValue: 1250.5, taxRate: 10 })]);
  for (const width of [390, 834, 1024, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/deals/${id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
    for (const label of ['Qty', 'Unit price', 'Discount', 'Tax %', 'Discount type']) {
      const cut = await page.getByRole('group', { name: 'Row 1' }).getByLabel(label, { exact: true }).evaluate((e: HTMLInputElement) => e.scrollWidth - e.clientWidth);
      expect(cut, `${label} at ${width}`).toBeLessThanOrEqual(0);
      const room = await page.getByRole('group', { name: 'Row 1' }).getByLabel(label, { exact: true }).evaluate((e) => e.clientWidth);
      expect(room, `room in ${label} at ${width}`).toBeGreaterThan(label === 'Qty' || label === 'Tax %' ? 40 : 45);
    }
  }
});

test('a payment: too much, a comma or no date is said next to the field', async ({ page }) => {
  await signUp(page);
  const deal = await dealWith(page, [item('Cooler', '100')]);
  const inv = await api(page, 'POST', `/deals/${deal}/documents`, { kind: 'invoice' });
  await api(page, 'POST', `/documents/${inv.id}/status`, { status: 'sent' });
  await page.goto(`/documents/${inv.id}`);
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  const form = page.getByRole('dialog'), amount = form.getByLabel('Amount (USD)'), paidOn = form.getByLabel('Paid on'), save = form.getByRole('button', { name: 'Record payment' });
  await amount.fill('1,000');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await form.getByLabel('Note').focus();
  await expect(amount).toHaveAccessibleDescription('Enter an amount like 1500 or 1500.50');
  await amount.fill('1000');
  await form.getByLabel('Note').focus();
  await expect(amount).toHaveAccessibleDescription('More than the balance due ($100)');
  await amount.fill('40');
  await paidOn.fill('');
  await save.click({ delay: 120 });
  await expect(paidOn).toBeFocused();
  await expect(paidOn).toHaveAccessibleDescription('Choose a date');
  await paidOn.fill(day(0));
  await expect(form.getByRole('alert')).toHaveCount(0);
  await save.click();
  await expect(page.getByText('Payment recorded — $60 still due')).toBeVisible();
});

test('a quote: what is typed goes along when it is sent, and an address that is none stays in its box', async ({ page }) => {
  await signUp(page);
  const deal = await dealWith(page, [item('Cooler', '100')]);
  const quote = await api(page, 'POST', `/deals/${deal}/documents`, { kind: 'quote' });
  for (const width of [390, 1366]) { // the items are on the first screen, not behind a switch
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/documents/${quote.id}`);
    await expect(page.getByRole('cell', { name: 'Cooler' })).toBeVisible();
  }
  const until = page.getByLabel('Valid until');
  await page.getByLabel('Notes on the document').fill('Free delivery');
  await until.fill(day(-2));
  await page.getByRole('button', { name: 'Send by email' }).click({ delay: 120 });
  await expect(until).toBeFocused();
  await expect(until).toHaveAccessibleDescription('Choose today or later');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await until.fill(day(20));
  await page.getByRole('button', { name: 'Send by email' }).click();
  const mail = page.getByRole('dialog'), to = mail.getByLabel('To'), send = mail.getByRole('button', { name: 'Send email' });
  await send.click();
  await expect(to).toBeFocused();
  await expect(to).toHaveAccessibleDescription('Add at least one recipient');
  await to.fill('dara@example.com, abc');
  await page.keyboard.press('Enter');
  await expect(mail.getByRole('button', { name: 'Remove dara@example.com' })).toBeVisible();
  await expect(to).toHaveValue('abc');
  await expect(to).toHaveAccessibleDescription('Invalid email address');
  await send.click({ delay: 120 });
  await expect(to).toHaveValue('abc');
  await expect(toasts(page).filter({ hasText: 'emailed' })).toHaveCount(0);
  await to.fill('');
  await send.click();
  await expect(page.getByText(/emailed to dara@example\.com$/)).toBeVisible();
  const sent = await api(page, 'GET', `/documents/${quote.id}`);
  expect(sent).toMatchObject({ status: 'sent', notes: 'Free delivery', dueDate: day(20) });
});

test('an address half typed on an invoice survives saving its items', async ({ page }) => {
  await signUp(page);
  const deal = await dealWith(page, [item('Cooler', '100')]);
  const inv = await api(page, 'POST', `/deals/${deal}/documents`, { kind: 'invoice' });
  await page.goto(`/documents/${inv.id}`);
  await page.getByLabel('Address and details').fill('No. 12, Street 310');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Unit price').fill('150');
  await page.getByRole('button', { name: 'Save items' }).click();
  await expect(page.getByText('Items saved')).toBeVisible();
  await expect(page.getByLabel('Address and details')).toHaveValue('No. 12, Street 310');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect((await api(page, 'GET', `/documents/${inv.id}`)).billToDetails).toBe('No. 12, Street 310');
});

test('repeat and settings: errors next to their fields, also the ones inside a group', async ({ page }) => {
  await signUp(page);
  const deal = await dealWith(page, [item('Cooler', '100')]);
  const inv = await api(page, 'POST', `/deals/${deal}/documents`, { kind: 'invoice' });
  await page.goto(`/documents/${inv.id}`);
  await page.getByRole('button', { name: 'Repeat…' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('First invoice on').fill(day(-3));
  await form.getByLabel('Each new invoice').focus();
  await form.getByLabel('Each new invoice').selectOption('send');
  await expect(form.getByLabel('First invoice on')).toHaveAccessibleDescription('Start today or later');
  await form.getByLabel('First invoice on').fill(day(3));
  await form.getByLabel('Send to').fill('dara@example.com sok@');
  await form.getByRole('button', { name: 'Set up' }).click({ delay: 120 });
  await expect(form.getByLabel('Send to')).toBeFocused();
  await expect(form.getByLabel('Send to')).toHaveAccessibleDescription('Use a valid email address');

  await page.goto('/settings/documents');
  await page.getByLabel(/Show a KHQR/).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const account = page.getByLabel('Bakong account ID'), payer = page.getByLabel('Name the payer sees');
  await expect(account).toBeFocused();
  await expect(payer).toHaveAccessibleDescription('Enter the name banks show');
  await account.fill('mekong_cool');
  await payer.fill('Mekong Cool');
  await expect(payer).not.toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAccessibleDescription('Use the Bakong account ID, like name@aclb');
  await account.fill('mekong_cool@aclb');
  await page.getByLabel(/Remind customers automatically/).check();
  await page.getByLabel('After the due date (days)').fill('7 14 120');
  await page.getByLabel('City').focus();
  await expect(page.getByLabel('After the due date (days)')).toHaveAccessibleDescription('At most 90');
  await page.getByLabel('After the due date (days)').fill('14 7');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('After the due date (days)')).toHaveValue('7, 14');
});
