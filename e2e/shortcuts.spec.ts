import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const look = async (page: Page, name: string, sizes: readonly (readonly ['light' | 'dark', number])[] = [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]]) => {
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 }); // a fading message has no fixed contrast
  for (const [scheme, width] of sizes) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
    if (process.env.SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/${name}-${scheme}-${width}.png` }); }
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${name} ${scheme} ${width}`).toEqual([]);
  }
};

test('N, E and / work on lists and records, stay quiet while typing, and can be turned off', async ({ page }) => {
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const c = await api(page, 'POST', '/contacts', { firstName: 'Bopha', lastName: 'Chan' });
  const dialog = page.getByRole('dialog');

  // A list: N makes a record of that list, / goes to its search box.
  await page.goto('/contacts');
  await expect(page.getByText('Bopha Chan')).toBeVisible();
  await page.keyboard.press('/');
  const search = page.getByRole('textbox', { name: 'Search' });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await page.keyboard.type('nne/'); // typing is typing
  await expect(search).toHaveValue('nne/');
  await expect(dialog).toHaveCount(0);
  await search.fill('');
  await search.blur();
  await page.keyboard.press('n');
  await expect(dialog.getByRole('heading', { name: 'New contact' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // A record: E edits it. With a keyboard set to Khmer the same key types ី there.
  await page.goto(`/contacts/${c.id}`);
  await expect(page.getByRole('heading', { name: 'Bopha Chan' })).toBeVisible();
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ែ', code: 'KeyE', bubbles: true, cancelable: true })));
  await expect(dialog.getByRole('heading', { name: 'Edit contact' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('Control+e'); // the browser's own shortcuts are left alone
  await expect(dialog).toHaveCount(0);

  // Elsewhere: N opens the New menu, / the search over everything.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('n');
  await expect(page.getByRole('menuitem', { name: 'Contact' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.keyboard.press('/');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');

  // Off: the keys do nothing, Ctrl+K still searches.
  await page.goto('/settings/account');
  await page.getByRole('switch', { name: /Single-key shortcuts/ }).click();
  await look(page, 'shortcuts', [['light', 1440], ['dark', 390]]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/contacts');
  await expect(page.getByText('Bopha Chan')).toBeVisible();
  await page.keyboard.press('n');
  await page.keyboard.press('/');
  await expect(dialog).toHaveCount(0);
  await expect(search).not.toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeVisible();
});

test('a phone shows a record’s details or its history; a wide screen shows both', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const c = await api(page, 'POST', '/companies', { name: 'Kampot Pepper' });
  await api(page, 'POST', '/notes', { entityType: 'company', entityId: c.id, body: 'Wants a price list' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/companies/${c.id}`);
  const history = page.getByRole('heading', { name: 'History' });
  await expect(page.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
  await expect(history).toBeHidden();
  await page.getByRole('tab', { name: 'Next steps & history' }).click();
  await expect(page.getByText('Wants a price list')).toBeVisible();
  expect((await history.boundingBox())!.height, 'the title is on one line').toBeLessThan(24);
  await page.getByLabel('Show in the history').selectOption({ label: 'Activities' });
  await expect(page.getByText('No finished activities yet.')).toBeVisible();
  await page.getByLabel('Show in the history').selectOption({ label: 'All' });
  await page.reload();
  await expect(page.getByText('Wants a price list')).toBeVisible();
  await look(page, 'record-history');
  await expect(page.getByRole('tab', { name: 'Next steps & history' })).toBeHidden();
  await expect(history).toBeVisible();
  await expect(page.getByText('Industry', { exact: true })).toBeVisible(); // the details are next to it
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: 'Details' }).click();
  await look(page, 'record-details', [['light', 390], ['dark', 390], ['light', 834]]);
});

test('see who has a role and copy it', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const roles = (await api(page, 'GET', '/roles')).data;
  await api(page, 'POST', '/users/invite', { email: `dara-${Date.now()}@example.com`, name: 'Dara Sok', roleId: roles.find((r: any) => r.name === 'Sales rep').id });
  await page.goto('/settings/roles');
  await expect(page.getByText('Who has it:')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Copy the role/ })).toHaveCount(0); // Admin
  await page.getByRole('button', { name: /^Sales rep/ }).click();
  await expect(page.getByText('Dara Sok (invited)')).toBeVisible();
  const scope = page.getByRole('combobox', { name: 'Deals view' });
  const before = await scope.inputValue();
  await look(page, 'roles');
  await page.getByRole('button', { name: 'Copy the role Sales rep' }).click();
  await expect(page.getByLabel('Role name')).toHaveValue('Sales rep (copy)');
  await expect(page.getByText('nobody yet.')).toBeVisible();
  await expect(scope).toHaveValue(before);
  await page.getByLabel('Role name').fill('Trainee');
  await page.getByRole('button', { name: 'Save role' }).click();
  await expect(page.getByRole('button', { name: /^Trainee/ })).toBeVisible();
});
