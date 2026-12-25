import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { q, q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { outbox } from '../src/lib/mailer.ts';
import { MAX_TRIES, purgeTries } from '../src/lib/signInLimit.ts';
import { client, drainJobs, getApp, inviteUser, signup, uniq } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });
beforeEach(() => { outbox.length = 0; });

const right = 'password123';
const later = (minutes: number) => q(sql`UPDATE sign_in_tries SET since = since - make_interval(mins => ${minutes})`);
/** Tries wrong passwords from a browser that was never used before. */
async function guess(email: string, times: number) {
  const stranger = client(await getApp());
  const answers = [];
  for (let i = 0; i < times; i++) answers.push(await stranger.post('/auth/login', { email, password: `guess-${i}` }));
  return answers.map((a) => a.status);
}

describe('wrong passwords per account', () => {
  it('pauses after 10, also for the right password and from any address, and lets go after 15 minutes', async () => {
    const { email } = await signup();
    const { email: other } = await signup();
    expect(await guess(email, MAX_TRIES)).toEqual(Array(MAX_TRIES).fill(401));
    const app = await getApp();
    const refused = await client(app).post('/auth/login', { email: email.toUpperCase(), password: right });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatchObject({ code: 'TOO_MANY_TRIES', message: 'Too many wrong passwords. Try again in 15 minutes, or reset your password.' });
    expect((await client(app).post('/auth/login', { email: other, password: right })).status).toBe(200); // nobody else is affected
    await later(14);
    expect((await client(app).post('/auth/login', { email, password: right })).status).toBe(429);
    await later(2);
    expect((await client(app).post('/auth/login', { email, password: right })).status).toBe(200);
  });

  it('counts tries that arrive at the same moment, and starts again after a successful sign-in', async () => {
    const { email } = await signup();
    const app = await getApp();
    const all = await Promise.all(Array.from({ length: 25 }, (_, i) => client(app).post('/auth/login', { email, password: `x${i}` })));
    expect(all.filter((r) => r.status === 401)).toHaveLength(MAX_TRIES);
    expect(all.filter((r) => r.status === 429)).toHaveLength(25 - MAX_TRIES);

    const { email: tidy } = await signup();
    await guess(tidy, MAX_TRIES - 1);
    expect((await client(app).post('/auth/login', { email: tidy, password: right })).status).toBe(200);
    expect(await guess(tidy, MAX_TRIES)).toEqual(Array(MAX_TRIES).fill(401));
  });

  it('answers the same for an address without an account, and keeps no address', async () => {
    const nobody = `${uniq('nobody')}@example.com`;
    const statuses = await guess(nobody, MAX_TRIES + 1);
    expect(statuses).toEqual([...Array(MAX_TRIES).fill(401), 429]);
    const rows = await q<Record<string, unknown>>(sql`SELECT * FROM sign_in_tries`);
    expect(JSON.stringify(rows)).not.toContain('nobody');
    await drainJobs();
    expect(outbox.filter((m) => m.to === nobody)).toHaveLength(0);
  });

  it('a stranger’s guesses don’t keep the owner out of a browser they used before, or end their session', async () => {
    const { c, email } = await signup();
    await guess(email, MAX_TRIES + 1);
    expect((await c.get('/auth/me')).status).toBe(200);
    await c.post('/auth/logout');
    expect((await c.post('/auth/login', { email, password: right })).status).toBe(200);
    // That browser has a limit of its own.
    await c.post('/auth/logout');
    for (let i = 0; i < MAX_TRIES; i++) expect((await c.post('/auth/login', { email, password: 'no' })).status).toBe(401);
    expect((await c.post('/auth/login', { email, password: right })).status).toBe(429);
    // The cookie of one account says nothing about another.
    const { email: victim } = await signup();
    await guess(victim, MAX_TRIES);
    expect((await c.post('/auth/login', { email: victim, password: right })).status).toBe(429);
  });

  it('two people who share a computer are both known there', async () => {
    const { c, email } = await signup();
    const { email: colleague } = await signup();
    await c.post('/auth/login', { email: colleague, password: right });
    for (const e of [email, colleague]) {
      await guess(e, MAX_TRIES + 1);
      expect((await c.post('/auth/login', { email: e, password: right })).status).toBe(200);
    }
  });

  it('emails the owner once a day, and a reset link lets them in at once', async () => {
    const { email } = await signup();
    await guess(email, MAX_TRIES + 3);
    await later(16);
    await guess(email, MAX_TRIES + 1);
    await drainJobs();
    const told = outbox.filter((m) => m.to === email);
    expect(told.map((m) => m.subject)).toEqual(['Someone is trying to sign in to your Acme CRM account']);
    expect(told[0].text).toContain('/forgot-password');

    const app = await getApp();
    await client(app).post('/auth/forgot-password', { email });
    await drainJobs();
    const token = /\/reset-password\/([\w-]+)/.exec(outbox.at(-1)!.text)![1];
    expect((await client(app).post('/auth/reset-password', { token, password: 'a-new-password' })).status).toBe(200);
    expect((await client(app).post('/auth/login', { email, password: 'a-new-password' })).status).toBe(200);
  });

  it('also holds where a signed-in person or an invited one types their password', async () => {
    const { c, email } = await signup();
    for (let i = 0; i < MAX_TRIES; i++) expect((await c.post('/auth/password', { currentPassword: 'no', newPassword: 'something-new' })).status).toBe(400);
    expect((await c.post('/auth/password', { currentPassword: right, newPassword: 'something-new' })).status).toBe(429);
    expect((await c.post('/auth/email', { currentPassword: right, newEmail: `${uniq('n')}@example.com` })).status).toBe(429);

    const { c: admin } = await signup();
    const viewer = (await admin.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Viewer');
    const { inviteUrl } = (await admin.post('/users/invite', { email, name: 'X', roleId: viewer.id })).body;
    const token = inviteUrl.split('/invite/')[1];
    const guest = client(await getApp());
    for (let i = 0; i < MAX_TRIES; i++) expect((await guest.post('/auth/accept-invite', { token, password: 'no' })).status).toBe(400);
    expect((await guest.post('/auth/accept-invite', { token, password: right })).status).toBe(429);
  });

  it('someone who joins by invitation is known in that browser, and old rows are cleaned up', async () => {
    const { c: admin } = await signup();
    const rep = await inviteUser(admin, 'Sales rep');
    await guess(rep.email, MAX_TRIES + 1);
    await rep.c.post('/auth/logout');
    expect((await rep.c.post('/auth/login', { email: rep.email, password: right })).status).toBe(200);
    await q(sql`UPDATE sign_in_tries SET since = now() - interval '2 days'`);
    await q(sql`UPDATE known_browsers SET last_used_at = now() - interval '181 days'`);
    await purgeTries();
    expect(await q1(sql`SELECT (SELECT count(*)::int FROM sign_in_tries) AS tries, (SELECT count(*)::int FROM known_browsers) AS browsers`)).toEqual({ tries: 0, browsers: 0 });
  });
});
