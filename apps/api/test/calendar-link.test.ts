import { afterAll, describe, expect, it } from 'vitest';
import { q, q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const inHours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
/** Reads the address as a calendar app does: without a session. */
const read = async (url: string) => {
  const r = await (await getApp()).inject({ url: new URL(url).pathname });
  const text = r.body.replace(/\r\n /g, '');
  return { status: r.statusCode, type: r.headers['content-type'], text, titles: [...text.matchAll(/^SUMMARY:(.*)\r$/gm)].map((m) => m[1]) };
};

describe('calendar link', () => {
  it('shows your meetings and calls to a calendar app; tasks if you want them', async () => {
    const { c, me } = await signup();
    expect((await c.get('/account/calendar')).body).toEqual({ link: null });
    expect((await c.patch('/account/calendar', { tasks: true })).status).toBe(404);
    const contact = (await c.post('/contacts', { firstName: 'Dara', lastName: 'Sok' })).body;
    const add = async (body: object) => (await c.post('/activities', { assigneeId: me.user.id, ...body })).body.id as number;
    const start = inHours(48);
    const visit = await add({ kind: 'meeting', subject: 'Visit; factory', dueAt: start, durationMinutes: 45, location: 'Street 271, Phnom Penh', description: 'Bring\nsamples', links: [{ entityType: 'contact', entityId: contact.id }] });
    await add({ kind: 'call', subject: 'Call Bo', dueAt: inHours(-24), status: 'done' });
    await add({ kind: 'task', subject: 'Send offer', dueAt: inHours(5) });
    await add({ kind: 'meeting', subject: 'No date' });
    await add({ kind: 'meeting', subject: 'Long ago', dueAt: inHours(-24 * 60) });
    const gone = await add({ kind: 'meeting', subject: 'Deleted', dueAt: start });
    await c.del(`/activities/${gone}`);
    const off = await add({ kind: 'meeting', subject: 'Called off', dueAt: start });
    await c.patch(`/activities/${off}`, { status: 'canceled' });

    const { link } = (await c.post('/account/calendar')).body;
    expect(link).toMatchObject({ tasks: false, readAt: null });
    expect(link.url).toMatch(/\/api\/v1\/public\/calendar\/[\w-]{43}\.ics$/);
    const cal = await read(link.url);
    expect([cal.status, cal.type]).toEqual([200, 'text/calendar; charset=utf-8']);
    expect(cal.titles).toEqual(['Visit\\; factory', 'Call Bo']); // what comes next is first
    const f = (d: string) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '');
    expect(cal.text).toContain(`UID:activity-${visit}@`);
    expect(cal.text).toContain(`DTSTART:${f(start)}\r\nDTEND:${f(new Date(Date.parse(start) + 45 * 60_000).toISOString())}`);
    expect(cal.text).toContain('LOCATION:Street 271\\, Phnom Penh');
    expect(cal.text).toMatch(new RegExp(`DESCRIPTION:Bring\\\\nsamples\\\\nDara Sok: http\\S+/contacts/${contact.id}`));
    expect((await c.get('/account/calendar')).body.link.readAt).toBeTruthy();

    expect((await c.patch('/account/calendar', { tasks: 'yes' })).status).toBe(400);
    expect((await c.patch('/account/calendar', { tasks: true })).body.link).toMatchObject({ tasks: true, url: link.url });
    const all = await read(link.url);
    expect(all.titles).toEqual(['Send offer', 'Visit\\; factory', 'Call Bo']);
    expect(all.text.match(/TRANSP:\w+/g)).toEqual(['TRANSP:TRANSPARENT', 'TRANSP:OPAQUE', 'TRANSP:OPAQUE']);
  });

  it('a new link ends the old one; turned off means gone; the address is stored only hashed and encrypted', async () => {
    const { c, me } = await signup();
    const first = (await c.post('/account/calendar')).body.link.url as string;
    const second = (await c.post('/account/calendar')).body.link.url as string;
    expect(second).not.toBe(first);
    expect((await read(first)).status).toBe(404);
    expect((await read(second)).status).toBe(200);
    const token = /([\w-]{43})\.ics$/.exec(second)![1];
    expect(JSON.stringify(await q(sql`SELECT * FROM calendar_links WHERE user_id = ${me.user.id}`))).not.toContain(token);
    for (const bad of [second.replace('.ics', ''), second.replace(token, 'x'.repeat(43)), second.replace(token, '%00')]) expect([400, 404]).toContain((await read(bad)).status);
    expect((await c.del('/account/calendar')).status).toBe(204);
    expect((await c.del('/account/calendar')).status).toBe(204);
    expect((await read(second)).status).toBe(404);
    const log = (await c.get('/audit-log?entityType=user')).body.data.map((e: { action: string }) => e.action);
    expect(log).toEqual(['calendar_link_removed', 'calendar_link_made', 'calendar_link_made']);
  });

  it('shows only your own, only what you may see now, and nothing once your access ends', async () => {
    const { c, me } = await signup();
    const rep = await inviteUser(c, 'Sales rep', 'Rita');
    const hidden = (await c.post('/contacts', { firstName: 'Secret', lastName: 'Person', visibility: 'private' })).body;
    await c.post('/activities', { kind: 'meeting', subject: 'Boss only', dueAt: inHours(3), assigneeId: me.user.id });
    await c.post('/activities', { kind: 'meeting', subject: 'For Rita', dueAt: inHours(3), assigneeId: rep.id, links: [{ entityType: 'contact', entityId: hidden.id }] });
    const { url } = (await rep.c.post('/account/calendar')).body.link;
    const cal = await read(url);
    expect(cal.titles).toEqual(['For Rita']);
    expect(cal.text).not.toMatch(/Secret|Restricted|\/contacts\//);
    expect((await c.get('/account/calendar')).body).toEqual({ link: null }); // everyone has their own

    // The role loses activities: an empty calendar. No access any more: no calendar, also not after coming back.
    const role = (await q1<{ role_id: number }>(sql`SELECT role_id FROM memberships WHERE user_id = ${rep.id}`))!.role_id;
    await q(sql`UPDATE role_grants SET scope = 'none' WHERE role_id = ${role} AND entity = 'activity' AND action = 'view'`);
    expect((await read(url)).titles).toEqual([]);
    await c.patch(`/users/${rep.id}`, { status: 'disabled' });
    expect((await read(url)).status).toBe(404);
    await c.patch(`/users/${rep.id}`, { status: 'active' });
    expect((await read(url)).status).toBe(404);
  });
});
