import { expect, test } from '@playwright/test';
import { api, signUp, uniq } from './helpers.ts';

test('team comments in a chat: a colleague is asked and answers, the customer never sees any of it, drafts stay apart', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(90_000); // three people, and the bell may only look again after half a minute
  await signUp(page);
  // A colleague who may open every chat.
  const manager = (await api(page, 'GET', '/roles')).data.find((r: { name: string }) => r.name === 'Manager');
  const { inviteUrl } = await api(page, 'POST', '/users/invite', { email: `${uniq('mona')}@example.com`, name: 'Mona Manager', roleId: manager.id });
  const second = await browser.newContext({ baseURL });
  const mona = await second.newPage();
  await api(mona, 'POST', '/auth/accept-invite', { token: inviteUrl.split('/invite/')[1], name: 'Mona Manager', password: 'password123' });
  await mona.goto('/');

  // A customer writes in the website chat.
  const ch = await api(page, 'POST', '/channels', { kind: 'webchat', name: 'Acme help' });
  const site = await context.newPage();
  await site.setContent(`<!doctype html><html><body><script src="${baseURL}/widget.js" data-key="${ch.publicKey}" async></script></body></html>`);
  await site.getByRole('button', { name: 'Open chat' }).click();
  await site.getByPlaceholder('Your name (optional)').fill('Grace');
  await site.getByLabel('Message').fill('Can I pay later?');
  await site.getByLabel('Message').press('Enter');
  await expect(site.getByText('Can I pay later?')).toBeVisible();
  const id = (await api(page, 'GET', '/inbox/conversations')).data[0].id;

  // The admin asks Mona. The customer isn't told that somebody is typing.
  await page.goto(`/inbox/${id}`);
  await page.getByLabel('Reply').fill('Dear Grace,');
  await expect(site.getByText('Ada is typing…')).toBeVisible();
  await expect(site.getByText('Ada is typing…')).toBeHidden({ timeout: 12_000 });
  await page.getByRole('tab', { name: 'Comment' }).click();
  await expect(page.getByText('Only your team sees comments.')).toBeVisible();
  const box = page.getByLabel('Comment for your team');
  await expect(box).toHaveValue(''); // the reply's draft is not in it
  await box.fill('She is a good customer. OK for you?');
  await page.getByLabel('Ask a colleague to look at it').selectOption({ label: 'Mona Manager' });
  await expect(page.getByRole('button', { name: 'Don’t ask Mona Manager' })).toBeVisible();
  await expect(site.getByText('Ada is typing…')).toBeHidden();
  await page.getByRole('tab', { name: 'Reply' }).click();
  await expect(page.getByLabel('Reply')).toHaveValue('Dear Grace,'); // nor the other way round
  await page.getByRole('tab', { name: 'Comment' }).click();
  await box.press('Enter');
  const asked = page.locator('ol > li').filter({ hasText: 'She is a good customer' });
  await expect(asked).toContainText('Ada Admin · Team comment · asked Mona Manager');
  await expect(box).toHaveValue('');
  await expect(box).toBeVisible(); // still on comments: the next line doesn't go to the customer

  // Mona gets a notification, opens the chat from it and answers. Ada sees it without reloading.
  await mona.getByRole('button', { name: /^Notifications \(1 unread\)/ }).click({ timeout: 35_000 });
  await mona.getByRole('button', { name: /Ada Admin asks you to look at the chat with Grace/ }).click();
  await expect(mona).toHaveURL(new RegExp(`/inbox/${id}$`));
  await expect(mona.locator('ol > li').filter({ hasText: 'She is a good customer' })).toBeVisible();
  await expect(mona.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible(); // read by opening the chat
  await expect(mona.getByRole('button', { name: 'Delete comment' })).toHaveCount(0); // it is Ada's
  await mona.getByRole('tab', { name: 'Comment' }).click();
  await mona.getByLabel('Comment for your team').fill('Yes, 30 days');
  await mona.getByRole('button', { name: 'Add comment' }).click();
  await expect(page.locator('ol > li').filter({ hasText: 'Yes, 30 days' })).toBeVisible();

  // The reply reaches the customer, the comments don't.
  await page.getByRole('tab', { name: 'Reply' }).click();
  await page.getByLabel('Reply').fill('Dear Grace, yes.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(site.getByText('Dear Grace, yes.')).toBeVisible();
  await expect(site.getByText('good customer')).toHaveCount(0);
  await expect(site.getByText('30 days')).toHaveCount(0);
  await expect(page.locator('ol > li')).toHaveText([/Can I pay later/, /She is a good customer/, /Yes, 30 days/, /Dear Grace, yes/]);

  // The customer's page shows them too; a deleted one is gone everywhere.
  const contact = await api(page, 'POST', `/inbox/conversations/${id}/contact`, {});
  await asked.getByRole('button', { name: 'Delete comment' }).click();
  await page.getByRole('dialog', { name: 'Delete this comment?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Comment deleted')).toBeVisible();
  await expect(asked).toHaveCount(0);
  await page.goto(`/contacts/${contact.id}`);
  await expect(page.getByRole('listitem').filter({ hasText: 'Yes, 30 days' })).toContainText('Mona Manager · just now · comment in Website chat');
  await expect(page.getByText('good customer')).toHaveCount(0);
  await second.close();
});
