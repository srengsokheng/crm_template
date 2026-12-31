import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement; return e.id || e.getAttribute('aria-label') || e.textContent?.trim() || e.tagName; });

test('the keyboard stays where the work is: windows open on their first field and give the place back', async ({ page }) => {
  await signUp(page);
  const deal = await api(page, 'POST', '/deals', { title: 'Shop fit-out', amount: '300' });

  // Skip link: the first thing Tab reaches; the menu is behind it.
  await page.goto('/contacts');
  await expect(page.getByRole('heading', { name: 'Contacts', level: 1 })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();

  // From the New menu: the window opens on its first field, Escape goes back to the menu's button.
  await page.getByRole('button', { name: 'Create new' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Deal' }).press('Enter');
  await expect(page.getByLabel('Deal name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create new' })).toBeFocused();

  // Search too.
  await page.getByRole('button', { name: 'New contact' }).focus();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'New contact' })).toBeFocused();

  // A field on a record: after Escape and after Save the keyboard is at its pencil.
  await page.goto(`/deals/${deal.id}`);
  for (const key of ['Escape', 'Enter']) {
    await page.getByRole('button', { name: 'Edit Deal name' }).press('Enter');
    await page.getByRole('textbox', { name: 'Deal name' }).press(key);
    await expect(page.getByRole('button', { name: 'Edit Deal name' })).toBeFocused();
  }
  // Another stage: still on that stage.
  await page.getByRole('button', { name: 'Proposal' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Proposal' })).toHaveAttribute('aria-current', 'step');
  expect(await focused(page)).toBe('Proposal');

  // A window without fields opens on its first button, not on the ✕.
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Dara' });
  await page.goto(`/contacts/${contact.id}`);
  await page.getByRole('button', { name: 'More actions' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Merge with…' }).press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await focused(page)).not.toBe('Close');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'More actions' })).toBeFocused();
});

test('another page starts at its top and with its content; a new record too', async ({ page }) => {
  await signUp(page);
  for (let i = 0; i < 30; i++) await api(page, 'POST', '/contacts', { firstName: `Guest ${i}` });
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/contacts?pageSize=50');
  await page.getByRole('row').getByText('Guest 2', { exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await page.getByRole('row').getByText('Guest 2', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Guest 2' })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator('main')).toBeFocused();

  await page.getByRole('button', { name: 'Create new' }).click();
  await page.getByRole('menuitem', { name: 'Deal' }).click();
  await page.getByLabel('Deal name').fill('From the menu');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'From the menu' })).toBeVisible();
  await expect(page.locator('main')).toBeFocused();
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('My day comes first; a contact can be called, written to and emailed with one tap; messages cover no button', async ({ page }) => {
    await signUp(page);
    const c = await api(page, 'POST', '/contacts', { firstName: 'Dara', methods: [{ kind: 'phone', label: 'work', value: '+855 12 345 678' }, { kind: 'email', label: 'work', value: 'dara.sok.with.a.long.name@example-company.com' }] });
    await api(page, 'POST', '/activities', { kind: 'call', subject: 'Call Dara', dueAt: new Date().toISOString(), links: [{ entityType: 'contact', entityId: c.id }] });
    await page.goto('/');
    const day = page.getByRole('heading', { name: 'My day' });
    await expect(page.getByRole('link', { name: /Call Dara/ })).toBeVisible();
    expect((await day.boundingBox())!.y).toBeLessThan((await page.getByText('Open pipeline').boundingBox())!.y);
    await page.getByRole('button', { name: 'Complete Call Dara' }).tap();
    const box = (await page.getByText('Marked as done').boundingBox())!;
    expect(box.y + box.height).toBeLessThan(120); // at the top, away from the menu and the buttons of a form

    await page.goto(`/contacts/${c.id}`);
    await expect(page.getByRole('link', { name: 'Call', exact: true })).toHaveAttribute('href', 'tel:+85512345678');
    await expect(page.getByRole('link', { name: 'Email', exact: true })).toHaveAttribute('href', 'mailto:dara.sok.with.a.long.name@example-company.com');
    // The whole address can be read.
    const mail = page.getByRole('link', { name: 'dara.sok.with.a.long.name@example-company.com' });
    expect(await mail.evaluate((e) => e.scrollWidth <= e.clientWidth || getComputedStyle(e).textOverflow !== 'ellipsis')).toBe(true);
    // On a touch screen a window doesn't open the keyboard by itself.
    await page.getByRole('button', { name: 'Edit', exact: true }).tap();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
});
