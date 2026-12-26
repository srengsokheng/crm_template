import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { q, q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { outbox } from '../src/lib/mailer.ts';
import { codeAt, matchingStep, stepAt } from '../src/lib/totp.ts';
import { purgeTwoStep } from '../src/lib/twoStep.ts';
import { client, drainJobs, getApp, inviteUser, signup, uniq, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });
beforeEach(() => { outbox.length = 0; });

const right = 'password123';
const idOf = async (c: Client) => (await c.get('/auth/me')).body.user.id as number;
/** Codes work once; the tests don't want to wait 30 seconds for the next. */
const nextCode = (userId: number) => q(sql`UPDATE two_step SET last_step = 0 WHERE user_id = ${userId}`);
const now = (secret: string, steps = 0) => codeAt(secret, stepAt(Date.now()) + steps);

async function turnOn(c: Client) {
  const { secret } = (await c.post('/auth/two-step/start', { currentPassword: right })).body as { secret: string };
  const r = await c.post('/auth/two-step/on', { code: now(secret) });
  expect(r.status).toBe(200);
  const id = await idOf(c);
  await nextCode(id);
  return { id, secret, codes: r.body.recoveryCodes as string[] };
}
const login = async (c: Client, email: string, more: object = {}) => c.post('/auth/login', { email, password: right, ...more });
const stranger = async () => client(await getApp());

describe('codes (RFC 6238)', () => {
  it('gives the codes of the standard’s examples', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
    for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']] as const) {
      expect(codeAt(secret, stepAt(seconds * 1000))).toBe(code);
    }
    const t = 1234567890_000;
    expect(matchingStep(secret, '005924', t + 30_000)).toBe(stepAt(t));
    expect(matchingStep(secret, '005924', t + 60_000)).toBeNull();
    expect(matchingStep(secret, '00592', t)).toBeNull();
  });
});

