import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('save, apply, rename and delete a list view', async ({ page }) => {
  await signUp(page);
  for (const n of ['Alpha Buyer', 'Beta Buyer', 'Gamma Seller']) {
    const [f, l] = n.split(' ');
    await api(page, 'POST', '/contacts', { firstName: f, lastName: l });
  }
  await page.goto('/contacts');
  const bar = page.getByRole('toolbar', { name: 'Saved views' });
  await expect(bar.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  await expect(bar.getByRole('button', { name: 'Save view' })).toHaveCount(0); // nothing to save yet

  await page.getByRole('textbox', { name: 'Search' }).fill('buyer');
  await expect(page.getByText('2 total')).toBeVisible();
  await bar.getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Buyers');
  await page.getByRole('dialog').getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByText('View saved')).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Buyers', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Back to everything, then one click restores the view.
  await bar.getByRole('button', { name: 'All' }).click();
  await expect(page.getByText('3 total')).toBeVisible();
  await bar.getByRole('button', { name: 'Buyers', exact: true }).click();
  await expect(page.getByText('2 total')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search' })).toHaveValue('buyer');

  // It survives a reload (stored on the server).
  await page.reload();
  await expect(bar.getByRole('button', { name: 'Buyers', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await bar.getByRole('button', { name: 'Options for Buyers' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Buyers only');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(bar.getByRole('button', { name: 'Buyers only', exact: true })).toBeVisible();

  await bar.getByRole('button', { name: 'Options for Buyers only' }).click();
  await page.getByRole('menuitem', { name: 'Delete view' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete view' }).click();
  await expect(bar.getByRole('button', { name: 'Buyers only', exact: true })).toHaveCount(0);
  await expect(page.getByText('3 total')).toBeVisible();
});

test('column picker: hide columns, kept in the URL and in a saved view; back to the usual ones', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/contacts', { firstName: 'Ada', lastName: 'Lovelace', jobTitle: 'Engineer' });
  await page.goto('/contacts');
  const headers = page.locator('thead th');
  const hide = 'Email';
  await page.getByRole('button', { name: /^Columns/ }).click();
  await page.getByRole('checkbox', { name: hide }).click();
  await expect(page.getByRole('checkbox', { name: hide })).not.toBeChecked();
  await expect(headers.filter({ hasText: hide })).toHaveCount(0);
  await expect(page).toHaveURL(/cols=/);
  // The name column can't be hidden.
  await expect(page.getByRole('checkbox', { name: 'Name', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  const bar = page.getByRole('toolbar', { name: 'Saved views' });
  await bar.getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Slim');
  await page.getByRole('dialog').getByRole('button', { name: 'Save view' }).click();
  await expect(page.getByText('View saved')).toBeVisible();
  await bar.getByRole('button', { name: 'All' }).click();
  await expect(headers.filter({ hasText: hide })).toHaveCount(1);
  await bar.getByRole('button', { name: 'Slim', exact: true }).click();
  await expect(headers.filter({ hasText: hide })).toHaveCount(0);

  await page.getByRole('button', { name: /^Columns/ }).click();
  await page.getByRole('button', { name: 'Usual columns' }).click();
  await expect(headers.filter({ hasText: hide })).toHaveCount(1);
  await expect(page).not.toHaveURL(/cols=/);
});

const save = async (page: Page, name: string) => {
  const bar = page.getByRole('toolbar', { name: 'Saved views' });
  await bar.getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save view' }).click();
  await expect(bar.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return bar;
};

test('products, invoices and activities: views remember the filters and the open tab', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/products', { name: 'Robot arm', unitPrice: '900' });
  await api(page, 'POST', '/products', { name: 'Gripper', unitPrice: '50' });
  await page.goto('/products?q=robot');
  await expect(page.getByText('Gripper')).toHaveCount(0);
  let bar = await save(page, 'Robots');
  await bar.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.getByText('Gripper')).toBeVisible();
  await bar.getByRole('button', { name: 'Robots', exact: true }).click();
  await expect(page.getByText('Gripper')).toHaveCount(0);

  await page.goto('/documents');
  await page.getByRole('tab', { name: 'Overdue', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search' }).fill('acme');
  await expect(page).toHaveURL(/q=acme/);
  bar = await save(page, 'Late: Acme');
  await bar.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await bar.getByRole('button', { name: 'Late: Acme', exact: true }).click();
  await expect(page).toHaveURL(/view=overdue/);
  await expect(page.getByRole('textbox', { name: 'Search' })).toHaveValue('acme');

  // Activities open the tab that has something to do. Which one that was isn't in the address, but the view keeps it.
  await api(page, 'POST', '/activities', { kind: 'call', subject: 'Call Dara', dueAt: new Date(Date.now() + 3 * 864e5).toISOString() });
  await api(page, 'POST', '/activities', { kind: 'task', subject: 'Send samples', dueAt: new Date(Date.now() + 3 * 864e5).toISOString() });
  await page.goto('/activities');
  const open = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
  await expect(open('Upcoming')).toHaveAttribute('aria-selected', 'true');
  bar = page.getByRole('toolbar', { name: 'Saved views' });
  await open('Done').click(); // another tab isn't a filter to save
  await expect(bar.getByRole('button', { name: 'My activities' })).toHaveAttribute('aria-pressed', 'true');
  await expect(bar.getByRole('button', { name: 'Save view' })).toHaveCount(0);
  await page.goto('/activities');
  await page.getByLabel('Type').selectOption('call');
  await expect(page.getByText('Send samples')).toHaveCount(0);
  await save(page, 'Next calls');
  await bar.getByRole('button', { name: 'My activities', exact: true }).click(); // the same tab without the filter
  await expect(page.getByText('Send samples')).toBeVisible();
  await open('Done').click();
  await bar.getByRole('button', { name: 'Next calls', exact: true }).click();
  await expect(open('Upcoming')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Call Dara')).toBeVisible();
  await expect(page.getByText('Send samples')).toHaveCount(0);
});
