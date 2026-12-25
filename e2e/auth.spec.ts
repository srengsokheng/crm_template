import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('sign up, sign out, sign in, and protected routes', async ({ page }) => {
  const email = await signUp(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/deals');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('incorrect');
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Back on the page that asked to sign in.
  await expect(page).toHaveURL(/\/deals$/);
  await expect(page.getByRole('heading', { name: 'Deals', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle('Deals · Acme CRM');
});

test('a session that ended sends you to sign in, and back to where you were', async ({ page }) => {
  const email = await signUp(page);
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Grace', lastName: 'Hopper' });
  await page.goto(`/contacts/${contact.id}`);
  await expect(page).toHaveTitle('Grace Hopper · Acme CRM');
  await page.context().clearCookies();
  await page.getByRole('link', { name: 'Companies' }).first().click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/companies$/);
});

test('losing the connection says so', async ({ page }) => {
  await signUp(page);
  await expect(page.getByRole('heading', { name: /Ada/ })).toBeVisible();
  await page.route('**/api/v1/companies?**', (r) => r.abort());
  await page.getByRole('link', { name: 'Companies' }).first().click();
  await expect(page.getByText('Can’t reach the server', { exact: false }).first()).toBeVisible({ timeout: 15_000 });
});

test('sign-up validation shows field errors', async ({ page }) => {
  await page.goto('/signup');
  await page.getByLabel('Work email').fill('not-an-email');
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByText('At least 8 characters', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Invalid email address')).toBeVisible();
});
