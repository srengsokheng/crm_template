import { expect, test, type Page } from '@playwright/test';
import { api, meta, signUp, uniq } from './helpers.ts';

test.use({ hasTouch: true, viewport: { width: 834, height: 1112 } });

/** A finger: down, held for `hold` ms, moved in steps, up. Real touch events, so the browser may scroll and cancel. */
async function finger(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, hold: number) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  await send('touchStart', from);
  await page.waitForTimeout(hold);
  for (let i = 1; i <= 12; i++) {
    await send('touchMove', { x: from.x + ((to.x - from.x) * i) / 12, y: from.y + ((to.y - from.y) * i) / 12 });
    await page.waitForTimeout(16);
  }
  await send('touchEnd');
}
const middle = async (l: import('@playwright/test').Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 60) }; };

test('on a tablet a card is held and dragged with a finger', async ({ page }) => {
  await signUp(page);
  const p = (await meta(page)).pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
  const title = uniq('Lamp ');
  const deal = await api(page, 'POST', '/deals', { title, stageId: p.stages[0].id, pipelineId: p.id });
  await page.goto('/deals');
  const card = page.getByRole('article').filter({ hasText: title });
  await expect(card).toBeVisible();
  await finger(page, await middle(card), await middle(page.getByRole('region', { name: `${p.stages[1].name} stage` })), 350);
  await expect(page.getByRole('region', { name: `${p.stages[1].name} stage` }).getByText(title)).toBeVisible();
  await expect.poll(async () => (await api(page, 'GET', `/deals/${deal.id}`)).stageId).toBe(p.stages[1].id);
});

test('a tap on the grip asks for the stage instead', async ({ page }) => {
  await signUp(page);
  const p = (await meta(page)).pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
  const deal = await api(page, 'POST', '/deals', { title: 'Two lamps', stageId: p.stages[0].id, pipelineId: p.id });
  await page.goto('/deals');
  await page.getByRole('button', { name: 'Move Two lamps' }).tap();
  const dialog = page.getByRole('dialog', { name: 'Move to' });
  await expect(dialog.getByRole('button', { name: p.stages[0].name })).toBeDisabled();
  await dialog.getByRole('button', { name: p.stages[2].name }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('region', { name: `${p.stages[2].name} stage` }).getByText('Two lamps')).toBeVisible();
  await expect.poll(async () => (await api(page, 'GET', `/deals/${deal.id}`)).stageId).toBe(p.stages[2].id);
});
