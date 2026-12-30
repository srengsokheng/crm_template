import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

/** Customers who write through the website chat (its public API), in this order. */
async function customers(page: Page, said: [name: string, text: string, email?: string][]) {
  const channel = await api(page, 'POST', '/channels', { kind: 'webchat', name: 'Shop chat' });
  for (const [name, body, email] of said) {
    const r = await page.request.post(`/api/v1/public/webchat/${channel.publicKey}/messages`, { data: { name, body, email }, headers: { origin: 'https://shop.example' } });
    expect(r.status()).toBe(201);
  }
}

test('Inbox: an opened chat stays on the waiting list until somebody answers, or says that no answer is needed', async ({ page }) => {
  await signUp(page);
  await customers(page, [['Dara', 'Do you have it in blue?'], ['Sokha', 'Thank you!'], ['Bora', 'Are you open on Sunday?']]);
  await page.goto('/');
  await page.getByRole('link', { name: '3 customers wait for an answer' }).click();
  const list = page.getByRole('complementary', { name: 'Conversations' });
  await expect(page.getByRole('tab', { name: 'Waiting 3' })).toHaveAttribute('aria-selected', 'true');
  await expect(list.getByRole('listitem')).toHaveText([/Dara/, /Sokha/, /Bora/]); // who waits longest first
  await list.getByRole('link', { name: /Dara/ }).click();
  await expect(list.getByRole('link', { name: /Dara/ }).getByLabel('1 unread')).toBeHidden();
  await expect(list.getByRole('link', { name: /Dara/ })).toContainText('Waiting 1 min');
  await page.getByLabel('Reply').fill('Yes, two left');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('tab', { name: 'Waiting 2' })).toBeVisible();
  await expect(list.getByRole('link', { name: /Dara/ })).toBeHidden();

  await list.getByRole('link', { name: /Sokha/ }).click();
  await page.getByRole('button', { name: 'No answer needed' }).click();
  await expect(page.getByRole('tab', { name: 'Waiting 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('tab', { name: 'Waiting 2' })).toBeVisible();

  // Closing a chat nobody answered says so, and can be taken back.
  await list.getByRole('link', { name: /Bora/ }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText('Closed. Their last message had no answer')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Waiting 1' })).toBeVisible();
  // Looking for somebody finds closed chats too.
  await page.getByLabel('Search conversations').fill('sunday');
  await expect(list.getByRole('link', { name: /Bora/ })).toContainText('Closed');
  await expect(list.getByText('Open and closed')).toBeVisible();
  await page.getByLabel('Search conversations').fill('');
  await page.getByRole('button', { name: 'Undo' }).last().click();
  await expect(page.getByRole('tab', { name: 'Waiting 2' })).toBeVisible();
});

test('Inbox: what was written and not sent is still there after looking at another chat; “/” opens the saved replies', async ({ page }) => {
  await signUp(page);
  await customers(page, [['Dara', 'Price?'], ['Sokha', 'Hello']]);
  await api(page, 'POST', '/inbox/saved-replies', { title: 'Opening hours', body: 'We are open every day 9–5, {{first_name}}.', shared: false });
  await page.goto('/inbox');
  const list = page.getByRole('complementary', { name: 'Conversations' });
  const reply = page.getByLabel('Reply', { exact: true });
  await list.getByRole('link', { name: /Dara/ }).click();
  await reply.fill('It costs $20 and');
  await page.getByRole('tab', { name: 'Comment' }).click();
  await page.getByLabel('Comment for your team').fill('Can we give a discount?');
  await list.getByRole('link', { name: /Sokha/ }).click();
  await expect(page.getByRole('heading', { name: 'Sokha' })).toBeVisible();
  await expect(reply).toHaveValue('');
  await expect(list.getByRole('link', { name: /Dara/ })).toContainText('Draft: It costs $20 and');

  // On a slow connection somebody has typed and pressed Enter before the saved replies are there.
  await page.route('**/inbox/saved-replies', async (r) => { await new Promise((ok) => setTimeout(ok, 1000)); await r.continue(); });
  await reply.press('/');
  await expect(page.getByLabel('Search saved replies')).toBeFocused();
  await page.keyboard.type('hours');
  await page.keyboard.press('Enter');
  await expect(reply).toHaveValue('We are open every day 9–5, Sokha.');
  await expect(reply).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('log')).toContainText('We are open every day 9–5, Sokha.');
  await expect(reply).toHaveValue('');

  await list.getByRole('link', { name: /Dara/ }).click();
  await expect(reply).toHaveValue('It costs $20 and');
  await page.getByRole('tab', { name: 'Comment' }).click();
  await expect(page.getByLabel('Comment for your team')).toHaveValue('Can we give a discount?');
});

test('Inbox: from a chat to the contact, a deal and a task without typing the customer again', async ({ page }) => {
  await signUp(page);
  await customers(page, [['Sok Dara', 'Two boxes please', 'dara@shop.example']]);
  await page.goto('/inbox');
  await page.getByRole('link', { name: /Sok Dara/ }).click();
  await page.getByRole('button', { name: 'Create contact' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByLabel('First name')).toHaveValue('Sok');
  await expect(form.getByLabel('Last name')).toHaveValue('Dara');
  await expect(form.getByLabel('Email', { exact: true })).toHaveValue('dara@shop.example');
  await form.getByLabel('Phone', { exact: true }).fill('+855 12 345 678');
  await form.getByRole('button', { name: 'Create contact' }).click();
  const chat = page.getByRole('region', { name: 'Conversation' });
  await expect(chat.getByRole('link', { name: 'Sok Dara' })).toBeVisible();

  await chat.getByRole('button', { name: 'New deal' }).click();
  await expect(form.getByText('Sok Dara')).toBeVisible();
  await form.getByLabel('Deal name').fill('Two boxes');
  await form.getByRole('button', { name: 'Create deal' }).click();
  await expect(form).toBeHidden();
  await chat.getByRole('button', { name: 'New task' }).click();
  await expect(form.getByText('Sok Dara')).toBeVisible();
  await form.getByLabel('Subject').fill('Pack the boxes');
  await form.getByRole('button', { name: 'Schedule' }).click();
  await expect(form).toBeHidden();
  await expect(page).toHaveURL(/\/inbox\/\d+/); // still in the chat
  await chat.getByRole('link', { name: 'Sok Dara' }).click();
  await expect(page.getByRole('link', { name: 'Two boxes' }).first()).toBeVisible();
  await expect(page.getByText('Pack the boxes').first()).toBeVisible();
  await expect(page.getByText('+855 12 345 678').first()).toBeVisible();
});
