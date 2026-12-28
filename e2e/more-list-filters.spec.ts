import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const look = async (page: Page, name: string) => {
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 });
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
    if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` }); }
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${name} ${scheme} ${width}`).toEqual([]);
  }
};

test('the Filter button on products, invoices and activities; nothing found says so and offers a way back', async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const add = page.getByRole('button', { name: 'Filter', exact: true });
  const dialog = page.getByRole('dialog');
  const rows = page.locator('tbody tr');
  const filter = async (field: string, fill: () => Promise<void>) => {
    await add.click();
    await dialog.getByLabel('Field', { exact: true }).selectOption({ label: field });
    await fill();
    await dialog.getByRole('button', { name: 'Add filter' }).click();
    await expect(dialog).toHaveCount(0);
  };

  // Products: by category, and by price.
  const cat = await api(page, 'POST', '/product-categories', { name: 'Robot arms' });
  for (const [name, unitPrice, categoryId] of [['X1', '100', cat.id], ['X2', '2500', cat.id], ['Hour of work', '40', null]]) await api(page, 'POST', '/products', { name, unitPrice, categoryId });
  await page.goto('/products');
  await expect(rows).toHaveCount(3);
  await filter('Category', () => dialog.getByLabel('Robot arms').check());
  await expect(rows).toHaveCount(2);
  await filter('Price', () => dialog.getByLabel('Value').fill('1000'));
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Change filter: Category is Robot arms' })).toBeVisible();
  await look(page, 'products-filtered');
  await page.getByLabel('Search', { exact: true }).fill('nothing like this');
  await expect(page.getByRole('heading', { name: 'No products match your search and filters' })).toBeVisible();
  await look(page, 'products-none');
  await page.getByRole('button', { name: 'Clear search and filters' }).click();
  await expect(rows).toHaveCount(3);
  await expect(page.getByLabel('Search', { exact: true })).toHaveValue('');

  // Quotes & invoices: what is still owed, and never emailed; also inside a tab.
  for (const [title, price] of [['Pepper farm', '1000'], ['Rice mill', '50']]) {
    const deal = await api(page, 'POST', '/deals', { title });
    await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Item', unitPrice: price, quantity: 1, unit: 'pcs' }] });
    for (const kind of ['quote', 'invoice']) await api(page, 'POST', `/documents/${(await api(page, 'POST', `/deals/${deal.id}/documents`, { kind })).id}/status`, { status: 'sent' });
  }
  await page.goto('/documents');
  await expect(rows).toHaveCount(4);
  await filter('Balance due', () => dialog.getByLabel('Value').fill('60'));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Pepper farm');
  await look(page, 'documents-filtered');
  await page.getByRole('button', { name: 'Remove filter: Balance due is at least 60' }).click();
  await filter('Last emailed', () => dialog.getByLabel('Condition').selectOption({ label: 'is empty' }).then(() => undefined));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('tab', { name: 'Quotes' }).or(page.getByRole('radio', { name: 'Quotes' })).or(page.getByRole('button', { name: 'Quotes', exact: true })).first().click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Change filter: Last emailed is empty' })).toBeVisible();

  // Activities: inside the tab that is open.
  for (const [subject, kind, priority] of [['Call Sok', 'call', 'high'], ['Write the quote', 'task', 'normal']]) await api(page, 'POST', '/activities', { subject, kind, priority, dueAt: '2035-03-10T09:00:00.000Z' });
  await page.goto('/activities?bucket=upcoming');
  await expect(page.getByText('Write the quote')).toBeVisible();
  await filter('Priority', () => dialog.getByLabel('High').check());
  await expect(page.getByText('Write the quote')).toHaveCount(0);
  await expect(page.getByText('Call Sok')).toBeVisible();
  await look(page, 'activities-filtered');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('tab', { name: 'No date' }).click();
  await expect(page.getByRole('heading', { name: 'No activities match your search and filters' })).toBeVisible();
});
