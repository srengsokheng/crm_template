import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('a new contact asks for little; the rest is one click away and stays open for who needs it', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'contact', label: 'Birthday gift', type: 'text' });
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'New contact' }).first().click();
  const form = page.getByRole('dialog'), more = form.getByRole('button', { name: /^More fields/ });
  await expect(form.getByLabel('First name')).toBeVisible();
  await expect(form.getByLabel('Birthday gift')).toBeVisible(); // the workspace asked for this one itself
  await expect(form.getByLabel('Job title')).toBeHidden();
  await expect(more).toHaveText('More fieldsJob title, Type, Owner, Language');
  await expect(more).toHaveAttribute('aria-expanded', 'false');

  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(form.getByLabel('Job title')).toBeFocused();
  await page.keyboard.type('Buyer');
  // Closed again, it says that something is in there, and it is saved.
  await more.click();
  await expect(more).toHaveText('More fields1 filled in');
  await form.getByLabel('First name').fill('Dara');
  await form.getByRole('button', { name: 'Create contact' }).click();
  await expect(page).toHaveURL(/\/contacts\/\d+/);
  await expect(page.getByText('Buyer').first()).toBeVisible();

  // Editing shows everything.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(form.getByLabel('Job title')).toHaveValue('Buyer');
  await expect(more).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Left open, it is open next time.
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'New contact' }).first().click();
  await more.click();
  await page.reload();
  await page.getByRole('button', { name: 'New contact' }).first().click();
  await expect(form.getByLabel('Job title')).toBeVisible();
});

test('what is required or wrong is never out of sight', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Delivery week', type: 'text', required: 'always' });
  await page.goto('/deals');
  await page.getByRole('button', { name: 'New deal' }).first().click();
  const form = page.getByRole('dialog'), more = form.getByRole('button', { name: /^More fields/ });
  await expect(form.getByLabel('Delivery week')).toBeVisible();
  await more.click();
  await form.getByLabel('Description').fill('x'.repeat(5001));
  await more.click();
  // Closing the section doesn't hide the mistake in it: it says what is wrong and stays open.
  await expect(form.getByLabel('Description')).toHaveAccessibleDescription('At most 5000 characters');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(form.getByLabel('Description')).toBeVisible();
  await form.getByLabel('Deal name').fill('Robots');
  await form.getByRole('button', { name: 'Create deal' }).click();
  await expect(form.getByLabel('Description')).toBeFocused();
  await expect(form.getByLabel('Description')).toHaveAccessibleDescription('At most 5000 characters');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Three arms');
  await expect(form.getByLabel('Description')).toBeVisible(); // corrected, still there

  // A lead needs one of several things; the message comes with its field.
  await page.goto('/leads');
  await page.getByRole('button', { name: 'New lead' }).first().click();
  await expect(form.getByLabel('Lead title')).toBeHidden();
  await form.getByRole('button', { name: 'Create lead' }).click();
  await expect(form.getByLabel('Lead title')).toHaveAccessibleDescription('Enter at least a title, a name, a company or a phone/email');
  await form.getByLabel('Company').fill('Acme');
  await expect(form.getByRole('alert')).toHaveCount(0);
});
