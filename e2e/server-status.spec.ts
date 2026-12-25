import { expect, test } from '@playwright/test';
import { signUp } from './helpers.ts';

// The server's state belongs to its first workspace; here the answers are given, the real ones are in monitor.test.ts.
test('settings show how the server is doing, and a lost channel notification opens the channels', async ({ page }) => {
  await signUp(page);
  const now = new Date().toISOString();
  let answer: Record<string, unknown> = { shown: true, startedAt: now, workerAt: now, disk: { free: 60 * 1024 ** 3, total: 100 * 1024 ** 3 }, errors: { day: 0, last: [] }, problems: [] };
  await page.route('**/api/v1/settings/backups', (r) => r.fulfill({ json: { shown: false } }));
  await page.route('**/api/v1/settings/server', (r) => r.fulfill({ json: answer }));
  await page.goto('/settings/workspace');
  await expect(page.getByRole('heading', { name: 'Server', exact: true })).toBeVisible();
  await expect(page.getByText('Working', { exact: true })).toBeVisible();
  await expect(page.getByText(/Free disk space: 60\.0 GB of 100\.0 GB\./)).toBeVisible();

  answer = { ...answer, errors: { day: 1, last: [{ at: now, place: 'POST /api/v1/deals', reference: 'a1b2c3d4' }] },
    problems: [{ key: 'disk', title: 'The server’s disk is almost full', text: '0.5 GB of 100.0 GB is left.' }] };
  await page.reload();
  await expect(page.getByText('Needs attention', { exact: true })).toBeVisible();
  await expect(page.getByText('0.5 GB of 100.0 GB is left.')).toBeVisible();
  await expect(page.getByText(/POST \/api\/v1\/deals \(code a1b2c3d4\)/)).toBeVisible();

  answer = { shown: false };
  await page.route('**/api/v1/notifications*', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ json: { data: [{ id: 1, kind: 'channel', title: '“Shop bot” is disconnected', body: 'Telegram no longer accepts this bot token.', entityType: 'channel', entityId: 5, readAt: null, createdAt: now }], unread: 1 } })
    : r.fulfill({ json: { ok: true } })));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'File storage' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Server', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('button', { name: /Shop bot.*disconnected/ }).click();
  await expect(page).toHaveURL(/\/settings\/channels$/);
});
