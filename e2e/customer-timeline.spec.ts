import { expect, test } from '@playwright/test';
import { api, signUp } from './helpers.ts';

test('a customer’s history shows their chat, who handled it and their deal; the chat opens in place and stays live', async ({ page, request, baseURL }) => {
  await signUp(page);
  const contact = await api(page, 'POST', '/contacts', { firstName: 'Grace', lastName: 'Kim', methods: [{ kind: 'email', value: 'grace@example.com' }] });
  const deal = await api(page, 'POST', '/deals', { title: 'Hotel kitchen', contactIds: [contact.id] });
  await api(page, 'POST', '/notes', { entityType: 'deal', entityId: deal.id, body: 'Wants it before New Year' });
  const ch = await api(page, 'POST', '/channels', { kind: 'webchat', name: 'Acme help' });
  let token: string | undefined;
  const visitorSays = async (body: string) => {
    const r = await request.post(`${baseURL}/api/v1/public/webchat/${ch.publicKey}/messages`, { data: { body, name: 'Grace', email: 'grace@example.com', ...(token ? { token } : {}) } });
    expect(r.ok(), await r.text()).toBe(true);
    token = (await r.json()).token ?? token;
  };
  await visitorSays('Do you sell ovens?');
  const conversation = (await api(page, 'GET', '/inbox/conversations')).data[0];
  await api(page, 'POST', `/inbox/conversations/${conversation.id}/messages`, { body: 'Yes, two models.' });

  await page.goto(`/contacts/${contact.id}`);
  const chat = page.getByRole('listitem').filter({ hasText: 'Answered by Ada Admin' });
  await expect(chat).toContainText('Website chat');
  await expect(chat).toContainText('Us: Yes, two models.');
  await expect(page.getByText('Took the Website chat conversation by answering')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Wants it before New Year' }).getByRole('link', { name: 'Hotel kitchen' })).toHaveAttribute('href', `/deals/${deal.id}`);

  // It opens to that day's messages, on this page.
  const show = chat.getByRole('button', { name: 'Show 2 messages' });
  await expect(show).toHaveAttribute('aria-expanded', 'false');
  await show.click();
  await expect(chat.getByText('Do you sell ovens?')).toBeVisible();
  await expect(chat.getByRole('link', { name: 'Open in the Inbox' })).toHaveAttribute('href', `/inbox/${conversation.id}`);

  // The customer writes again while the page is open.
  await visitorSays('Great, how much are they?');
  await expect(chat.getByRole('button', { name: 'Hide 3 messages' })).toBeVisible({ timeout: 10_000 });
  await expect(chat.getByText('Great, how much are they?')).toBeVisible();

  // Only chats; a deal has no such filter.
  await page.getByRole('tab', { name: 'Chats' }).click();
  await expect(page.getByText('Took the Website chat conversation')).toBeHidden();
  await expect(chat).toBeVisible();
  await page.goto(`/deals/${deal.id}`);
  await expect(page.getByRole('tab', { name: 'Changes' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chats' })).toHaveCount(0);
});
