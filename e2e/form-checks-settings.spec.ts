import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, meta, signUp } from './helpers.ts';

const noViolations = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);

test('signing up and in: what is missing is said next to the field', async ({ page }) => {
  await page.goto('/signup');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByLabel('Company / workspace name')).toBeFocused();
  await expect(page.getByLabel('Company / workspace name')).toHaveAccessibleDescription('Required');
  await page.getByLabel('Work email').fill('ada@');
  await page.getByLabel('Password').fill('short');
  await page.getByLabel('Your name').focus();
  await expect(page.getByLabel('Work email')).toHaveAccessibleDescription('Invalid email address');
  await expect(page.getByLabel('Password')).toHaveAccessibleDescription(/8 characters/);
  await noViolations(page);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
});

test('your account: name, email and password each check their own fields', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/account');
  await page.getByRole('textbox', { name: /^Name/ }).fill('');
  await page.getByLabel('New email').focus();
  await expect(page.getByRole('textbox', { name: /^Name/ })).toHaveAccessibleDescription('Required');
  await page.getByLabel('New email').fill('new@');
  await page.getByRole('button', { name: 'Send confirmation link' }).click();
  await expect(page.getByLabel('New email')).toHaveAccessibleDescription('Invalid email address');

  const password = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Password' }) });
  await password.getByLabel('Current password').fill('password123');
  await password.getByLabel(/^New password/).fill('better-password');
  await password.getByLabel('Repeat new password').fill('better-pasword');
  await password.getByRole('button', { name: 'Change password' }).click();
  await expect(password.getByLabel('Repeat new password')).toBeFocused();
  await expect(password.getByLabel('Repeat new password')).toHaveAccessibleDescription('The passwords don’t match');
  await password.getByLabel('Repeat new password').fill('better-password');
  await password.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Password changed')).toBeVisible();
  await expect(password.getByLabel('Current password')).toHaveValue('');
  await expect(password.getByRole('alert')).toHaveCount(0);
});

test('pipelines: a setting is saved when it is left, and stays with its reason when it can’t be', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/pipelines');
  const place = (await meta(page)).pipelines.find((p: any) => p.entityType === 'deal').stages.findIndex((s: any) => s.name === 'Proposal');
  const row = page.getByRole('listitem').filter({ has: page.getByRole('textbox', { name: 'Stage name' }) }).nth(place);
  const chance = row.getByLabel('Probability');
  const before = await chance.inputValue();
  await chance.fill('150');
  await chance.press('Tab');
  await expect(row.getByRole('alert')).toHaveText('At most 100');
  await expect(chance).toHaveValue('150');
  await chance.press('Escape');
  await expect(chance).toHaveValue(before);
  await chance.fill('65');
  await chance.press('Enter');
  await expect(page.getByText('Proposal saved')).toBeVisible();
  await expect.poll(async () => (await meta(page)).pipelines.flatMap((p: any) => p.stages).find((s: any) => s.name === 'Proposal').probability).toBe(65);

  await row.getByLabel('Stage name').fill('Won');
  await row.getByLabel('Stage name').press('Enter');
  await expect(row.getByRole('alert')).toHaveText('There is already a stage with this name');
  await page.getByRole('button', { name: 'Add pipeline' }).click();
  await expect(page.getByLabel('New pipeline name')).toHaveAccessibleDescription('Enter a name first');
  await noViolations(page);
});

test('an automation rule: missing text, a blank nobody fills in, and a wrong number', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/automation');
  await page.getByRole('button', { name: /Add rule|New rule/ }).first().click();
  const form = page.getByRole('dialog');
  await form.getByRole('button', { name: 'Save rule' }).click();
  await expect(form.getByLabel('Subject')).toBeFocused();
  await expect(form.getByLabel('Subject')).toHaveAccessibleDescription('Enter a subject for the activity');
  await form.getByLabel('Subject').fill('Call about {{titel}}');
  await form.getByLabel('Due in (days)').fill('soon');
  await expect(form.getByLabel('Subject')).toHaveAccessibleDescription('There is no {{titel}}. Use {{title}}, {{amount}} or {{owner}}');
  await form.getByLabel('Subject').fill('Call about {{title}}');
  await expect(form.getByLabel('Due in (days)')).toHaveAccessibleDescription('Use a whole number from 0 to 365');
  await form.getByLabel('Due in (days)').fill('0');
  await form.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByText('Rule saved')).toBeVisible();
  await expect(page.getByText(/“Call about \{\{title\}\}”/)).toBeVisible();
});

