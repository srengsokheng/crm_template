import { expect, test } from '@playwright/test';
import { api, meta, signUp, uniq } from './helpers.ts';

const bar = (page: import('@playwright/test').Page) => page.getByRole('toolbar', { name: 'Saved views' });

test('deals: list or board and the columns stay as chosen; custom fields and “In stage” can be columns', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Delivery area', type: 'text' });
  const field = (await meta(page)).fields.find((x: { label: string }) => x.label === 'Delivery area').key;
  await api(page, 'POST', '/deals', { title: 'Two lamps', custom: { [field]: 'Toul Kork' } });
  await page.goto('/deals');
  await page.getByRole('tab', { name: 'List' }).click();
  const headers = page.locator('thead th');
  await expect(headers.filter({ hasText: 'Delivery area' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Columns/ }).click();
  for (const name of ['Delivery area', 'In stage']) await page.getByRole('checkbox', { name }).check();
  await page.getByRole('checkbox', { name: 'Owner' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('cell', { name: 'Toul Kork' })).toBeVisible();

  // Away and back through the menu: the same list with the same columns.
  await page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await expect(page).toHaveURL(/contacts/);
  await page.getByRole('link', { name: 'Deals', exact: true }).click();
  await expect(page).toHaveURL(/\/deals$/);
  await expect(page.getByRole('cell', { name: 'Toul Kork' })).toBeVisible();
  await expect(headers.filter({ hasText: 'Owner' })).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Two lamps' })).toContainText('Today'); // in its stage since today

  // “All” clears filters; it is still the list.
  await page.getByLabel('Status').selectOption('open');
  await expect(page).toHaveURL(/status=open/);
  await bar(page).getByRole('button', { name: 'All' }).click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(page.getByRole('cell', { name: 'Toul Kork' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
});

test('a view saved from the board opens the board, also for somebody who uses the list', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/deals', { title: 'Two lamps' });
  // As views were saved before: nothing about the layout means the board.
  await api(page, 'POST', '/views', { entityType: 'deal', name: 'Mine', query: { ownerId: 'me' } });
  await page.goto('/deals?view=list');
  await page.evaluate(() => localStorage.setItem('layout-deal', '"list"'));
  await page.goto('/deals');
  await expect(page.getByRole('table')).toBeVisible();
  await bar(page).getByRole('button', { name: 'Mine', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Two lamps' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'Mine', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('lost deals say why: in the list and as a report', async ({ page }) => {
  await signUp(page);
  const m = await meta(page);
  const reason = m.dictionaries.find((d: { kind: string }) => d.kind === 'lost_reason');
  for (const title of ['Two lamps', 'A fan']) {
    const d = await api(page, 'POST', '/deals', { title, amount: '80' });
    await api(page, 'POST', `/deals/${d.id}/close`, { outcome: 'lost', lostReasonId: title === 'A fan' ? null : reason.id });
  }
  await page.goto('/deals?view=list&status=lost');
  await expect(page.getByRole('cell', { name: reason.label })).toBeVisible();
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Lost reasons' }).click();
  await expect(page.getByRole('row').filter({ hasText: reason.label })).toContainText('50%');
  await expect(page.getByRole('row').filter({ hasText: 'No reason given' })).toContainText('$80');
});

test('calendar: everyone’s with names, or one colleague’s', async ({ page, browser, baseURL }) => {
  await signUp(page);
  const roles = (await api(page, 'GET', '/roles')).data;
  const inv = await api(page, 'POST', '/users/invite', { email: `${uniq('rita')}@example.com`, name: 'Rita Rep', roleId: roles.find((r: { name: string }) => r.name === 'Sales rep').id });
  const other = await browser.newContext();
  await other.request.post(`${baseURL}/api/v1/auth/accept-invite`, { data: { token: inv.inviteUrl.split('/invite/')[1], name: 'Rita Rep', password: 'password123' }, headers: { 'x-requested-with': 'crm' } });
  await other.close();
  const rita = (await meta(page)).users.find((u: { name: string }) => u.name === 'Rita Rep').id;
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  await api(page, 'POST', '/activities', { kind: 'task', subject: 'Measure the room', dueAt: noon.toISOString(), assigneeId: rita });
  await api(page, 'POST', '/activities', { kind: 'call', subject: 'Call Dara', dueAt: noon.toISOString() });
  await page.goto('/calendar');
  const item = (text: string) => page.locator('[data-item]').filter({ hasText: text });
  await expect(item('Call Dara')).toBeVisible();
  await expect(item('Measure the room')).toHaveCount(0);
  const whose = page.getByLabel('Whose calendar');
  await whose.selectOption('Everyone');
  await expect(item('Measure the room').getByTitle('Rita Rep', { exact: true })).toBeVisible();
  await expect(item('Call Dara').getByTitle('Ada Admin', { exact: true })).toBeVisible();
  await whose.selectOption('Rita Rep');
  await expect(item('Measure the room')).toBeVisible();
  await expect(item('Call Dara')).toHaveCount(0);
  await page.reload();
  await expect(whose).toHaveValue(String(rita));
});
