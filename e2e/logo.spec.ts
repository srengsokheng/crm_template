import { writeFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { api, signUp } from './helpers.ts';

/** A drawing with wide empty edges around a blue bar of 200 × 50. */
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect x="100" y="175" width="200" height="50" fill="#1d4ed8"/></svg>');
/** A photo, 2400 × 1200, white with a green field of 1200 × 400 in the middle. */
const photo = async (page: Page) => Buffer.from(await page.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, 2400, 1200); g.fillStyle = '#15803d'; g.fillRect(600, 400, 1200, 400);
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}), 'base64');

test('Your logo: any picture becomes a small one without empty edges, customers see it, and it can be changed and removed', async ({ page, browser, baseURL }) => {
  await signUp(page);
  await page.goto('/settings/documents');
  await expect(page.getByText('No logo yet')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add logo' }).click();
  await (await chooser).setFiles({ name: 'shop.svg', mimeType: 'image/svg+xml', buffer: SVG });
  await expect(page.getByText('Logo saved')).toBeVisible();
  const shown = page.getByRole('img', { name: 'Your logo' });
  await expect(shown).toBeVisible();
  await expect.poll(() => shown.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight].join())).toBe('800,200'); // only the bar

  // A quote that was sent: with the logo above the company's name.
  const deal = await api(page, 'POST', '/deals', { title: 'Robot arms' });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Arm', unitPrice: '1250.50', quantity: 2, unit: 'pcs' }] });
  const quote = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'quote' });
  const sent = await api(page, 'POST', `/documents/${quote.id}/status`, { status: 'sent' });
  const visitor = await browser.newContext(), customer = await visitor.newPage();
  const problems: string[] = []; customer.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await customer.goto(sent.customerUrl.replace(/^https?:\/\/[^/]+/, baseURL!));
  await expect(customer.getByText('E2E Robotics').first()).toBeVisible();
  const logo = customer.locator('header img, main img').first();
  await expect.poll(() => logo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(800);
  const box = (await logo.boundingBox())!, name = (await customer.getByText('E2E Robotics').first().boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(4, 1);
  expect(box.width).toBeLessThanOrEqual(240);
  expect(box.y + box.height).toBeLessThanOrEqual(name.y);
  const pdf = await page.request.get(`/api/v1/documents/${quote.id}/pdf`);
  expect((await pdf.body()).includes('/Subtype /Image')).toBe(true);

  // A photo: made smaller. Something that is no picture: said so, and the good logo stays.
  const file = page.getByLabel('Logo file');
  await file.setInputFiles({ name: 'sign.jpg', mimeType: 'image/jpeg', buffer: await photo(page) });
  await expect.poll(() => shown.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth / i.naturalHeight)).toBeCloseTo(3, 1);
  expect(await shown.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(800);
  await expect.poll(async () => (await api(page, 'GET', '/settings/logo')).logo.name).toBe('sign.jpg');
  await file.setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await expect(page.getByRole('alert')).toContainText('isn’t a picture that can be read');
  await file.setInputFiles({ name: 'white.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SVG.toString().replace('#1d4ed8', '#ffffff')) });
  await expect(page.getByRole('alert')).toContainText('almost white');
  await expect(shown).toBeVisible();

  await page.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog', { name: 'Remove your logo?' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No logo yet')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await customer.reload();
  await expect(customer.getByText('E2E Robotics').first()).toBeVisible();
  await expect(logo).toHaveCount(0);
  expect(problems).toEqual([]);
  await visitor.close();
});

test('the logo fits on phones, tablets and desktops, in light and dark, whatever its shape', async ({ page, browser, baseURL }) => {
  await signUp(page);
  const shapes = {
    wide: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 90"><circle cx="45" cy="45" r="40" fill="#b45309"/><text x="105" y="66" font-family="sans-serif" font-size="60" font-weight="700" textLength="680" lengthAdjust="spacingAndGlyphs" fill="#1f2937">Angkor Coffee House</text></svg>',
    tall: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 300"><rect width="120" height="300" rx="20" fill="#0f766e"/><circle cx="60" cy="90" r="36" fill="#fff"/></svg>',
  };
  const deal = await api(page, 'POST', '/deals', { title: 'Coffee' });
  await api(page, 'PUT', `/deals/${deal.id}/line-items`, { items: [{ name: 'Coffee beans', unitPrice: '12.50', quantity: 20, unit: 'kg' }] });
  const doc = await api(page, 'POST', `/deals/${deal.id}/documents`, { kind: 'invoice' });
  const sent = await api(page, 'POST', `/documents/${doc.id}/status`, { status: 'sent' });
  const visitor = await browser.newContext(), customer = await visitor.newPage();
  await customer.goto(sent.customerUrl.replace(/^https?:\/\/[^/]+/, baseURL!));
  await page.goto('/settings/documents');
  for (const [shape, svg] of Object.entries(shapes)) {
    const old = (await api(page, 'GET', '/settings/logo')).logo?.url;
    await page.getByLabel('Logo file').setInputFiles({ name: `${shape}.svg`, mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
    await expect.poll(async () => { const now = (await api(page, 'GET', '/settings/logo')).logo?.url; return !!now && now !== old; }).toBe(true);
    await customer.reload();
    for (const colorScheme of ['light', 'dark'] as const) for (const width of [390, 834, 1440]) {
      for (const [where, p, img] of [['settings', page, page.getByRole('img', { name: 'Your logo' })], ['customer', customer, customer.locator('main img').first()]] as const) {
        await p.setViewportSize({ width, height: 900 });
        await p.emulateMedia({ colorScheme });
        await p.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x.effect?.getComputedTiming().endTime !== Infinity).map((x) => x.finished))); // colors fade over
        await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
        const [shownAs, really] = await img.evaluate((i: HTMLImageElement) => { const c = getComputedStyle(i); return [parseFloat(c.width) / parseFloat(c.height), i.naturalWidth / i.naturalHeight]; });
        expect(Math.abs(shownAs / really - 1), `${shape} ${where} ${width}: keeps its proportions`).toBeLessThan(0.05);
        expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${shape} ${where} ${width}: no sideways scrolling`).toBeLessThanOrEqual(0);
        if (width !== 834) {
          const { violations } = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('main').analyze();
          expect(violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${shape} ${where} ${colorScheme} ${width}`).toEqual([]);
        }
        if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/logo-${shape}-${where}-${colorScheme}-${width}.png` });
      }
    }
    if (process.env.SHOTS) await writeFile(`${process.env.SHOTS}/logo-${shape}.pdf`, await (await page.request.get(`/api/v1/documents/${doc.id}/pdf`)).body());
  }
  await visitor.close();
});