test('inviting somebody says what their role may see', async ({ page }) => {
  await signUp(page);
  await page.goto('/settings/users');
  await page.getByRole('button', { name: 'Invite' }).first().click();
  const form = page.getByRole('dialog');
  await form.getByRole('button', { name: 'Create invite' }).click();
  await expect(form.getByLabel('Name')).toBeFocused();
  await expect(form.getByLabel('Email')).toHaveAccessibleDescription(/Invalid email|Required/);
  await form.getByLabel('Role').selectOption({ label: 'Admin' });
  await expect(form.getByLabel('Role')).toHaveAccessibleDescription('Sees and changes everything, including settings.');
  await form.getByLabel('Role').selectOption({ label: 'Sales rep' });
  await expect(form.getByLabel('Role')).toHaveAccessibleDescription(/^Sees .*(deals|leads)/);
});

test('website chat takes the address people know, and names the one that is wrong', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/channels', { kind: 'webchat', name: 'Shop' });
  await page.goto('/settings/channels');
  const sites = page.getByLabel('Allowed websites');
  await sites.fill('www.example.com/contact\nmyshop');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sites).toBeFocused();
  await expect(sites).toHaveAccessibleDescription('Not a website: myshop. Use an address like https://www.example.com');
  await sites.fill('www.example.com/contact');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Chat settings saved')).toBeVisible();
  await expect(sites).toHaveValue('https://www.example.com');
});

test('a row on a record page: the error is next to the phone number it is about', async ({ page }) => {
  await signUp(page);
  const c = await api(page, 'POST', '/contacts', { firstName: 'Dara', methods: [{ kind: 'email', label: 'work', value: 'dara@example.com' }, { kind: 'phone', label: 'work', value: '012 345 678' }] });
  await page.goto(`/contacts/${c.id}`);
  await page.getByRole('button', { name: 'Edit Contact details' }).click();
  const phone = page.getByLabel('Phone', { exact: true });
  await phone.fill('12');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(phone).toBeFocused();
  await expect(phone).toHaveAccessibleDescription('Invalid phone number');
  await phone.press('Escape');
  await page.getByRole('button', { name: 'Edit First name' }).click();
  await expect(page.getByRole('textbox', { name: 'First name' })).toBeFocused();
  await noViolations(page);
});

test('moving to a stage that needs a field: an empty answer says so and keeps the others', async ({ page }) => {
  await signUp(page);
  const m = await meta(page), pipeline = m.pipelines.find((p: any) => p.entityType === 'deal'), to = pipeline.stages.find((s: any) => s.name === 'Proposal');
  for (const label of ['Size', 'Colour']) await api(page, 'POST', '/fields', { entityType: 'deal', label, type: 'text', required: 'from_stage', requiredStageIds: [to.id] });
  const d = await api(page, 'POST', '/deals', { title: 'Cold room' });
  await page.goto(`/deals/${d.id}`);
  await page.getByRole('button', { name: /^Proposal/ }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Size').fill('Large');
  await form.getByRole('button', { name: 'Save and move' }).click();
  await expect(form.getByLabel('Colour')).toBeFocused();
  await expect(form.getByLabel('Colour')).toHaveAccessibleDescription('Required');
  await expect(form.getByLabel('Size')).toHaveValue('Large');
  await form.getByLabel('Colour').fill('White');
  await form.getByRole('button', { name: 'Save and move' }).click();
  await expect(page.getByText('Moved to Proposal: Cold room')).toBeVisible();
});

test('a broadcast with nothing in it is not offered to be sent', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/contacts', { firstName: 'Dara', methods: [{ kind: 'email', label: 'work', value: 'dara@example.com' }] });
  await page.goto('/broadcasts/new');
  await expect(page.getByText('1 person')).toBeVisible();
  await page.getByRole('button', { name: 'Send…' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Name (only your team sees it)')).toBeFocused();
  await page.getByLabel('Name (only your team sees it)').fill('November');
  await page.getByLabel('Subject').fill('Offer');
  await page.getByLabel('Message').fill('Hello {{first_name}}');
  await page.getByRole('button', { name: 'Send…' }).click();
  const send = page.getByRole('dialog');
  await send.getByRole('tab', { name: 'Later' }).click();
  await send.getByRole('button', { name: 'Schedule' }).click();
  await expect(send.getByLabel('Send at')).toHaveAccessibleDescription('Choose a day and a time');
  await send.getByLabel('Send at').fill('2020-01-01T09:00');
  await send.getByRole('button', { name: 'Schedule' }).click();
  await expect(send.getByLabel('Send at')).toHaveAccessibleDescription('Pick a time in the future');
});
