import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { q, q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { calendarUrl, limits, refreshOutsideCalendars } from '../src/lib/outsideCalendars.ts';
import { policy } from '../src/lib/webhooks.ts';
import { getApp, inviteUser, signup, uniq, type Client } from './helpers.ts';

const ics = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
const file = (...times: [Date, number][]) => ['BEGIN:VCALENDAR', 'X-WR-CALNAME:Work', ...times.flatMap(([d, min], i) => ['BEGIN:VEVENT', `UID:${i}@test`, 'SUMMARY:Secret doctor visit',
  `DTSTART:${ics(d)}`, `DURATION:PT${min}M`, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
/** What the fake calendar server answers per path. */
const site = new Map<string, { status?: number; body?: string; to?: string; hang?: boolean }>();
let server: Server, port = 0, asked: string[] = [];
const at = (path: string) => `http://calendar.example.test:${port}${path}`;
const policyBefore = { ...policy }, limitsBefore = { ...limits };

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(`${req.headers.host} ${req.url}`);
    const a = site.get(req.url ?? '') ?? { status: 404 };
    if (a.hang) return;
    res.writeHead(a.to ? 302 : a.status ?? 200, a.to ? { location: a.to } : {}).end(a.body ?? '');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
beforeEach(() => {
  Object.assign(policy, { allowHttp: true, allowPrivate: true, resolve: async () => [{ address: '127.0.0.1', family: 4 }] });
  Object.assign(limits, limitsBefore);
  asked = []; site.clear();
});
afterAll(async () => { Object.assign(policy, policyBefore); server.closeAllConnections(); server.close(); await (await getApp()).close(); await pool.end(); });

const URL_ = '/account/outside-calendars';
const add = (c: Client, path: string) => c.post(URL_, { url: at(path) });
const problem = async (c: Client, url: string) => { const r = await c.post(URL_, { url }); expect(r.status, JSON.stringify(r.body)).toBe(400); return r.body.error.fields.url as string; };
const page = async (c: Client, hostIds: number[]) => {
  const r = await c.post('/booking-pages', { title: 'Visit', slug: uniq('oc-'), hostIds, hostId: hostIds[0], durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 3 });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.slug as string;
};
const pub = async (method: 'GET' | 'POST', url: string, body?: object) => {
  const r = await (await getApp()).inject({ method, url: `/api/v1/public${url}`, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const slots = async (slug: string) => (await pub('GET', `/book/${slug}`)).body.days.flatMap((d: { slots: string[] }) => d.slots) as string[];
/** The times are due now, for this calendar only. */
const due = (userId: number) => q(sql`UPDATE outside_calendars SET next_check_at = CASE WHEN user_id = ${userId} THEN now() ELSE now() + interval '1 day' END`);
const tomorrow = (h: number) => { const d = new Date(Date.now() + 864e5); d.setUTCHours(h, 0, 0, 0); return d; };

describe('calendars that block bookings', () => {
  it('nobody can book a person who is busy in the calendar they added; only the times are kept', async () => {
    const { c, me } = await signup();
    const slug = await page(c, [me.user.id]);
    // Only that day's hours: the first free time of a page may pass while the test runs.
    const thatDay = (all: string[]) => all.filter((x) => x >= tomorrow(8).toISOString() && x < tomorrow(20).toISOString());
    const nine = tomorrow(9), before = thatDay(await slots(slug));
    expect(before).toContain(nine.toISOString());
    site.set('/secret-token/basic.ics', { body: file([nine, 60]) });
    const r = await add(c, '/secret-token/basic.ics');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ most: 5, data: [{ name: 'Work', host: 'calendar.example.test', error: null, skipped: 0, busyWeek: 1 }] });
    expect(asked).toEqual([`calendar.example.test:${port} /secret-token/basic.ics`]);

    expect(before.filter((x) => !new Set(['09:00', '09:30'].map((t) => `${nine.toISOString().slice(0, 11)}${t}:00.000Z`)).has(x))).toEqual(thatDay(await slots(slug)));
    expect((await pub('POST', `/book/${slug}`, { start: nine.toISOString(), name: 'Dara', email: 'dara@example.test' })).status).toBe(409);
    const booked = await pub('POST', `/book/${slug}`, { start: tomorrow(12).toISOString(), name: 'Dara', email: 'dara@example.test' });
    expect(booked.status).toBe(201);

    // Neither the address nor what the event is about is readable in the database, the answer or the change log.
    const everything = JSON.stringify([r.body, await q(sql`SELECT * FROM outside_calendars WHERE user_id = ${me.user.id}`), await q(sql`SELECT * FROM audit_events WHERE workspace_id = ${me.workspace.id}`)]);
    expect(everything).not.toMatch(/secret-token|doctor/i);
    expect(everything).toContain('outside_calendar_added');
    expect((await add(c, '/secret-token/basic.ics')).body.error).toMatchObject({ code: 'ALREADY_ADDED', fields: { url: 'You already added this calendar' } });

    // The team can't move the booking there either, by its own button or by editing the meeting.
    const id = (await q1<{ id: number }>(sql`SELECT activity_id::int AS id FROM bookings WHERE workspace_id = ${me.workspace.id}`))!.id;
    expect((await c.patch(`/activities/${id}`, { dueAt: nine.toISOString() })).body.error).toMatchObject({ code: 'BUSY' });

    const cal = (await c.get(URL_)).body.data[0];
    expect((await c.del(`${URL_}/${cal.id}`)).body.data).toEqual([]);
    expect(await slots(slug)).toContain(nine.toISOString());
    expect((await c.del(`${URL_}/${cal.id}`)).status).toBe(404);
  });

  it('a team page still offers the time while a colleague is free', async () => {
    const { c, me } = await signup();
    const bo = await inviteUser(c, 'Sales rep', 'Bo');
    const slug = await page(c, [me.user.id, bo.id]);
    site.set('/a.ics', { body: file([tomorrow(9), 30]) });
    await add(c, '/a.ics');
    expect(await slots(slug)).toContain(tomorrow(9).toISOString());
    expect((await pub('POST', `/book/${slug}`, { start: tomorrow(9).toISOString(), name: 'Dara', email: 'dara@example.test' })).status).toBe(201);
    expect(await q1(sql`SELECT host_id::int AS host FROM bookings WHERE workspace_id = ${me.workspace.id}`)).toEqual({ host: bo.id });
  });

  it('is read again: new times, what it knew while it fails, a message when it stays broken', async () => {
    const { c, me } = await signup();
    const slug = await page(c, [me.user.id]);
    site.set('/b.ics', { body: file([tomorrow(9), 30]) });
    await add(c, '/b.ics');
    expect(await refreshOutsideCalendars()).toBe(0); // not due yet
    site.set('/b.ics', { body: file([tomorrow(15), 30]) });
    await due(me.user.id);
    expect(await refreshOutsideCalendars()).toBe(1);
    expect(await slots(slug)).toContain(tomorrow(9).toISOString());
    expect(await slots(slug)).not.toContain(tomorrow(15).toISOString());

    site.set('/b.ics', { status: 404 });
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      await due(me.user.id);
      expect(await refreshOutsideCalendars()).toBe(0);
      waits.push((await q1<{ m: number }>(sql`SELECT round(extract(epoch FROM next_check_at - now()) / 60)::int AS m FROM outside_calendars WHERE user_id = ${me.user.id}`))!.m);
    }
    expect(waits).toEqual([10, 20, 40, 80, 160, 320, 360, 360]);
    expect((await c.get(URL_)).body.data[0]).toMatchObject({ busyWeek: 1, error: 'The calendar isn’t there, or this address may no longer read it. Copy the secret address again.' });
    expect(await slots(slug)).not.toContain(tomorrow(15).toISOString());
    const told = (await c.get('/notifications')).body.data.filter((n: { entityType: string }) => n.entityType === 'account');
    expect(told).toEqual([expect.objectContaining({ title: 'We can’t read your calendar “Work”',
      body: 'The calendar isn’t there, or this address may no longer read it. Copy the secret address again. New appointments there don’t block booking times.' })]);

    site.set('/b.ics', { body: file() });
    const id = (await c.get(URL_)).body.data[0].id;
    expect((await c.post(`${URL_}/${id}/check`)).body.data[0]).toMatchObject({ busyWeek: 0, error: null });
    expect(await slots(slug)).toContain(tomorrow(15).toISOString());
  });

  it('everyone has only their own; it goes when their access ends', async () => {
    const { c, me } = await signup();
    const bo = await inviteUser(c, 'Sales rep', 'Bo');
    site.set('/c.ics', { body: file([tomorrow(9), 30]) });
    const id = (await add(bo.c, '/c.ics')).body.data[0].id;
    expect((await c.get(URL_)).body.data).toEqual([]);
    expect((await c.post(`${URL_}/${id}/check`)).status).toBe(404);
    expect((await c.del(`${URL_}/${id}`)).status).toBe(404);
    expect(await slots(await page(c, [me.user.id]))).toContain(tomorrow(9).toISOString());
    expect((await c.patch(`/users/${bo.id}`, { status: 'disabled' })).status).toBe(200);
    expect(await q(sql`SELECT 1 FROM outside_calendars WHERE id = ${id}`)).toEqual([]);
  });

  it('explains what is wrong with an address, and keeps only one that works', async () => {
    const { c } = await signup();
    expect(await problem(c, 'my calendar')).toMatch(/whole address/);
    expect(await problem(c, 'ftp://calendar.example.test/x.ics')).toMatch(/must start with https/);
    expect(await problem(c, 'https://me:pw@calendar.example.test/x.ics')).toMatch(/user name or password/);
    expect(await problem(c, 'https://calendar.google.com/calendar/embed?src=me%40gmail.com')).toMatch(/Secret address in iCal format/);
    expect(await problem(c, (await c.post('/account/calendar')).body.link.url)).toMatch(/your own CRM calendar/);
    expect(asked).toEqual([]);
    expect(calendarUrl(' webcal://p1.icloud.example/published/2/abc ').href).toBe('https://p1.icloud.example/published/2/abc');

    expect(await problem(c, at('/none.ics'))).toMatch(/isn’t there/);
    site.set('/page', { body: '<!doctype html><title>Sign in</title>' });
    expect(await problem(c, at('/page'))).toMatch(/no calendar at this address/);
    site.set('/broken', { status: 500 });
    expect(await problem(c, at('/broken'))).toMatch(/answered with an error \(500\)/);
    site.set('/loop', { to: '/loop' });
    expect(await problem(c, at('/loop'))).toMatch(/from one page to the next/);
    limits.bytes = 1000;
    site.set('/big.ics', { body: file(...Array.from({ length: 50 }, (): [Date, number] => [tomorrow(9), 30])) });
    expect(await problem(c, at('/big.ics'))).toMatch(/too big/);
    limits.totalMs = 300;
    site.set('/slow.ics', { hang: true });
    expect(await problem(c, at('/slow.ics'))).toMatch(/took too long/);
    expect((await c.get(URL_)).body.data).toEqual([]);

    Object.assign(limits, limitsBefore);
    site.set('/moved.ics', { to: '/new.ics' }); site.set('/new.ics', { body: file() });
    expect((await add(c, '/moved.ics')).status).toBe(201);
    for (let i = 0; i < 4; i++) { site.set(`/${i}.ics`, { body: file() }); expect((await add(c, `/${i}.ics`)).status).toBe(201); }
    expect(await problem(c, at('/new.ics'))).toBe('You can add up to 5 calendars');
  });

  it('never reaches the server’s own network, also not after a redirect', async () => {
    const { c } = await signup();
    policy.allowPrivate = false;
    expect(await problem(c, 'http://127.0.0.1/x.ics')).toMatch(/not an IP address/);
    expect(await problem(c, at('/x.ics'))).toBe('Can’t find calendar.example.test on the internet'); // it is 127.0.0.1
    expect(asked).toEqual([]);
    // The first address may be read, the one it leads to is inside.
    policy.allowPrivate = true;
    policy.resolve = async (h) => { if (h === 'inside.example.test') policy.allowPrivate = false; return [{ address: '127.0.0.1', family: 4 }]; };
    site.set('/out.ics', { to: `http://inside.example.test:${port}/x.ics` });
    expect(await problem(c, at('/out.ics'))).toBe('Can’t find inside.example.test on the internet');
    site.set('/ip.ics', { to: `http://169.254.169.254/latest/meta-data` });
    policy.allowPrivate = true;
    expect(await problem(c, at('/ip.ics'))).toMatch(/not an IP address/);
    expect(asked).toEqual([`calendar.example.test:${port} /out.ics`, `calendar.example.test:${port} /ip.ics`]);
    Object.assign(policy, { allowHttp: false });
    expect(await problem(c, at('/x.ics'))).toMatch(/must start with https/);
  });
});
