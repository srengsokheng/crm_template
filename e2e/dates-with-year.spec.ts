import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('dates outside this year say which year', async ({ page }) => {
  await signUp(page);
  const year = new Date().getFullYear();
  await page.clock.setFixedTime(new Date(`${year}-06-15T09:00:00`)); // the browser is never close to New Year
  const deal = await api(page, 'POST', '/deals', { title: 'Robots', amount: '1500' });
  const at = (y: number, day: string) => new Date(`${y}-${day}T09:00:00`).toISOString();
  for (const [subject, dueAt] of [['Renew the contract', at(year + 2, '03-05')], ['Send the price list', at(year, '07-01')], ['Call about 2020', at(year - 3, '02-04')]])
    await api(page, 'POST', '/activities', { kind: 'task', subject, dueAt, links: [{ entityType: 'deal', entityId: deal.id }] });

  await page.goto('/activities?bucket=all');
  const row = (subject: string) => page.getByRole('listitem').filter({ hasText: subject }).or(page.getByRole('row').filter({ hasText: subject })).first();
  await expect(row('Renew the contract')).toContainText(`Mar 5, ${year + 2}, 9:00 AM`);
  await expect(row('Send the price list')).toContainText('Jul 1, 9:00 AM');
  await expect(row('Call about 2020')).toContainText(`Feb 4, ${year - 3}, 9:00 AM`);

  await page.goto(`/deals/${deal.id}`);
  await expect(page.getByText(`Mar 5, ${year + 2}`, { exact: true }).first()).toBeVisible();

  // Around New Year the next weeks keep their weekday.
  await page.clock.setFixedTime(new Date(`${year + 2}-02-20T09:00:00`));
  await page.reload();
  const weekday = (y: number, day: string) => new Date(at(y, day)).toLocaleDateString('en-US', { weekday: 'short' });
  await expect(page.getByText(`${weekday(year + 2, '03-05')}, Mar 5`, { exact: true }).first()).toBeVisible();
  await page.clock.setFixedTime(new Date(`${year + 1}-12-28T09:00:00`));
  await api(page, 'POST', '/activities', { kind: 'task', subject: 'Wish them a good year', dueAt: at(year + 2, '01-02'), links: [{ entityType: 'deal', entityId: deal.id }] });
  await page.reload();
  await expect(page.getByText(`${weekday(year + 2, '01-02')}, Jan 2`, { exact: true })).toBeVisible();
});
