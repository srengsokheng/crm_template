import { expect, test } from '@playwright/test';
import { api, drag, meta, signUp } from './helpers.ts';

test('kanban: drag between stages, required-field prompt, lost reason, undo', async ({ page }) => {
  await signUp(page);
  const m = await meta(page);
  const pipe = m.pipelines.find((p: any) => p.entityType === 'deal');
  const stage = (n: string) => pipe.stages.find((s: any) => s.name === n);
  await api(page, 'POST', '/fields', { entityType: 'deal', label: 'Segment', type: 'select', options: [{ id: 'smb', label: 'SMB' }, { id: 'ent', label: 'Enterprise' }], required: 'from_stage', requiredStageIds: [stage('Proposal').id] });
  await api(page, 'POST', '/deals', { title: 'Drag me', amount: '1200' });
  await api(page, 'POST', '/deals', { title: 'Lose me', amount: '800', stageId: stage('Qualified').id });
  await page.goto('/deals');
  const col = (n: string) => page.getByRole('region', { name: `${n} stage` });
  await expect(col('New').getByText('Drag me')).toBeVisible();
  await expect(col('New')).toContainText('$1.2K');
  // What the deals are worth, each by its chance to win: per stage, and for the whole board.
  await expect(col('New')).toContainText('$120 weighted');
  await expect(page.getByText('Open deals $2,000 · $320 weighted')).toBeVisible();

  // New → Qualified
  await drag(page, col('New').getByText('Drag me'), col('Qualified'));
  await expect(page.getByText('Moved to Qualified: Drag me')).toBeVisible();
  await expect(col('Qualified').getByText('Drag me')).toBeVisible();
  await expect(col('Qualified')).toContainText('$500 weighted');

  // Qualified → Proposal needs the Segment field
  await drag(page, col('Qualified').getByText('Drag me'), col('Proposal'));
  const dlg = page.getByRole('dialog', { name: 'A few details are needed' });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Segment').selectOption('ent');
  await dlg.getByRole('button', { name: 'Save and move' }).click();
  await expect(col('Proposal').getByText('Drag me')).toBeVisible();

  // Undo the last move
  await page.getByText('Moved to Proposal: Drag me').waitFor();
  // Several toasts can be open; use the Undo of this move, not an older one.
  await page.locator('[data-sonner-toast]').filter({ hasText: 'Moved to Proposal: Drag me' }).getByRole('button', { name: 'Undo' }).click();
  await expect(col('Qualified').getByText('Drag me')).toBeVisible();

  // Drag to the Lost drop zone → reason dialog
  const card = col('Qualified').getByText('Lose me');
  const a = (await card.boundingBox())!;
  await page.mouse.move(a.x + 20, a.y + 10); await page.mouse.down();
  await page.mouse.move(a.x + 40, a.y + 40, { steps: 5 });
  const lostZone = page.getByText('Lost', { exact: true }).last();
  const z = (await lostZone.boundingBox())!;
  await page.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 12 });
  await page.mouse.up();
  const reason = page.getByRole('dialog', { name: 'Mark deal as lost' });
  await reason.getByLabel('Reason').selectOption({ label: 'Price too high' });
  await reason.getByRole('button', { name: 'Mark as lost' }).click();
  await expect(page.getByText('Marked as lost: Lose me')).toBeVisible();
  await expect(col('Qualified').getByText('Lose me')).toHaveCount(0);
  const deals = await api(page, 'GET', '/deals?status=lost');
  expect(deals.data[0]).toMatchObject({ title: 'Lose me' });
});

test('kanban: move a deal with the keyboard only (grip button, Space, arrow, Space)', async ({ page }) => {
  await signUp(page);
  await api(page, 'POST', '/deals', { title: 'Keyboard deal', amount: '500' });
  await page.goto('/deals');
  const col = (n: string) => page.getByRole('region', { name: `${n} stage` });
  await expect(col('New').getByText('Keyboard deal')).toBeVisible();
  const grip = page.getByRole('button', { name: 'Move Keyboard deal' });
  await grip.focus();
  // Real key presses are slower than a script; the board measures positions between frames.
  for (const key of ['Space', 'ArrowRight', 'Space']) { await page.keyboard.press(key); await page.waitForTimeout(250); }
  await expect(page.getByText('Moved to Qualified: Keyboard deal')).toBeVisible();
  await expect(col('Qualified').getByText('Keyboard deal')).toBeVisible();
  // The card's title is a plain link to the deal, not inside another button.
  await expect(col('Qualified').getByRole('link', { name: 'Keyboard deal' })).toHaveAttribute('href', /\/deals\/\d+/);
});

test('kanban: a card always shows when the next step is due, however long its subject is', async ({ page }) => {
  await signUp(page);
  const subject = 'Call the purchasing department about the delivery dates of the second batch';
  const deal = await api(page, 'POST', '/deals', { title: 'Long next step', amount: '500' });
  await api(page, 'POST', '/activities', { kind: 'call', subject, dueAt: new Date(Date.now() + 10 * 86400_000).toISOString(), links: [{ entityType: 'deal', entityId: deal.id }] });
  await page.goto('/deals');
  const card = page.getByRole('article').filter({ hasText: 'Long next step' });
  await expect(card).toContainText(subject);
  await expect(card.getByText(/^· \w{3}, \w{3} \d+$/)).toBeInViewport({ ratio: 1 });
  await expect(card.getByTitle(subject)).toBeVisible(); // the whole subject on hover
});
