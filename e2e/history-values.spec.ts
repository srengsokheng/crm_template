import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('history says what a value was and is now; long texts open; settings are in the audit log', async ({ page }) => {
  await signUp(page);
  const acme = await api(page, 'POST', '/companies', { name: 'Acme' }), beta = await api(page, 'POST', '/companies', { name: 'Beta' });
  const long = 'They want the counter on the left side, the shelves in white and the freezer near the door. ';
  const deal = await api(page, 'POST', '/deals', { title: 'Fit-out', amount: '300', companyId: acme.id, description: `Old: ${long}` });
  await api(page, 'PATCH', `/deals/${deal.id}`, { amount: '500', companyId: beta.id, description: `New: ${long}${long}` });

  await page.goto(`/deals/${deal.id}`);
  const entry = page.getByRole('listitem').filter({ hasText: 'Amount: $300 → $500' });
  await expect(entry).toContainText('Company: Acme → Beta');
  await expect(entry).toContainText('Description: Old: They want');
  await expect(entry).not.toContainText('near the door');
  await entry.getByRole('button', { name: 'Show all' }).click();
  await expect(entry).toContainText('near the door');
  await expect(entry.getByRole('button', { name: 'Show less' })).toBeVisible();

  const meta = await api(page, 'GET', '/meta');
  const stage = meta.pipelines.find((p: { entityType: string }) => p.entityType === 'deal').stages[1];
  await api(page, 'PATCH', `/stages/${stage.id}`, { name: 'Site visit' });
  await page.goto('/settings/audit-log');
  await page.getByRole('combobox', { name: 'Type' }).selectOption('settings');
  const row = page.getByRole('row').filter({ hasText: `Name: ${stage.name} → Site visit` });
  await expect(row).toContainText('in Sales pipeline');
  await row.getByRole('link', { name: 'Site visit' }).click();
  await expect(page).toHaveURL(/\/settings\/pipelines$/);
});
