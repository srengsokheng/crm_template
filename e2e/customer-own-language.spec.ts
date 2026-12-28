import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const shot = async (page: import('@playwright/test').Page, name: string, fullPage = false) => {
  if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage }); }
};

test('a customer’s own language: set on the contact, used for the prefilled email and their page; bulk edit and filter', async ({ page, browser, baseURL }) => {
  await signUp(page);
  const company = await api(page, 'POST', '/companies', { name: 'Angkor Hotels' });
  const sok = await api(page, 'POST', '/contacts', { firstName: 'Sok', lastName: 'Dara', primaryCompanyId: company.id, methods: [{ kind: 'email', value: 'sok@angkor.test' }] });
  await api(page, 'POST', '/contacts', { firstName: 'Ann', lastName: 'Lee' });
  await page.goto(`/contacts/${sok.id}`);
  await expect(page.getByText('Same as their company or workspace')).toBeVisible();

  // In the form, then in the history.
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.getByRole('dialog').getByLabel('Language').selectOption('km');
  await shot(page, 'lang-form');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Updated Language → ខ្មែរ (Khmer)')).toBeVisible();

  const deal = await api(page, 'POST', '/deals', { title: 'Rooms', contactIds: [sok.id], companyId: company.id });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Rooms', unitPrice: '100', quantity: 1, unit: 'pcs' }] });
  const doc = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  const sent = await api(page, 'POST', `/documents/${doc.id}/status`, { status: 'sent' });
  await page.goto(`/documents/${doc.id}`);
  await page.getByRole('button', { name: /^Email/ }).first().click();
  const mail = page.getByRole('dialog');
  await expect(mail.getByLabel('Subject')).toHaveValue(/^វិក្កយបត្រ INV-\d+ ពី E2E Robotics$/);
  await expect(mail.getByLabel('Message')).toHaveValue(/^ជម្រាបសួរ .*\n\nសូមពិនិត្យមើលវិក្កយបត្រ/);
  await shot(page, 'lang-mail');
  await mail.getByRole('button', { name: 'Cancel' }).click();
  const ctx = await browser.newContext();
  const customer = await ctx.newPage();
  await customer.goto(sent.customerUrl.replace(/^https?:\/\/[^/]+/, baseURL!));
  await expect(customer.locator('main')).toHaveAttribute('lang', 'km');
  await ctx.close();

  // The company's page: edited in place. Three sizes, light and dark.
  await page.goto(`/companies/${company.id}`);
  await page.getByRole('button', { name: 'Edit Language' }).click();
  await page.locator('main').getByRole('combobox').selectOption('both');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('main').getByText('ខ្មែរ + English').first()).toBeVisible();
  for (const [name, width, height] of [['phone', 390, 844], ['tablet', 834, 1112], ['desktop', 1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name).toBe(true);
      await shot(page, `lang-company-${name}-${theme}`, true);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // Many at once, then only those.
  await page.goto('/contacts');
  await page.getByRole('row', { name: /Ann Lee/ }).getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Edit field' }).click();
  await page.getByRole('dialog').getByLabel('Field').selectOption({ label: 'Language' });
  await page.getByRole('dialog').getByLabel('New value').selectOption('en');
  await page.getByRole('button', { name: 'Change 1 record' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Field').selectOption({ label: 'Language' });
  await page.getByRole('dialog').getByLabel('English', { exact: true }).click();
  await page.getByRole('button', { name: 'Add filter' }).click();
  await expect(page.getByRole('button', { name: 'Change filter: Language is English' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Ann Lee/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Sok Dara/ })).toHaveCount(0);
  await shot(page, 'lang-filter');
});
