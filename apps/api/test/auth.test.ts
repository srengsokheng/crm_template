import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { client, getApp, inviteUser, signup, uniq } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('auth', () => {
  it('signs up, reads /me, logs out and back in', async () => {
    const { c, email, me } = await signup('Ada');
    expect(me.user.email).toBe(email);
    expect(me.role.isAdmin).toBe(true);
    expect(me.permissions.deal.view).toBe('all');
    expect((await c.post('/auth/logout')).status).toBe(200);
    expect((await c.get('/auth/me')).status).toBe(401);
    expect((await c.post('/auth/login', { email, password: 'wrong-password' })).status).toBe(401);
    expect((await c.post('/auth/login', { email, password: 'password123' })).status).toBe(200);
    expect((await c.get('/auth/me')).body.user.email).toBe(email);
  });

  it('rejects duplicate signups and weak input', async () => {
    const { email } = await signup();
    const app = await getApp();
    const c = client(app);
    const dup = await c.post('/auth/signup', { workspaceName: 'X', name: 'X', email, password: 'password123' });
    expect(dup.status).toBe(400);
    expect(dup.body.error.fields.email).toBeTruthy();
    const weak = await c.post('/auth/signup', { workspaceName: 'X', name: 'X', email: `${uniq()}@example.com`, password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.fields.password).toMatch(/8/);
  });

  it('requires a session and the CSRF header', async () => {
    const app = await getApp();
    const anon = client(app);
    expect((await anon.get('/contacts')).status).toBe(401);
    const { c } = await signup();
    const noHeader = await c.raw('POST', '/contacts', { headers: {}, body: { firstName: 'A' } });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('CSRF');
  });

  it('invites a user who accepts and gets the chosen role; invite links are single-use', async () => {
    const { c } = await signup();
    const rep = await inviteUser(c, 'Sales rep', 'Rita');
    const me = (await rep.c.get('/auth/me')).body;
    expect(me.role.name).toBe('Sales rep');
    expect(me.permissions.deal.delete).toBe('own');
    const again = await client(await getApp()).post('/auth/accept-invite', { token: rep.token, name: 'X', password: 'password123' });
    expect(again.status).toBe(404);
  });

  it('an invitation to someone with an account needs their password: the admin who invited them has the link too', async () => {
    const a = await signup('Ada'), b = await signup('Bob');
    const role = (await b.c.get('/roles')).body.data.find((r: any) => r.name === 'Sales rep').id;
    const token = (await b.c.post('/users/invite', { email: a.email, name: 'Someone else', roleId: role })).body.inviteUrl.split('/invite/')[1];
    const x = client(await getApp());
    expect((await x.get(`/auth/invite/${token}`)).body).toMatchObject({ email: a.email, name: 'Ada', hasAccount: true });
    const refused = await x.post('/auth/accept-invite', { token, name: 'Taken over', password: 'my-own-choice-1' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.fields).toEqual({ password: 'This is not the password of your account' });
    expect((await x.get('/auth/me')).status).toBe(401);
    // With the password it works, and changes neither the name nor the password.
    expect((await x.post('/auth/accept-invite', { token, name: 'Taken over', password: 'password123' })).status).toBe(200);
    expect((await x.get('/auth/me')).body).toMatchObject({ user: { name: 'Ada' }, workspace: { name: 'Bob Inc' }, role: { name: 'Sales rep' } });
    expect((await client(await getApp()).post('/auth/login', { email: a.email, password: 'password123' })).status).toBe(200);
  });

  it('invitations of new people ask for a name and a good password, and stop working after 14 days', async () => {
    const { c } = await signup();
    const role = (await c.get('/roles')).body.data.find((r: any) => r.name === 'Viewer').id;
    const email = `${uniq('new')}@example.com`;
    const invite = async () => (await c.post('/users/invite', { email, name: 'New', roleId: role })).body.inviteUrl.split('/invite/')[1];
    const x = client(await getApp());
    const first = await invite();
    expect((await x.get(`/auth/invite/${first}`)).body).toMatchObject({ email, hasAccount: false });
    expect((await x.post('/auth/accept-invite', { token: first, password: 'short' })).body.error.fields).toEqual({ name: 'Required', password: 'At least 8 characters' });
    const later = (days: number) => pool.query('UPDATE memberships SET invite_expires_at = invite_expires_at - make_interval(days => $1) WHERE user_id = (SELECT id FROM users WHERE email = $2)', [days, email]);
    await later(13);
    expect((await x.get(`/auth/invite/${first}`)).status).toBe(200);
    await later(1);
    expect((await x.get(`/auth/invite/${first}`)).status).toBe(404);
    expect((await x.post('/auth/accept-invite', { token: first, name: 'New', password: 'password123' })).status).toBe(404);
    expect((await x.post('/auth/accept-invite', { token: await invite(), name: 'New', password: 'password123' })).status).toBe(200); // sent again
  });

  it('disabled users lose access immediately', async () => {
    const { c } = await signup();
    const rep = await inviteUser(c, 'Sales rep');
    expect((await rep.c.get('/contacts')).status).toBe(200);
    expect((await c.patch(`/users/${rep.id}`, { status: 'disabled' })).status).toBe(200);
    expect((await rep.c.get('/contacts')).status).toBe(401);
    expect((await rep.c.post('/auth/login', { email: rep.email, password: 'password123' })).status).toBe(403);
  });
});
