import { afterAll, describe, expect, it } from 'vitest';
import { q, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('get started', () => {
  it('ticks each step off when it is really done, and goes away with the last one', async () => {
    const { c } = await signup();
    const other = await signup();
    await other.c.post('/contacts', { firstName: 'Not', lastName: 'Ours' });
    const done = async () => { const r = (await c.get('/get-started')).body; return [r.show, r.steps.filter((s: { done: boolean }) => s.done).map((s: { key: string }) => s.key).join()]; };
    expect(await done()).toEqual([true, '']);
    await c.post('/companies', { name: 'Globex' });
    expect(await done()).toEqual([true, 'customers']);
    await c.post('/deals', { title: 'First' });
    expect(await done()).toEqual([true, 'customers,deal']);
    const s = (await c.get('/settings/documents')).body;
    expect((await c.put('/settings/documents', { ...s, companyDetails: 'Phnom Penh' })).status).toBe(200);
    expect(await done()).toEqual([true, 'customers,deal,details']);
    await inviteUser(c, 'Viewer');
    expect(await done()).toEqual([true, 'customers,deal,details,team']);
    expect((await c.post('/channels', { kind: 'webchat', name: 'Shop' })).status).toBeLessThan(300);
    expect(await done()).toEqual([false, 'customers,deal,details,team,chat']);
  });

  it('is for admins, can be hidden for good, and isn’t shown to a workspace that has long been in use', async () => {
    const { c } = await signup();
    const rep = await inviteUser(c, 'Manager');
    expect((await rep.c.get('/get-started')).status).toBe(403);
    expect((await rep.c.post('/get-started/hide')).status).toBe(403);
    const other = await signup();
    expect((await c.post('/get-started/hide')).status).toBe(200);
    expect((await c.get('/get-started')).body.show).toBe(false);
    expect((await other.c.get('/get-started')).body.show).toBe(true);
    // Other settings are kept, and saving them doesn't bring it back.
    const s = (await c.get('/settings/documents')).body;
    await c.put('/settings/documents', s);
    expect((await c.get('/get-started')).body.show).toBe(false);
    await q(sql`UPDATE workspaces SET created_at = now() - interval '61 days' WHERE id = ${other.me.workspace.id}`);
    expect((await other.c.get('/get-started')).body.show).toBe(false);
  });
});
