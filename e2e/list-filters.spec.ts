import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const look = async (page: Page, name: string) => {
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 }); // a fading message has no fixed contrast
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
    if (process.env.SHOTS) await page.waitForTimeout(300);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` });
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${name} ${scheme} ${width}`).toEqual([]);
  }
};

test('filter deals by any field, keep it as a view, on the board and in the export', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const region = await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Region', type: 'select', options: [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }, { id: 'coast', label: 'Coast' }] });
  for (const [title, amount, where] of [['Pepper farm', '1500', 'coast'], ['Rice mill', '9000', 'north'], ['Salt works', '400', 'coast']]) {
    await api(page, 'POST', '/deals', { title, amount, custom: { [region.key]: where } });
  }
  await page.goto('/deals?view=list');
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  const add = page.getByRole('button', { name: 'Filter', exact: true });
  const dialog = page.getByRole('dialog');

  await add.click();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Region' });
  await dialog.getByRole('button', { name: 'Add filter' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one');
  await dialog.getByLabel('Coast').check();
  await look(page, 'filter-dialog');
  await dialog.getByRole('button', { name: 'Add filter' }).click();
  await expect(rows).toHaveCount(2);

  await add.click();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Amount' });
  await dialog.getByLabel('Value').fill('lots');
  await dialog.getByLabel('Value').press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('Use a number like 1500');
  await dialog.getByLabel('Value').fill('1,000');
  await dialog.getByLabel('Value').press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Pepper farm');
  await expect(page.getByRole('button', { name: 'Change filter: Region is Coast' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change filter: Amount is at least 1,000' })).toBeVisible();
  await look(page, 'filter-list');

  // The export asks for the same records; the address keeps the filters after a reload and as a saved view.
  const href = await page.getByRole('link', { name: 'Export' }).getAttribute('href');
  const csv = await (await page.request.get(href!)).text();
  expect(csv).toContain('Pepper farm');
  expect(csv).not.toContain('Rice mill');
  await page.reload();
  await expect(rows).toHaveCount(1);
  const views = page.getByRole('toolbar', { name: 'Saved views' });
  await views.getByRole('button', { name: 'Save view' }).click();
  await dialog.getByLabel('Name').fill('Big on the coast');
  await dialog.getByRole('button', { name: 'Save view' }).click();
  await expect(views.getByRole('button', { name: 'Big on the coast', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // The board shows the same deals.
  await page.getByRole('tab', { name: 'Board' }).click();
  await expect(page.getByText('Pepper farm')).toBeVisible();
  await expect(page.getByText('Rice mill')).toHaveCount(0);
  await look(page, 'filter-board');
  await page.getByRole('tab', { name: 'List' }).click();

  // Change one, remove one, clear, and come back through the view.
  await page.getByRole('button', { name: /^Change filter: Region/ }).click();
  await dialog.getByLabel('North').check();
  await dialog.getByRole('button', { name: 'Save filter' }).click();
  await expect(page.getByRole('button', { name: 'Change filter: Region is Coast, North' })).toBeVisible();
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: /^Remove filter: Amount/ }).click();
  await expect(rows).toHaveCount(3);
  await expect(add).toBeFocused();
  await views.getByRole('button', { name: 'Big on the coast', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows).toHaveCount(3);

  // A field that is gone: the list says so, and the filter can be taken off.
  await page.goto('/deals?view=list&filter=custom.gone:has:x');
  await expect(page.getByText(/A filter uses a field that isn’t available any more/)).toBeVisible();
  await page.getByRole('button', { name: 'Remove filter: A field that isn’t available' }).click();
  await expect(rows).toHaveCount(3);
});

test('contacts, companies and leads have the same filter', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/contacts', { firstName: 'Bopha', address: { city: 'Kampot' } });
  await api(page, 'POST', '/contacts', { firstName: 'Dara', address: { city: 'Siem Reap' } });
  await api(page, 'POST', '/companies', { name: 'Kampot Pepper', address: { city: 'Kampot' } });
  await api(page, 'POST', '/companies', { name: 'Angkor Foods', address: { city: 'Siem Reap' } });
  await api(page, 'POST', '/leads', { title: 'Pepper order', address: { city: 'Kampot' } });
  await api(page, 'POST', '/leads', { title: 'Hotel order', address: { city: 'Siem Reap' } });
  for (const [path, hit, miss] of [['/contacts', 'Bopha', 'Dara'], ['/companies', 'Kampot Pepper', 'Angkor Foods'], ['/leads', 'Pepper order', 'Hotel order']]) {
    await page.goto(path);
    await expect(page.getByText(miss).first()).toBeVisible();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Field', { exact: true }).selectOption({ label: 'City' });
    await page.getByRole('dialog').getByLabel('Value').fill('kampot');
    await page.getByRole('dialog').getByRole('button', { name: 'Add filter' }).click();
    await expect(page.getByText(miss), path).toHaveCount(0);
    await expect(page.getByText(hit).first(), path).toBeVisible();
  }
});
