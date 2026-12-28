import { expect, test, type Page } from '@playwright/test';
import { api, apiIdle, meta, signUp, uniq } from './helpers.ts';

test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });

const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Stages' }).getByRole('tab', { name: new RegExp(`^${name}`) });
const stage = (page: Page, name: string) => page.getByRole('region', { name: `${name} stage` });
const move = async (page: Page, title: string, to: string) => {
  await page.getByRole('button', { name: `Move ${title}` }).tap();
  const dialog = page.getByRole('dialog', { name: 'Move to' });
  await expect(dialog.getByText(title)).toBeVisible();
  await dialog.getByRole('button', { name: to, exact: true }).tap();
  await expect(dialog).toBeHidden();
};
const giveReason = async (page: Page, title: string, confirm: string) => {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByLabel('Reason').selectOption({ label: 'Other' });
  await dialog.getByRole('button', { name: confirm }).tap();
};

test('deals on a phone: one stage at a time, move without dragging, back returns to the stage', async ({ page }) => {
  await signUp(page);
  const m = await meta(page);
  const stages = m.pipelines.find((p: any) => p.entityType === 'deal').stages;
  const id = (n: string) => stages.find((s: any) => s.name === n).id;
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Segment', type: 'select', options: [{ id: 'smb', label: 'SMB' }], required: 'from_stage', requiredStageIds: [id('Proposal')] });
  await api(page, 'POST', '/deals', { title: 'Robot arm', amount: '1200', stageId: id('Qualified') });
  await api(page, 'POST', '/deals', { title: 'Spare parts', amount: '800', stageId: id('Qualified') });

  // Nobody picked a stage yet: the first one with deals. Only its cards, and nothing to scroll sideways.
  await page.goto('/deals');
  await expect(tab(page, 'Qualified')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'Qualified')).toContainText('2');
  await expect(stage(page, 'Qualified').getByRole('article')).toHaveCount(2);
  await expect(stage(page, 'Qualified')).toContainText('$2,000 · 25% · $500 weighted');
  expect(await page.evaluate(() => { const el = document.querySelector('main')!; return el.scrollWidth - el.clientWidth; })).toBe(0);

  // Move one on: it leaves this stage, the counts follow, and Undo brings it back.
  await move(page, 'Robot arm', 'New');
  await expect(page.getByText('Moved to New: Robot arm')).toBeVisible();
  await expect(stage(page, 'Qualified').getByText('Robot arm')).toBeHidden();
  await expect(tab(page, 'New')).toContainText('1');
  await expect(tab(page, 'Qualified')).toContainText('1');
  await page.getByRole('button', { name: 'Undo' }).tap();
  await expect(stage(page, 'Qualified').getByText('Robot arm')).toBeVisible();

  // A stage that needs a field asks for it, as on the wide board.
  await move(page, 'Robot arm', 'Proposal');
  const ask = page.getByRole('dialog', { name: 'A few details are needed' });
  await ask.getByLabel('Segment').selectOption('smb');
  await ask.getByRole('button', { name: 'Save and move' }).tap();
  await expect(tab(page, 'Proposal')).toContainText('1');

  // The last card leaves: the view stays on this stage instead of jumping to another one.
  await move(page, 'Spare parts', 'Lost');
  await giveReason(page, 'Mark deal as lost', 'Mark as lost');
  await expect(page.getByText('Nothing in Qualified.')).toBeVisible();
  await expect(tab(page, 'Qualified')).toHaveAttribute('aria-selected', 'true');

  // A search that finds a deal in another stage says where it is.
  await page.getByLabel('Search', { exact: true }).fill('Robot');
  await stage(page, 'Qualified').getByRole('button', { name: 'Show Proposal (1)' }).tap();
  await expect(stage(page, 'Proposal').getByText('Robot arm')).toBeVisible();
  await page.getByLabel('Search', { exact: true }).fill('');
  await expect(page).not.toHaveURL(/q=/);

  // A tap anywhere on the card opens the deal; "back" shows the same stage again.
  await tab(page, 'Proposal').tap();
  await expect(tab(page, 'Proposal')).toBeInViewport({ ratio: 0.95 }); // the bar clips 1px of the underline
  await stage(page, 'Proposal').getByRole('article').tap();
  await expect(page.getByRole('heading', { name: 'Robot arm' })).toBeVisible();
  await page.goBack();
  await expect(tab(page, 'Proposal')).toHaveAttribute('aria-selected', 'true');
  await expect(stage(page, 'Proposal').getByText('Robot arm')).toBeVisible();

  // Looking at a stage isn't a filter: there is no view to save, and the list still shows every deal.
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Save view' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'List' }).tap();
  await expect(page.getByRole('row').filter({ hasText: 'Spare parts' })).toBeVisible();

  // Won, and "Add" puts the new deal in the stage on screen.
  await page.goto(`/deals?stage=${id('Proposal')}`);
  await move(page, 'Robot arm', 'Won');
  await expect(page.getByText('Won: Robot arm')).toBeVisible();
  await tab(page, 'New').tap();
  await stage(page, 'New').getByRole('button', { name: 'Add' }).tap();
  await page.getByRole('dialog').getByLabel('Deal name').fill('Fresh deal');
  await page.getByRole('dialog').getByRole('button', { name: /^(Create|Add|Save)/ }).last().tap();
  await expect(stage(page, 'New').getByText('Fresh deal')).toBeVisible();
});

