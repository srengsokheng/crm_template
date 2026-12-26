import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { codeAt, stepAt } from '../apps/api/src/lib/totp.ts';
import { api, meta, signUp, uniq } from './helpers.ts';

const appCode = (secret: string, steps = 0) => codeAt(secret, stepAt(Date.now()) + steps);

/** Fits phone, tablet and computer in light and dark, and has no accessibility problems. */
async function looksRight(page: Page, name: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // no colours caught halfway
  for (const [scheme, width] of [['light', 390], ['dark', 390], ['light', 834], ['light', 1440], ['dark', 1440]] as const) {
    await page.evaluate((s) => { document.documentElement.dataset.theme = s; }, scheme);
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/2fa-${name}-${scheme}-${width}.png` });
    if (width === 390) {
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(r.violations.map((v) => `${v.id}: ${v.nodes[0].html}`), `${name}, ${scheme}`).toEqual([]);
    }
  }
}

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('two-step sign-in: set it up, sign in with the app and with a recovery code, trust a browser, turn it off', async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const email = await signUp(page);
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Set up' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Your password').fill('wrong-password');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Your current password is not correct')).toBeVisible();
  await dialog.getByLabel('Your password').fill('password123');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  const secret = (await dialog.getByText(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/).textContent())!.replaceAll(' ', '');
  await looksRight(page, 'scan');
  await dialog.getByLabel('Code from the app').fill('12');
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  await expect(dialog.getByText('This code isn’t right.')).toBeVisible();
  await dialog.getByLabel('Code from the app').fill(appCode(secret));
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  await expect(dialog.getByText('Two-step sign-in is on', { exact: true }).first()).toBeVisible();
  const recovery = await dialog.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allTextContents();
  expect(recovery).toHaveLength(10);
  await looksRight(page, 'recovery');
  const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download' }).click()]);
  expect(file.suggestedFilename()).toBe('acme-crm-recovery-codes.txt');
  await dialog.getByRole('button', { name: 'I saved them' }).click();
  await expect(page.getByText('10 recovery codes left')).toBeVisible();
  await page.getByText('10 recovery codes left').scrollIntoViewIfNeeded();
  await looksRight(page, 'card');

  // Another computer: password, then the code from the app.
  const other = await (await browser.newContext({ baseURL })).newPage();
  await other.goto('/deals'); // comes back here afterwards
  await expect(other).toHaveURL(/\/login/);
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill('password123');
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(other.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await expect(other.getByLabel('Code', { exact: true })).toBeFocused();
  await looksRight(other, 'login');
  await other.getByLabel('Code', { exact: true }).fill('000 00');
  await other.keyboard.press('Enter');
  await expect(other.getByText('This code isn’t right.')).toBeVisible();
  await other.getByLabel('Code', { exact: true }).fill(appCode(secret, 1));
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(other).toHaveURL(/\/deals$/);

  // Without the phone, and "don't ask again".
  const third = await (await browser.newContext({ baseURL })).newPage();
  await signIn(third, email);
  await third.getByRole('button', { name: 'Back to sign in' }).click();
  await expect(third.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await signIn(third, email);
  await third.getByRole('button', { name: 'No phone? Use a recovery code' }).click();
  await third.getByLabel('Recovery code').fill(recovery[0]);
  await third.getByLabel('Don’t ask again on this browser for 30 days').check();
  await third.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(third.getByRole('heading', { name: /Ada/ })).toBeVisible();
  await api(third, 'POST', '/auth/logout');
  await signIn(third, email);
  await expect(third.getByRole('heading', { name: /Ada/ })).toBeVisible();

  await page.reload();
  await expect(page.getByText('9 recovery codes left')).toBeVisible();
  await page.getByRole('button', { name: 'New recovery codes' }).click();
  await dialog.getByLabel('Your password').fill('password123');
  await dialog.getByLabel('Code from the app').fill(recovery[1]);
  await dialog.getByRole('button', { name: 'Make new codes' }).click();
  await expect(dialog.getByText('Your new recovery codes', { exact: true }).first()).toBeVisible();
  const fresh = await dialog.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allTextContents();
  await dialog.getByRole('button', { name: 'I saved them' }).click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await dialog.getByLabel('Your password').fill('password123');
  await dialog.getByLabel('Code from the app').fill(recovery[2]);
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(dialog.getByText('This recovery code isn’t right, or it was used before.')).toBeVisible();
  await looksRight(page, 'off');
  await dialog.getByLabel('Code from the app').fill(fresh[0]);
  await dialog.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Set up' })).toBeVisible();
});

test('an admin turns off two-step sign-in for a teammate who lost their phone; joining a workspace asks for a code too', async ({ page, browser, baseURL }) => {
  await signUp(page);
  const { roles } = await meta(page).then(async () => ({ roles: (await api(page, 'GET', '/roles')).data }));
  const viewer = roles.find((r: { name: string }) => r.name === 'Viewer').id;
  const email = `${uniq('rita')}@example.com`;
  const invite = async (p: Page, roleId: number) => new URL((await api(p, 'POST', '/users/invite', { email, name: 'Rita Rep', roleId })).inviteUrl).pathname;
  const rita = await (await browser.newContext({ baseURL })).newPage();
  await rita.goto(await invite(page, viewer));
  await rita.getByLabel('Choose a password').fill('password123');
  await rita.getByRole('button', { name: 'Join workspace' }).click();
  await expect(rita.getByRole('heading', { name: /Rita/ })).toBeVisible();
  const { secret } = await api(rita, 'POST', '/auth/two-step/start', { currentPassword: 'password123' });
  await api(rita, 'POST', '/auth/two-step/on', { code: appCode(secret) });

  await page.goto('/settings/users');
  await expect(page.getByText('Two-step', { exact: true })).toBeVisible();
  await looksRight(page, 'users');
  await page.getByRole('button', { name: 'Turn off two-step' }).click();
  await looksRight(page, 'users-confirm');
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByText('Two-step', { exact: true })).toBeHidden();
  await page.goto('/settings/audit-log');
  await expect(page.getByText('Turned off their two-step sign-in').first()).toBeVisible();
  await expect(page.getByRole('row', { name: /Rita Rep/ }).first()).toBeVisible();

  const again = await api(rita, 'POST', '/auth/two-step/start', { currentPassword: 'password123' });
  await api(rita, 'POST', '/auth/two-step/on', { code: appCode(again.secret) });
  const second = await (await browser.newContext({ baseURL })).newPage();
  await signUp(second, 'Bea Boss');
  const bRoles = (await api(second, 'GET', '/roles')).data;
  const link = await invite(second, bRoles.find((r: { name: string }) => r.name === 'Viewer').id);
  const elsewhere = await (await browser.newContext({ baseURL })).newPage();
  await elsewhere.goto(link);
  await elsewhere.getByLabel('Password').fill('password123');
  await elsewhere.getByRole('button', { name: 'Join workspace' }).click();
  await elsewhere.getByLabel('Code', { exact: true }).fill(appCode(again.secret, 1));
  await elsewhere.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(elsewhere.getByRole('heading', { name: /Rita/ })).toBeVisible();
});

test('compulsory for the workspace: a colleague is asked in the middle of work, sets it up and goes on', async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  await signUp(page);
  const { inviteUrl } = await api<{ inviteUrl: string }>(page, 'POST', '/users/invite', { email: `${uniq('rita')}@example.com`, name: 'Rita Rep', roleId: (await meta(page)).users[0].roleId });
  const hers = await browser.newContext({ baseURL });
  const rita = await hers.newPage();
  await rita.goto(new URL(inviteUrl).pathname);
  await rita.getByLabel('Password').fill('password123');
  await rita.getByRole('button', { name: /Join/ }).click();
  await expect(rita.getByText('Open pipeline')).toBeVisible();

  const setUp = async (who: Page) => {
    await who.getByRole('button', { name: 'Set up' }).click();
    const dialog = who.getByRole('dialog');
    await dialog.getByLabel('Your password').fill('password123');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.getByLabel('Code from the app').fill(appCode((await dialog.locator('p.font-mono').textContent())!.replace(/\s/g, '')));
    await dialog.getByRole('button', { name: 'Turn on' }).click();
    await expect(dialog.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')).toHaveCount(10);
  };
  // The admin has to have it first.
  await page.goto('/settings/users');
  const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Two-step sign-in' }) });
  await expect(card.getByText('0 of 2 people have it on.')).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(0);
  await card.getByRole('link', { name: 'set it up for yourself' }).click();
  await setUp(page);
  await page.getByRole('button', { name: 'I saved them' }).click();
  await page.goto('/settings/users');
  await looksRight(page, 'users');
  await card.getByRole('button', { name: 'Make compulsory' }).click();
  const ask = page.getByRole('dialog');
  await expect(ask.getByText('1 of 2 people don’t have it yet.', { exact: false })).toBeVisible();
  await looksRight(page, 'ask');
  await ask.getByRole('button', { name: 'Make compulsory' }).click();
  await expect(card.getByText('Compulsory for everyone.')).toBeVisible();

  // Rita clicks on: only the set-up is left, on every page.
  await rita.getByRole('link', { name: 'Contacts' }).first().click();
  await expect(rita.getByRole('heading', { name: 'Set up two-step sign-in' })).toBeVisible();
  await rita.goto('/deals');
  await expect(rita.getByRole('heading', { name: 'Set up two-step sign-in' })).toBeVisible();
  await expect(rita.getByRole('navigation')).toHaveCount(0);
  await looksRight(rita, 'gate');
  // Changing her mind changes nothing.
  await rita.getByRole('button', { name: 'Set up' }).click();
  await rita.getByRole('button', { name: 'Cancel' }).click();
  await expect(rita.getByRole('button', { name: 'Set up' })).toBeVisible();
  await setUp(rita);
  await rita.getByRole('button', { name: 'I saved them' }).click();
  await expect(rita.getByRole('heading', { name: 'Deals', level: 1 })).toBeVisible();
  await rita.goto('/settings/account');
  await expect(rita.getByText('Everyone in your workspace uses it, so it can’t be turned off.')).toBeVisible();
  await expect(rita.getByRole('button', { name: 'Turn off' })).toHaveCount(0);
  await hers.close();

  await page.reload();
  await expect(card.getByText('2 of 2 people have it on.')).toBeVisible();
  await card.getByRole('button', { name: 'Make optional' }).click();
  await expect(card.getByText('Everyone decides for themselves.')).toBeVisible();
});
