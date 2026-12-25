import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('working hours in workspace settings and a "field changes" rule that runs', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/workspace');
  await page.getByLabel('Time zone').selectOption('Asia/Phnom_Penh');
  await page.getByRole('group', { name: 'Working days' }).getByRole('button', { name: 'Sat' }).click();
  await page.getByLabel('Day starts').fill('08:00');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Workspace saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Time zone')).toHaveValue('Asia/Phnom_Penh');
  await expect(page.getByRole('group', { name: 'Working days' }).getByRole('button', { name: 'Sat' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Day starts')).toHaveValue('08:00');

  await page.goto('/settings/automation');
  const card = page.locator('section', { hasText: 'When a field of a deal changes' });
  await card.getByRole('button', { name: 'Add rule' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByLabel('Field', { exact: true }).selectOption('amount');
  await drawer.getByLabel('Then').selectOption('add_note');
  await drawer.getByLabel('Note', { exact: true }).fill('Amount changed to {{amount}}');
  await drawer.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByText('Rule saved')).toBeVisible();
  await expect(card.getByText(/Amount changes: immediately/i)).toBeVisible();

  // The rule really runs (the e2e server processes jobs inline).
  const d = await api(page, 'POST', '/deals', { title: 'Field rule deal', amount: '100' });
  await api(page, 'PATCH', `/deals/${d.id}`, { amount: '999' });
  // The background worker adds the note a moment later; the page doesn't poll, so reload until it shows.
  await expect(async () => {
    await page.goto(`/deals/${d.id}`);
    await expect(page.getByText('Amount changed to USD 999')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});

test('a rule is made by choosing values, reads back in words, runs, and asks before it is deleted', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Segment', type: 'select', options: [{ id: 'ent', label: 'Enterprise' }, { id: 'smb', label: 'Small' }] });
  await page.goto('/settings/automation');
  const card = page.locator('section', { hasText: 'When a deal is created' });
  await card.getByRole('button', { name: 'Add rule' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByLabel('Condition field').selectOption('Segment');
  await expect(drawer.getByLabel('Operator').locator('option')).toHaveText(['is', 'is not', 'is empty', 'is set']); // no "more than" for a choice
  await drawer.getByLabel('Then').selectOption('Update a field');
  await drawer.getByLabel('Field', { exact: true }).selectOption('Visibility');
  await drawer.getByLabel('New value').selectOption('Private');
  await drawer.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByText('Enter the value the condition compares with')).toBeVisible();
  await drawer.getByLabel('Value', { exact: true }).selectOption('Enterprise');
  await drawer.getByRole('button', { name: 'Save rule' }).click();
  await expect(card.getByText('(if Segment is Enterprise)')).toBeVisible();
  await expect(card.getByText('set Visibility to “Private”')).toBeVisible();

  const [match, other] = [await api(page, 'POST', '/deals', { title: 'Big', custom: { segment: 'ent' } }), await api(page, 'POST', '/deals', { title: 'Little', custom: { segment: 'smb' } })];
  await expect.poll(async () => (await api(page, 'GET', `/deals/${match.id}`)).visibility, { timeout: 20_000 }).toBe('private');
  expect((await api(page, 'GET', `/deals/${other.id}`)).visibility).toBe('shared');

  await card.getByRole('button', { name: 'Delete rule' }).click();
  const ask = page.getByRole('dialog', { name: 'Delete this rule?' });
  await expect(ask).toContainText('It will no longer set Visibility to “Private”.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(card.getByText('(if Segment is Enterprise)')).toBeVisible();
  await card.getByRole('button', { name: 'Delete rule' }).click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(card.getByText('No rules.')).toBeVisible();
});