test('leads on a phone: move and disqualify; turning the phone shows the columns', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/leads', { title: 'Web form', amount: '500' });
  await page.goto('/leads');
  await move(page, 'Web form', 'Contacted');
  await tab(page, 'Contacted').tap();
  await expect(stage(page, 'Contacted').getByText('Web form')).toBeVisible();

  await page.setViewportSize({ width: 844, height: 390 });
  await expect(stage(page, 'New')).toBeVisible();
  await expect(stage(page, 'Contacted').getByRole('button', { name: 'Move Web form' })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(tab(page, 'Contacted')).toHaveAttribute('aria-selected', 'true');

  await apiIdle(page);
  await move(page, 'Web form', 'Disqualify');
  await giveReason(page, 'Disqualify lead', 'Disqualify');
  await expect(page.getByText('Disqualified: Web form')).toBeVisible();
  await expect(page.getByText('Nothing in Contacted.')).toBeVisible();
});

test('a long stage loads the rest on a phone; someone who may only look gets no Move or Add', async ({ page, browser, baseURL }) => {
  await signUp(page);
  for (let i = 1; i <= 52; i++) await api(page, 'POST', '/deals', { title: `Bulk deal ${i}` });
  await page.goto('/deals');
  await expect(stage(page, 'New').getByRole('article')).toHaveCount(50);
  await stage(page, 'New').getByRole('button', { name: 'Show more in New (2 not shown)' }).tap();
  await expect(stage(page, 'New').getByRole('article')).toHaveCount(52);

  const viewer = (await api(page, 'GET', '/roles')).data.find((r: { name: string }) => r.name === 'Viewer');
  const { inviteUrl } = await api(page, 'POST', '/users/invite', { email: `${uniq('vic')}@example.com`, name: 'Vic Viewer', roleId: viewer.id });
  const guest = await (await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true })).newPage();
  await guest.goto(new URL(inviteUrl).pathname);
  await guest.getByLabel('Choose a password').fill('password123');
  await guest.getByRole('button', { name: 'Join workspace' }).tap();
  await expect(guest.getByRole('heading', { name: /Vic/ })).toBeVisible();
  await guest.goto('/deals');
  await expect(stage(guest, 'New').getByRole('article')).toHaveCount(50);
  await expect(guest.getByRole('button', { name: /^Move / })).toHaveCount(0);
  await expect(stage(guest, 'New').getByRole('button', { name: 'Add' })).toHaveCount(0);
  await guest.context().close();
});
