import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('a wrong phone number is marked in its own row, also under an empty email', async ({ page }) => {
  await signUp(page);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'New contact' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('First name').fill('Dara');
  await form.getByLabel('Phone', { exact: true }).fill('12');
  await form.getByRole('button', { name: 'Create contact' }).click();
  await expect(form.getByText('Invalid phone number')).toBeVisible();
  await expect(form.getByLabel('Phone', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Email', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
});

test('a tax rate that is no number is refused, not saved as "no tax"', async ({ page }) => {
  await signUp(page);
  await page.goto('/products');
  await page.getByRole('button', { name: 'New product' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill('Robot arm');
  await form.getByLabel('Tax rate %').fill('ten');
  await form.getByRole('button', { name: 'Create product' }).click();
  await expect(form.getByText('Enter a number from 0 to 100')).toBeVisible();
  expect((await api(page, 'GET', '/products')).total).toBe(0);
});

test('leaving a field says what is wrong with it, and only then', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'contact', label: 'Portfolio', type: 'url' });
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'New contact' }).first().click();
  const form = page.getByRole('dialog');
  const email = form.getByLabel('Email', { exact: true }), first = form.getByLabel('First name'), last = form.getByLabel('Last name'), link = form.getByLabel('Portfolio');

  // Walking through empty fields is no mistake.
  await first.focus();
  await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(form.getByRole('alert')).toHaveCount(0);

  // Not while typing, but when leaving; the text is tied to its input.
  await email.fill('dara@');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await last.focus();
  await expect(form.getByRole('alert')).toHaveText('Invalid email address');
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await expect(email).toHaveAccessibleDescription('Invalid email address');
  // It goes away while it is being corrected, and stays away.
  await email.fill('dara@example.com');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await last.focus();
  await expect(email).not.toHaveAttribute('aria-invalid', 'true');

  // The workspace's own fields too.
  await link.fill('example.com');
  await last.focus();
  await expect(form.getByRole('alert')).toHaveText('must be a link starting with http:// or https://');
  await link.fill('https://example.com');
  await expect(form.getByRole('alert')).toHaveCount(0);

  // Several at once, filled in faster than anybody types.
  await email.fill('dara@');
  await form.getByLabel('Phone', { exact: true }).fill('12');
  await link.fill('example');
  await last.focus();
  await expect(form.getByRole('alert')).toHaveCount(3);
  await email.fill('dara@example.com');
  await form.getByLabel('Phone', { exact: true }).fill('012 345 678');
  await link.fill('');
  await expect(form.getByRole('alert')).toHaveCount(0);

  // A name taken out again is missed, until there is another one.
  await first.fill('Dara');
  await first.fill('');
  await last.focus();
  await expect(form.getByRole('alert')).toHaveText('Enter a first or last name');
  await last.fill('Sok');
  await expect(form.getByRole('alert')).toHaveCount(0);

  await form.getByRole('button', { name: 'Create contact' }).click();
  await expect(page).toHaveURL(/\/contacts\/\d+/);
});

test('a click right after a mistake still lands, and errors stay with their row', async ({ page }) => {
  await signUp(page);
  await page.goto('/contacts');
  await page.getByRole('button', { name: 'New contact' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Phone', { exact: true }).fill('12');
  await form.getByRole('button', { name: 'Add email' }).click({ delay: 150 }); // the message pushes this button down
  await expect(form.getByText('Invalid phone number')).toBeVisible();
  await expect(form.getByLabel('Email', { exact: true })).toHaveCount(2);
  // The empty first row goes: the phone is now the first one, with its message.
  await form.getByRole('button', { name: 'Remove' }).first().click();
  await expect(form.getByLabel('Phone', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Email', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await form.getByRole('button', { name: 'Remove' }).first().click();
  await expect(form.getByRole('alert')).toHaveCount(0);
});

test('a refused form goes to the first field that is wrong', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Delivery week', type: 'text', required: 'always' });
  await page.goto('/deals');
  await page.getByRole('button', { name: 'New deal' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Expected close').focus();
  await form.getByRole('button', { name: 'Create deal' }).click();
  await expect(form.getByLabel('Deal name')).toBeFocused();
  await expect(form.getByLabel('Deal name')).toHaveAccessibleDescription('Required');
  // The form says it, so no message pops up over the buttons.
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await page.keyboard.type('Robots');
  await page.keyboard.press('Enter');
  await expect(form.getByLabel('Delivery week')).toBeFocused();
  await expect(form.getByLabel('Delivery week')).toBeInViewport();
  await form.getByLabel('Amount').fill('12,5');
  await form.getByLabel('Expected close').focus();
  await expect(form.getByText('Enter an amount like 1500 or 1500.50')).toBeVisible();
});

test('settings forms check as well', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/workspace');
  const name = page.getByLabel('Workspace name');
  await name.fill('');
  await page.getByLabel('Default currency').focus();
  await expect(name).toHaveAccessibleDescription('Required');
  await name.fill('x'.repeat(101));
  await page.getByLabel('Default currency').focus();
  await expect(name).toHaveAccessibleDescription('At most 100 characters');
});

test('pop-up messages are readable in light and dark', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signUp(page);
  await page.route('**/api/v1/companies', (r) => (r.request().postDataJSON()?.name === 'Refused' ? r.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Somebody was faster' } } }) : r.continue()));
  for (const colorScheme of ['light', 'dark'] as const) for (const [name, says] of [['Acme', 'Company created'], ['Refused', 'Somebody was faster']]) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/companies');
    await page.getByRole('button', { name: 'New company' }).first().click();
    await page.getByLabel('Company name').fill(name);
    await page.getByRole('button', { name: 'Create company' }).click();
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: says });
    await expect(toast).toHaveCSS('opacity', '1');
    const r = await new AxeBuilder({ page }).include('[data-sonner-toast]').withRules(['color-contrast']).analyze();
    expect(r.passes.length, `${colorScheme}: ${says}`).toBe(1);
    expect(r.violations.flatMap((v) => v.nodes.map((n) => n.any[0]?.data?.contrastRatio)), `${colorScheme}: ${says}`).toEqual([]);
  }
});