describe('compulsory for the workspace', () => {
  it('lets people without it only set it up, at once and at the next sign-in; not other workspaces', async () => {
    const { c } = await signup();
    const rita = await inviteUser(c, 'Sales rep'), elsewhere = (await signup()).c;
    expect((await rita.c.get('/deals')).status).toBe(200);
    // The admin goes first, so nobody can lock out a whole workspace by mistake.
    expect((await c.put('/users/two-step', { required: true })).body.error.code).toBe('TWO_STEP_FIRST');
    await turnOn(c);
    expect((await rita.c.put('/users/two-step', { required: true })).status).toBe(403);
    expect((await c.put('/users/two-step', { required: 'yes' })).status).toBe(400);
    expect((await c.put('/users/two-step', { required: true })).body).toEqual({ required: true });
    expect((await c.put('/users/two-step', { required: true })).status).toBe(200); // again: nothing new in the log
    expect((await c.get('/users/two-step')).body).toMatchObject({ required: true, data: [{ userId: await idOf(c) }] });

    for (const path of ['/deals', '/meta', '/contacts', '/search?q=a', '/inbox/events', '/users/two-step']) {
      const r = await rita.c.get(path);
      expect([path, r.status, r.body.error.code]).toEqual([path, 403, 'TWO_STEP_REQUIRED']);
    }
    expect((await rita.c.post('/contacts', { firstName: 'X' })).status).toBe(403);
    expect((await rita.c.get('/auth/me')).body.needsTwoStep).toBe(true);
    const again = await stranger();
    expect((await login(again, rita.email)).status).toBe(200);
    expect((await again.get('/deals')).status).toBe(403);
    for (const other of [c, elsewhere]) { expect((await other.get('/deals')).status).toBe(200); expect((await other.get('/auth/me')).body.needsTwoStep).toBe(false); }

    const hers = await turnOn(rita.c);
    expect((await rita.c.get('/deals')).status).toBe(200);
    expect((await rita.c.get('/auth/two-step')).body).toMatchObject({ on: true, required: true });
    expect((await rita.c.post('/auth/two-step/off', { currentPassword: right, code: now(hers.secret) })).status).toBe(409);

    // A lost phone: the admin turns it off, she can sign in and sets it up anew.
    expect((await c.post(`/users/${hers.id}/two-step/off`)).status).toBe(200);
    expect((await rita.c.get('/deals')).status).toBe(403);
    await turnOn(rita.c);

    expect((await c.put('/users/two-step', { required: false })).body).toEqual({ required: false });
    const log = (await c.get('/audit-log?entityType=workspace')).body.data as { action: string; title: string }[];
    expect(log.map((e) => e.action)).toEqual(['two_step_optional', 'two_step_required']);
    expect(log[0].title).toBeTruthy();
    expect((await rita.c.post('/auth/two-step/off', { currentPassword: right, code: hers.codes[0] })).status).toBe(400); // codes of the old set-up
  });

  it('counts for someone in several workspaces when any of them asks for it', async () => {
    const a = await signup(), b = await signup();
    await turnOn(a.c);
    const { inviteUrl } = (await a.c.post('/users/invite', { email: b.email, name: 'Bo', roleId: (await a.c.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Sales rep').id })).body;
    await a.c.put('/users/two-step', { required: true });
    const joined = await stranger();
    expect((await joined.post('/auth/accept-invite', { token: inviteUrl.split('/').pop(), password: right })).status).toBe(200);
    expect((await joined.get('/deals')).status).toBe(403); // here
    expect((await b.c.get('/deals')).status).toBe(200); // still open in their own workspace
    const { secret } = await turnOn(joined);
    expect((await joined.get('/deals')).status).toBe(200);
    expect((await joined.post('/auth/two-step/off', { currentPassword: right, code: now(secret) })).status).toBe(409);
  });
});

describe('two-step sign-in', () => {
  it('turns on with the password and a code from the app, tells the owner and signs out elsewhere', async () => {
    const { c, email } = await signup();
    const other = await stranger();
    await login(other, email);
    expect((await c.get('/auth/two-step')).body).toMatchObject({ on: false });
    expect((await c.post('/auth/two-step/start', { currentPassword: 'wrong' })).body.error.fields).toHaveProperty('currentPassword');
    expect((await c.post('/auth/two-step/on', { code: '123456' })).status).toBe(409);

    const start = (await c.post('/auth/two-step/start', { currentPassword: right })).body;
    expect(start.uri).toBe(`otpauth://totp/Acme%20CRM:${encodeURIComponent(email)}?secret=${start.secret}&issuer=Acme%20CRM`);
    const wrong = now(start.secret) === '000000' ? '111111' : '000000';
    expect((await c.post('/auth/two-step/on', { code: wrong })).body.error.fields).toHaveProperty('code');
    // Not on yet: the password alone is still enough.
    expect((await login(await stranger(), email)).status).toBe(200);

    const on = await c.post('/auth/two-step/on', { code: `${now(start.secret).slice(0, 3)} ${now(start.secret).slice(3)}` });
    expect(on.body.recoveryCodes).toHaveLength(10);
    expect(new Set(on.body.recoveryCodes).size).toBe(10);
    expect(on.body.recoveryCodes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect((await c.get('/auth/two-step')).body).toMatchObject({ on: true, codesLeft: 10 });
    expect((await c.get('/auth/me')).status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await c.post('/auth/two-step/start', { currentPassword: right })).status).toBe(409);
    await drainJobs();
    expect(outbox.filter((m) => m.to === email).map((m) => m.subject)).toEqual(['Two-step sign-in was turned on for your Acme CRM account']);
    // The secret is encrypted and the recovery codes are hashed.
    const stored = JSON.stringify([await q(sql`SELECT * FROM two_step`), await q(sql`SELECT * FROM two_step_recovery_codes`)]);
    expect(stored).not.toContain(start.secret);
    expect(stored).not.toContain(on.body.recoveryCodes[0].replaceAll('-', ''));
  });

  it('asks for a code after the right password only, and takes each code once', async () => {
    const { c, email } = await signup();
    const { secret } = await turnOn(c);
    const s = await stranger();
    expect((await s.post('/auth/login', { email, password: 'nope' })).body.error.code).toBe('INVALID_CREDENTIALS');
    const asked = await login(s, email);
    expect([asked.status, asked.body.error.code]).toEqual([401, 'TWO_STEP_NEEDED']);
    expect((await s.get('/auth/me')).status).toBe(401);
    const code = now(secret);
    expect((await login(s, email, { code: now(secret, 5) })).body.error.fields).toEqual({ code: 'Not right' });
    // A code without the right password is no use, and isn't used up by it.
    expect((await s.post('/auth/login', { email, password: 'nope', code })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await login(s, email, { code })).status).toBe(200);
    expect((await login(await stranger(), email, { code })).status).toBe(400);
    // Two at the same moment: one wins.
    const next = now(secret, 1);
    const both = await Promise.all([login(await stranger(), email, { code: next }), login(await stranger(), email, { code: next })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('a recovery code lets you in once; new ones replace the old', async () => {
    const { c, email } = await signup();
    const { id, secret, codes } = await turnOn(c);
    expect((await login(await stranger(), email, { code: codes[0].toUpperCase() })).status).toBe(200);
    expect((await login(await stranger(), email, { code: codes[0] })).status).toBe(400);
    expect((await c.get('/auth/two-step')).body.codesLeft).toBe(9);
    expect((await c.post('/auth/two-step/recovery-codes', { currentPassword: right, code: 'abcd-abcd-abcd' })).status).toBe(400);
    const fresh = (await c.post('/auth/two-step/recovery-codes', { currentPassword: right, code: now(secret) })).body.recoveryCodes;
    expect(fresh).toHaveLength(10);
    expect((await login(await stranger(), email, { code: codes[1] })).status).toBe(400);
    expect((await login(await stranger(), email, { code: fresh[1] })).status).toBe(200);
    // Someone else's codes are no use.
    const { c: c2, email: email2 } = await signup();
    await turnOn(c2);
    expect((await login(await stranger(), email2, { code: fresh[2] })).status).toBe(400);
    await nextCode(id);
  });

  it('“don’t ask again on this browser” holds there for 30 days, until you sign out elsewhere or change the password', async () => {
    const { c, email } = await signup();
    const { id, secret } = await turnOn(c);
    const laptop = await stranger();
    await login(laptop, email, { code: now(secret), trust: true });
    await laptop.post('/auth/logout');
    expect((await login(laptop, email)).status).toBe(200);
    expect((await login(await stranger(), email)).body.error.code).toBe('TWO_STEP_NEEDED');
    // Known, but not trusted: the browser that turned it on.
    await c.post('/auth/logout');
    expect((await login(c, email)).body.error.code).toBe('TWO_STEP_NEEDED');
    await nextCode(id);
    await login(c, email, { code: now(secret) });
    await c.post('/auth/sessions/sign-out-others');
    expect((await login(laptop, email)).body.error.code).toBe('TWO_STEP_NEEDED');
    await nextCode(id);
    await login(laptop, email, { code: now(secret), trust: true });
    await q(sql`UPDATE known_browsers SET trusted_until = now() - interval '1 minute' WHERE user_id = ${id}`);
    expect((await login(laptop, email)).body.error.code).toBe('TWO_STEP_NEEDED');
    await nextCode(id);
    await login(laptop, email, { code: now(secret), trust: true });
    await c.post('/auth/password', { currentPassword: right, newPassword: 'another-password' });
    expect((await laptop.post('/auth/login', { email, password: 'another-password' })).body.error.code).toBe('TWO_STEP_NEEDED');
  });

  it('pauses after 10 wrong codes, also for a right one; a reset link starts again but still asks for a code', async () => {
    const { c, email } = await signup();
    const { secret, codes } = await turnOn(c);
    const s = await stranger();
    for (let i = 0; i < 10; i++) expect((await login(s, email, { code: `wrong-${i}` })).status).toBe(400);
    expect((await login(s, email, { code: now(secret) })).body.error.code).toBe('TOO_MANY_TRIES');
    expect((await login(await stranger(), email, { code: codes[0] })).status).toBe(429);
    await c.post('/auth/logout');
    expect((await login(c, email, { code: codes[1] })).status).toBe(200); // the owner's own browser isn't paused

    await s.post('/auth/forgot-password', { email });
    await drainJobs();
    const token = /\/reset-password\/([\w-]+)/.exec(outbox.filter((m) => m.to === email).at(-1)!.text)![1];
    await s.post('/auth/reset-password', { token, password: right });
    expect((await login(s, email)).body.error.code).toBe('TWO_STEP_NEEDED');
    expect((await login(s, email, { code: codes[2] })).status).toBe(200);
  });

  it('turning it off needs the password and a code; then the password is enough', async () => {
    const { c, email } = await signup();
    const { secret } = await turnOn(c);
    expect((await c.post('/auth/two-step/off', { currentPassword: right, code: '12' })).status).toBe(400);
    expect((await c.post('/auth/two-step/off', { currentPassword: 'nope', code: now(secret) })).status).toBe(400);
    expect((await c.post('/auth/two-step/off', { currentPassword: right, code: now(secret) })).status).toBe(200);
    expect((await login(await stranger(), email)).status).toBe(200);
    await drainJobs();
    expect(outbox.filter((m) => m.to === email).at(-1)!.subject).toBe('Two-step sign-in was turned off for your Acme CRM account');
  });

  it('is also asked when joining another workspace with an existing account', async () => {
    const { c, email } = await signup();
    const { secret } = await turnOn(c);
    const { c: admin } = await signup();
    const roleId = (await admin.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Viewer').id;
    const token = (await admin.post('/users/invite', { email, name: 'X', roleId })).body.inviteUrl.split('/invite/')[1];
    const s = await stranger();
    expect((await s.post('/auth/accept-invite', { token, password: right })).body.error.code).toBe('TWO_STEP_NEEDED');
    expect((await s.get('/auth/me')).status).toBe(401);
    expect((await s.post('/auth/accept-invite', { token, password: right, code: now(secret) })).status).toBe(200);
    expect((await s.get('/auth/me')).status).toBe(200);
  });

  it('an admin sees who has it on, and can turn it off only for people of this workspace alone', async () => {
    const { c: admin } = await signup();
    const rep = await inviteUser(admin, 'Sales rep');
    const manager = await inviteUser(admin, 'Manager');
    expect((await admin.post(`/users/${rep.id}/two-step/off`)).status).toBe(400); // not on
    await turnOn(rep.c);
    expect((await admin.get('/users/two-step')).body.data).toEqual([{ userId: rep.id }]);
    for (const c of [rep.c, manager.c]) {
      expect((await c.get('/users/two-step')).status).toBe(403);
      expect((await c.post(`/users/${rep.id}/two-step/off`)).status).toBe(403);
    }
    const { c: outsider } = await signup();
    expect((await outsider.post(`/users/${rep.id}/two-step/off`)).status).toBe(404);
    expect((await outsider.get('/users/two-step')).body.data).toEqual([]);
    const me = await idOf(admin);
    expect((await admin.post(`/users/${me}/two-step/off`)).status).toBe(400);

    // Invited elsewhere is nothing yet; once they joined, it isn't this admin's to change.
    const roleId = (await outsider.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Viewer').id;
    const token = (await outsider.post('/users/invite', { email: rep.email, name: 'X', roleId })).body.inviteUrl.split('/invite/')[1];
    expect((await outsider.post(`/users/${rep.id}/two-step/off`)).status).toBe(404); // invited, not joined
    expect((await admin.post(`/users/${rep.id}/two-step/off`)).status).toBe(200);
    expect((await login(await stranger(), rep.email)).status).toBe(200);
    await drainJobs();
    expect(outbox.filter((m) => m.to === rep.email).at(-1)!.text).toContain('Admin turned it off for you.');
    expect(await q1(sql`SELECT actor_id FROM audit_events WHERE entity_type = 'user' AND entity_id = ${rep.id} AND action = 'two_step_turned_off'`)).toEqual({ actor_id: me });

    await turnOn(rep.c);
    await (await stranger()).post('/auth/accept-invite', { token, password: right, code: undefined });
    await q(sql`UPDATE memberships SET status = 'active' WHERE user_id = ${rep.id}`);
    expect((await admin.post(`/users/${rep.id}/two-step/off`)).status).toBe(409);
  });

  it('whoever runs the server can turn it off by email address', async () => {
    const { c, email } = await signup();
    await turnOn(c);
    const run = (arg: string) => promisify(execFile)(process.execPath, ['apps/api/src/twoStepOff.ts', arg], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL } });
    expect((await run(email)).stdout).toContain(`Two-step sign-in is off for ${email}`);
    expect((await login(await stranger(), email)).status).toBe(200);
    await expect(run(email)).rejects.toThrow('not on');
    await expect(run(`${uniq('no')}@example.com`)).rejects.toThrow('No account');
  });

  it('a lost SECRETS_KEY says so, and recovery codes still work; unfinished set-ups are cleaned up', async () => {
    const { c, email } = await signup();
    const { id, secret, codes } = await turnOn(c);
    await q(sql`UPDATE two_step SET secret = overlay(secret placing 'AAAAAAAA' from 10) WHERE user_id = ${id}`);
    const r = await login(await stranger(), email, { code: now(secret) });
    expect([r.status, r.body.error.code]).toEqual([503, 'TWO_STEP_UNREADABLE']);
    expect((await login(await stranger(), email, { code: codes[0] })).status).toBe(200);

    const { c: c2 } = await signup();
    await c2.post('/auth/two-step/start', { currentPassword: right });
    await q(sql`UPDATE two_step SET created_at = now() - interval '2 days'`);
    await purgeTwoStep();
    expect(await q1(sql`SELECT count(*)::int AS n FROM two_step WHERE enabled_at IS NULL`)).toEqual({ n: 0 });
    expect((await c.get('/auth/two-step')).body.on).toBe(true);
  });
});
