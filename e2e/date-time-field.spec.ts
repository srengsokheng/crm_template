import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test.use({ timezoneId: 'Asia/Phnom_Penh' });

test('a date and time field shows and keeps the time on the person’s own clock', async ({ page }) => {
  await signUp(page);
  const field = await api(page, 'POST', '/fields', { entityType: 'contact', label: 'Site visit', type: 'datetime' });
  const { id } = await api(page, 'POST', '/contacts', { firstName: 'Dara', custom: { [field.key]: '2035-03-01T01:30:00.000Z' } });
  await page.goto(`/contacts/${id}`);
  await expect(page.getByText('3/1/2035, 8:30:00 AM')).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const input = page.getByRole('dialog').getByLabel('Site visit');
  await expect(input).toHaveValue('2035-03-01T08:30');

  await input.fill('2035-03-02T14:15');
  await expect(input).toHaveValue('2035-03-02T14:15'); // it used to jump back seven hours
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('3/2/2035, 2:15:00 PM', { exact: true })).toBeVisible();
  await expect(page.getByText('Site visit: 3/1/2035, 8:30:00 AM → 3/2/2035, 2:15:00 PM')).toBeVisible(); // the history, on the same clock
  expect((await api(page, 'GET', `/contacts/${id}`)).custom[field.key]).toBe('2035-03-02T07:15:00.000Z');
});
