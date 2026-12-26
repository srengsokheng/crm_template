import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('invoice: record a partial payment, email it, find it on the Invoices page; then pay the rest', async ({ page }) => {
  await signUp(page);
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Ada', methods: [{ kind: 'email', value: 'ada@customer.test' }] });
  const deal = await api(page, 'POST', '/deals', { title: 'Warehouse robots', contactIds: [contact.id] });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Picker robot', unitPrice: '1000', quantity: 1, unit: 'pcs' }] });
  const inv = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });

  // Email the draft: it is issued (numbered) and sent.
  await page.goto(`/documents/${inv.id}`);
  await page.getByRole('button', { name: 'Send by email' }).click();
  const mail = page.getByRole('dialog');
  await expect(mail.getByText('ada@customer.test')).toBeVisible(); // suggested from the deal's contact
  await expect(mail.getByLabel('Subject')).toHaveValue(/^Invoice from /);
  await mail.getByRole('button', { name: 'Send email' }).click();
  await expect(page.getByText('Invoice INV-0001 emailed to ada@customer.test')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Invoice INV-0001/ })).toBeVisible();
  await expect(page.getByText(/· emailed /)).toBeVisible();

  // Partial payment.
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  const pay = page.getByRole('dialog');
  await expect(pay.getByLabel('Amount (USD)')).toHaveValue('1000.00');
  await pay.getByLabel('Amount (USD)').fill('400');
  await pay.getByLabel('Method').fill('Bank transfer');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText('Payment recorded — $600 still due')).toBeVisible();
  await expect(page.getByText('Partially paid')).toBeVisible();
  await expect(page.getByText('Payments (1)')).toBeVisible();

  // The Invoices page lists it as unpaid with the outstanding balance.
  await page.getByRole('link', { name: 'Invoices' }).first().click();
  await expect(page.getByRole('heading', { name: 'Quotes & invoices' })).toBeVisible();
  await expect(page.getByText('Outstanding')).toBeVisible();
  await expect(page.getByText('$600').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Unpaid' }).click();
  await expect(page.getByRole('cell', { name: /Invoice INV-0001/ })).toBeVisible();
  await page.getByRole('cell', { name: /Invoice INV-0001/ }).click();

  // Pay the rest.
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  await expect(page.getByRole('dialog').getByLabel('Amount (USD)')).toHaveValue('600.00');
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText('Invoice INV-0001 is paid in full')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Invoice INV-0001/ }).getByText('Paid')).toBeVisible();
});

test('receipt: record a payment, email its receipt, and the customer downloads it from the invoice’s page', async ({ page, browser }) => {
  await signUp(page);
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Ada', methods: [{ kind: 'email', value: 'ada@customer.test' }] });
  const deal = await api(page, 'POST', '/deals', { title: 'Warehouse robots', contactIds: [contact.id] });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Picker robot', unitPrice: '1000', quantity: 1, unit: 'pcs' }] });
  const inv = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  await api(page, 'POST', `/documents/${inv.id}/status`, { status: 'sent' });

  await page.goto(`/documents/${inv.id}`);
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount (USD)').fill('400');
  await dialog.getByLabel('Method').fill('KHQR');
  await dialog.getByLabel('Note').fill('Paid by the front desk');
  await dialog.getByLabel('Then email the receipt to the customer').check();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/receipt-pay.png` });
  await dialog.getByRole('button', { name: 'Record payment' }).click();

  // Straight on to the email, filled in.
  await expect(dialog.getByRole('heading', { name: 'Email receipt R-0001' })).toBeVisible();
  await expect(dialog.getByText('ada@customer.test')).toBeVisible();
  await expect(dialog.getByLabel('Subject')).toHaveValue(/^Receipt R-0001 from /);
  await expect(dialog.getByLabel('Message')).toHaveValue(/Thank you for your payment of \$400 for invoice INV-0001/);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/receipt-mail.png` });
  await dialog.getByRole('button', { name: 'Send email' }).click();
  await expect(page.getByText('Receipt R-0001 emailed to ada@customer.test')).toBeVisible();

  // The same from the list of payments, later.
  await page.getByRole('button', { name: 'Receipt R-0001' }).click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/receipt-menu.png` });
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download receipt' }).click()]);
  expect(file.suggestedFilename()).toBe('Receipt R-0001.pdf');
  await page.goto(`/deals/${deal.id}`);
  await expect(page.getByText('Emailed receipt R-0001 for $400 to ada@customer.test')).toBeVisible();

  // The customer, without signing in.
  const { customerUrl } = await api(page, 'GET', `/documents/${inv.id}`);
  const customer = await (await browser.newContext()).newPage();
  await customer.goto(new URL(customerUrl).pathname);
  await expect(customer.getByRole('heading', { name: 'Payments' })).toBeVisible();
  await expect(customer.getByText('Paid by the front desk')).toHaveCount(0);
  const [theirs] = await Promise.all([customer.waitForEvent('download'), customer.getByRole('link', { name: 'Receipt R-0001' }).click()]);
  expect(theirs.suggestedFilename()).toBe('Receipt R-0001.pdf');

  // Three sizes, light and dark: nothing sticks out.
  for (const [who, path] of [[page, `/documents/${inv.id}`], [customer, new URL(customerUrl).pathname]] as const) {
    await who.goto(path);
    await expect(who.getByText('R-0001')).toBeVisible();
    for (const [name, width, height] of [['phone', 390, 844], ['tablet', 834, 1112], ['desktop', 1440, 900]] as const) {
      await who.setViewportSize({ width, height });
      for (const theme of ['light', 'dark']) {
        await who.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        expect(await who.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${path} ${name}`).toBe(true);
        if (process.env.SHOTS) { await who.waitForTimeout(300); await who.screenshot({ path: `${process.env.SHOTS}/receipt-${who === page ? 'team' : 'customer'}-${name}-${theme}.png`, fullPage: true }); }
      }
    }
  }
});
