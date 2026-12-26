import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const pick = async (page: Page, ...names: string[]) => {
  for (const n of names) await page.locator('tbody tr').filter({ hasText: n }).getByLabel('Select row').check();
};

test('set one field on the selected records, empty it again, and see what the server refused', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { dictionaries } = await api(page, 'GET', '/meta');
  const industry = dictionaries.find((d: any) => d.kind === 'industry');
  const tier = await api(page, 'POST', '/fields', { entityType: 'company', label: 'Tier', type: 'select', options: [{ id: 'gold', label: 'Gold' }, { id: 'silver', label: 'Silver' }] });
  const vip = await api(page, 'POST', '/fields', { entityType: 'company', label: 'VIP', type: 'boolean' });
  const ids: number[] = [];
  for (const name of ['Angkor Foods', 'Bassac Trading', 'Kampot Pepper']) ids.push((await api(page, 'POST', '/companies', { name })).id);
  const company = (i: number) => api(page, 'GET', `/companies/${ids[i]}`);

  await page.goto('/companies');
  await pick(page, 'Angkor Foods', 'Bassac Trading');
  await page.getByRole('button', { name: 'Edit field' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit a field on 2 records' });
  await expect(dialog.getByRole('button', { name: 'Change 2 records' })).toBeDisabled();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Industry' });
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `at ${width}px`).toBe(true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bulk-${scheme}-${width}.png` });
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${scheme} ${width}`).toEqual([]);
  }
  await dialog.getByLabel('New value').selectOption({ label: industry.label });
  await dialog.getByRole('button', { name: 'Change 2 records' }).click();
  await expect(page.getByText('Industry updated on 2 records')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('2 selected')).toHaveCount(0);
  expect([(await company(0)).industryId, (await company(1)).industryId, (await company(2)).industryId]).toEqual([industry.id, industry.id, null]);

  // Custom fields: a choice, and "No" (which isn't the same as empty).
  const set = async (label: string, value: string, button: string) => {
    await pick(page, 'Angkor Foods', 'Bassac Trading');
    await page.getByRole('button', { name: 'Edit field' }).click();
    await dialog.getByLabel('Field', { exact: true }).selectOption({ label });
    await dialog.getByLabel(/^New value/).selectOption({ label: value });
    await dialog.getByRole('button', { name: button }).click();
  };
  await set('Tier', 'Gold', 'Change 2 records');
  await expect(page.getByText('Tier updated on 2 records')).toBeVisible();
  await set('VIP', 'No', 'Change 2 records');
  await expect(page.getByText('VIP updated on 2 records')).toBeVisible();
  const gold = tier.options.find((o: any) => o.label === 'Gold').id;
  expect((await company(0)).custom).toEqual({ [tier.key]: gold, [vip.key]: false });

  // Leaving the value empty empties the field, and says so first.
  await pick(page, 'Angkor Foods', 'Bassac Trading');
  await page.getByRole('button', { name: 'Edit field' }).click();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Tier' });
  await expect(dialog.getByText('Nothing chosen: this empties “Tier” on all of them.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Empty it on 2 records' }).click();
  await expect(page.getByText('Tier updated on 2 records').last()).toBeVisible();
  await expect.poll(async () => (await company(0)).custom).toEqual({ [vip.key]: false });

  // A field that must be filled can't be emptied; a record the server refuses is counted, the others are changed.
  await api(page, 'PATCH', `/fields/${tier.id}`, { required: 'always' });
  await api(page, 'PATCH', `/companies/${ids[2]}`, { custom: { [tier.key]: gold } });
  await page.reload();
  await pick(page, 'Angkor Foods', 'Kampot Pepper');
  await page.getByRole('button', { name: 'Edit field' }).click();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Tier' });
  await expect(dialog.getByRole('button', { name: 'Change 2 records' })).toBeDisabled();
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'VIP' });
  await dialog.getByLabel('New value').selectOption({ label: 'Yes' });
  await dialog.getByRole('button', { name: 'Change 2 records' }).click();
  await expect(page.getByText('1 of 2 failed: Please fill in: Tier')).toBeVisible();
  expect([(await company(0)).custom[vip.key], (await company(2)).custom[vip.key]]).toEqual([false, true]);
});

test('fields locked for a role are not offered', async ({ page, browser }) => {
  await signUp(page);
  const region = await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Region', type: 'text' });
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Channel', type: 'text' });
  const rep = (await api(page, 'GET', '/roles')).data.find((r: any) => r.name === 'Sales rep');
  await api(page, 'PATCH', `/roles/${rep.id}`, { fieldRules: { deal: { sourceId: 'readonly', ownerId: 'readonly', [`custom.${region.key}`]: 'readonly' } } });
  const inv = await api(page, 'POST', '/users/invite', { email: `rep${Date.now()}@example.com`, name: 'Rita Rep', roleId: rep.id });
  const ctx = await browser.newContext();
  const rp = await ctx.newPage();
  await rp.goto(new URL(inv.inviteUrl).pathname);
  await rp.getByLabel('Choose a password').fill('password123');
  await rp.getByRole('button', { name: 'Join workspace' }).click();
  await expect(rp.getByRole('heading', { name: /Rita/ })).toBeVisible();
  const deal = await api(rp, 'POST', '/deals', { title: 'Rice mill' });

  await rp.goto('/deals?view=list');
  await pick(rp, 'Rice mill');
  await expect(rp.getByRole('button', { name: 'Change owner' })).toHaveCount(0);
  await rp.getByRole('button', { name: 'Edit field' }).click();
  const dialog = rp.getByRole('dialog', { name: 'Edit a field on 1 record' });
  await expect(dialog.getByLabel('Field', { exact: true }).locator('option')).toHaveText(['Choose a field', 'Expected close', 'Deal type', 'Visibility', 'Channel']);
  await dialog.getByLabel('Field', { exact: true }).selectOption({ label: 'Expected close' });
  await dialog.getByLabel('New value').fill('2027-03-15');
  await dialog.getByRole('button', { name: 'Change 1 record' }).click();
  await expect(rp.getByText('Expected close updated on 1 record')).toBeVisible();
  expect((await api(rp, 'GET', `/deals/${deal.id}`)).expectedCloseDate).toBe('2027-03-15');
  await ctx.close();
});
