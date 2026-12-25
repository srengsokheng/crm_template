import { expect, test } from '@playwright/test';
import { signUp } from './helpers.ts';

// The server's backups belong to its first workspace; here the answers are given, the real ones are in backups.test.ts.
test('settings show how the backups go: working, failing with the reason, and nothing for other workspaces', async ({ page }) => {
  await signUp(page);
  const last = { name: '2026-12-25_190000', finishedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), dumpBytes: 14_680_064, files: 312, missingFiles: 0, kept: 19 };
  let answer: Record<string, unknown> = { shown: true, status: 'ok', last, error: null, copy: null, coversFiles: true };
  await page.route('**/api/v1/settings/server', (r) => r.fulfill({ json: { shown: false } }));
  await page.route('**/api/v1/settings/backups', (r) => r.fulfill({ json: answer }));

  await page.goto('/settings/workspace');
  await expect(page.getByText('Working', { exact: true })).toBeVisible();
  await expect(page.getByText(/database 14\.0 MB, 312 attachments\. It was restored once and every row compared\. 19 backups are kept\./)).toBeVisible();

  answer = { ...answer, status: 'late', error: 'Not enough disk space: 1.2GB free, 3.4GB needed.' };
  await page.reload();
  await expect(page.getByText('Not working', { exact: true })).toBeVisible();
  await expect(page.getByText(/everything entered since the last one is lost/)).toBeVisible();
  await expect(page.getByText('Not enough disk space: 1.2GB free, 3.4GB needed.')).toBeVisible();

  answer = { ...answer, status: 'not_copied', error: null, copy: { lastAt: new Date(Date.now() - 50 * 3_600_000).toISOString(), error: 'The cloud storage refuses the key.', late: true } };
  await page.reload();
  await expect(page.getByText('Not copied', { exact: true })).toBeVisible();
  await expect(page.getByText(/Last encrypted copy in the cloud storage: .* \(2 days ago\)/)).toBeVisible();
  await expect(page.getByText('The newest backup could not be copied there: The cloud storage refuses the key.')).toBeVisible();

  answer = { shown: false };
  await page.reload();
  await expect(page.getByRole('heading', { name: 'File storage' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Backups', exact: true })).toHaveCount(0);
});
