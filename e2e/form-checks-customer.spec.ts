import { expect, test, type Page } from '@playwright/test';
import { api, signUp, uniq } from './helpers.ts';

const bubble = (page: Page) => page.evaluate(() => document.querySelectorAll('form:not([novalidate]) :invalid').length);
async function bookingPage(page: Page, slug: string) {
  const { user } = await api(page, 'GET', '/auth/me');
  await api(page, 'POST', '/booking-pages', { title: 'Showroom visit', slug, hostIds: [user.id], durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 10 });
}

test('booking a time: mistakes are said in the customer’s language, next to the field', async ({ page, browser }) => {
  await signUp(page);
  await api(page, 'PATCH', '/workspace', { timezone: 'Asia/Phnom_Penh' });
  const slug = `visit-${uniq()}`.toLowerCase().slice(0, 40);
  await bookingPage(page, slug);
  const customer = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await customer.goto(`/book/${slug}`);
  await expect(customer.getByText('Times are in Phnom Penh time.')).toBeVisible();
  await customer.getByRole('button', { name: /^\d\d:\d\d$/ }).nth(2).click();
  const name = customer.getByLabel('Your name'), email = customer.getByLabel('Email'), phone = customer.getByLabel('Phone (optional)'), book = customer.getByRole('button', { name: /^Book / });
  await book.click({ delay: 120 });
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription('Enter your name');
  await expect(email).toHaveAccessibleDescription('Enter your email address');
  expect(await bubble(customer)).toBe(0); // no messages of the browser, in the browser's language
  await name.fill('Dara Sok');
  await email.fill('dara@');
  await phone.fill('abc');
  await customer.getByLabel('Anything we should know?').focus();
  await expect(email).toHaveAccessibleDescription('Enter an email address like name@example.com');
  await expect(phone).toHaveAccessibleDescription('Enter a phone number like 012 345 678');
  await phone.fill('12');
  await email.fill('dara@example.com');
  await book.click({ delay: 120 });
  await expect(phone).toBeFocused();
  await expect(phone).toHaveAccessibleDescription('Enter a phone number like 012 345 678');
  await expect(customer.getByRole('alert')).toHaveCount(1);
  await phone.fill('០១២ ៣៤៥ ៦៧៨'); // typed on a Khmer keyboard
  await book.click();
  await expect(customer.getByRole('heading', { name: 'You’re booked!' })).toBeVisible();
  await expect(customer.getByText('The email has a link to change or cancel your booking.')).toBeVisible();
  const contacts = await api(page, 'GET', '/contacts?q=Dara');
  const contact = await api(page, 'GET', `/contacts/${contacts.data[0].id}`);
  expect(contact.methods.map((m: { value: string }) => m.value)).toEqual(['dara@example.com', '012 345 678']);

  await api(page, 'PUT', '/settings/documents', { ...(await api(page, 'GET', '/settings/documents')), customerLanguage: 'km' });
  await customer.goto(`/book/${slug}`);
  await expect(customer.getByText('ម៉ោងទាំងនេះគិតតាមម៉ោង នៅភ្នំពេញ។')).toBeVisible();
  await customer.getByRole('button', { name: /^\d\d:\d\d$/ }).nth(4).click();
  await customer.getByRole('button', { name: /^កក់ / }).click();
  await expect(customer.getByRole('alert')).toHaveText(['សូមបញ្ចូលឈ្មោះរបស់អ្នក', 'សូមបញ្ចូលអ៊ីមែលរបស់អ្នក']);
  await customer.context().close();
});

test('accepting a quote: the button says what is missing instead of being grey', async ({ page, browser, baseURL }) => {
  await signUp(page);
  await api(page, 'PUT', '/settings/documents', { ...(await api(page, 'GET', '/settings/documents')), requireSignature: true });
  const deal = await api(page, 'POST', '/deals', { title: 'Hotel rooms', currency: 'USD' });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Cooler', unitPrice: '469', quantity: 2, unit: 'pcs' }] });
  const quote = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'quote' });
  const { customerUrl } = await api(page, 'POST', `/documents/${quote.id}/status`, { status: 'sent' });
  const customer = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await customer.goto(customerUrl.replace(/^https?:\/\/[^/]+/, baseURL!));
  // The title starts at the left edge on a phone, like everything else.
  const left = (l: ReturnType<Page['locator']>) => l.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.round(r.getBoundingClientRect().left); });
  expect(await left(customer.getByRole('heading', { level: 1 }))).toBeLessThanOrEqual(20);
  await customer.getByRole('button', { name: 'Accept quote' }).click();
  const form = customer.getByRole('dialog'), name = form.getByLabel('Your full name'), accept = form.getByRole('button', { name: 'Accept', exact: true });
  await accept.click();
  await expect(name).toBeFocused();
  await expect(form.getByRole('alert')).toHaveText(['Enter your name', 'Please sign in the box.']);
  await name.fill('Dara Sok');
  await page.waitForTimeout(100);
  await customer.keyboard.press('Enter'); // the "Go" key of a phone accepts nothing by itself
  await accept.click({ delay: 120 });
  await expect(form.getByRole('group', { name: 'Signature' })).toBeFocused();
  await expect(form.getByRole('group', { name: 'Signature' })).toHaveAccessibleDescription('Please sign in the box.');
  await expect(form.getByRole('alert')).toHaveCount(1);
  await customer.context().close();
});

test('booking page settings: every group says what is wrong', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/booking');
  await page.getByRole('button', { name: 'New booking page' }).first().click();
  const form = page.getByRole('dialog'), title = form.getByLabel('Title'), link = form.getByRole('textbox', { name: 'Link' }), create = form.getByRole('button', { name: 'Create' });
  await create.click();
  await expect(title).toBeFocused();
  await expect(title).toHaveAccessibleDescription('Required');
  await title.fill('Showroom visit');
  await expect(link).toHaveValue('showroom-visit');
  await expect(form.getByRole('alert')).toHaveCount(0); // the link got its value from the title
  await link.fill('a');
  await form.getByLabel('Until').fill('08:00');
  for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) await form.getByLabel(d, { exact: true }).uncheck();
  await form.getByLabel('Days ahead').fill('');
  await form.getByLabel('Ada Admin').uncheck();
  await create.click({ delay: 120 });
  await expect(link).toBeFocused();
  await expect(form.getByRole('alert')).toHaveText(['Use 3–40 letters, numbers and dashes', 'Pick who customers meet', 'Pick at least one day', 'Must be after the start', 'At least 1']);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await link.fill(`visit-${uniq()}`.toLowerCase().slice(0, 40));
  await form.getByLabel('Until').fill('16:00');
  await form.getByLabel('Mon', { exact: true }).check();
  await form.getByLabel('Days ahead').fill('14');
  await form.getByLabel('Ada Admin').check();
  await expect(form.getByRole('alert')).toHaveCount(0);
  await create.click();
  await expect(page.getByText('Booking page created')).toBeVisible();
});
