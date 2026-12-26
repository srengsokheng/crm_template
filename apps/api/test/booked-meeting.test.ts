/** Editing or deleting a booked meeting in Activities: the booking follows and the customer is told. */
import { afterAll, describe, expect, it } from 'vitest';
import { q, q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup, uniq, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const pub = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const r = await (await getApp()).inject({ method, url: `/api/v1/public${url}`, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, body: r.json() };
};
const minutes = (iso: string, n: number) => new Date(Date.parse(iso) + n * 60_000).toISOString();
const iso = (d: unknown) => new Date(d as string).toISOString();

/** A workspace with a booking page (at a place, unless `video`) and Dara's booking for tomorrow. */
async function booked(o: { video?: boolean; lang?: string } = {}) {
  const { c, me } = await signup();
  if (o.lang) await c.put('/settings/documents', { ...(await c.get('/settings/documents')).body, customerLanguage: o.lang });
  const slug = uniq('visit').toLowerCase();
  const page = await c.post('/booking-pages', { title: 'Showroom visit', slug, hostId: me.user.id, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30',
    minNoticeHours: 1, daysAhead: 5, video: o.video ?? false, location: '12 Norodom Blvd' });
  expect(page.status, JSON.stringify(page.body)).toBe(201);
  const slot = (await pub('GET', `/book/${slug}`)).body.days[1].slots[4] as string;
  const email = `${uniq('dara')}@example.test`;
  expect((await pub('POST', `/book/${slug}`, { start: slot, name: 'Dara Sok', email })).status).toBe(201);
  const row = (await q1<{ id: number; activity_id: number; contact_id: number }>(sql`SELECT id, activity_id, contact_id FROM bookings WHERE email = ${email}`))!;
  const mails = async () => (await q<{ payload: { subject: string; text: string; attachments: { content: string }[] } }>(sql`SELECT payload FROM jobs
    WHERE type = 'email.send' AND payload->>'to' = ${email} ORDER BY id`)).map(({ payload: p }) => ({ subject: p.subject, text: p.text, ics: Buffer.from(p.attachments[0].content, 'base64').toString() }));
  const token = /\/booking\/([\w-]+)/.exec((await mails())[0].text)![1];
  return { c, me: me.user as { id: number; name: string }, slug, slot, act: row.activity_id, contact: row.contact_id, mails, token,
    booking: async () => (await q1<Record<string, unknown>>(sql`SELECT * FROM bookings WHERE id = ${row.id}`))!,
    activity: async () => (await q1<Record<string, unknown>>(sql`SELECT * FROM activities WHERE id = ${row.activity_id}`))!,
    events: async (by: Client = c) => ((await by.get(`/timeline/contact/${row.contact_id}`)).body.items as { type: string; data: { action: string; changes: object } }[]).filter((i) => i.type === 'event' && i.data.action.startsWith('booking_')).map((i) => i.data) };
}

describe('a booked meeting, edited in Activities', () => {
  it('a new time moves the booking, its reminder and calendar entry, and emails the customer', async () => {
    const b = await booked();
    const start = minutes(b.slot, 24 * 60 + 15);
    expect((await b.c.patch(`/activities/${b.act}`, { dueAt: start })).body.booking).toEqual({ name: 'Dara Sok' });
    expect(iso((await b.booking()).starts_at)).toBe(start);
    expect(iso((await b.booking()).ends_at)).toBe(minutes(start, 30));
    expect(iso((await b.activity()).reminder_at)).toBe(minutes(start, -15));
    const [, mail, ...more] = await b.mails();
    expect(more).toEqual([]);
    expect(mail.subject).toMatch(/^Moved: Showroom visit to /);
    expect(mail.text).toContain(`${b.me.name} moved your booking.`);
    expect(mail.text).toContain('Where: 12 Norodom Blvd');
    expect(mail.text).toContain(`/booking/${b.token}`);
    expect(mail.ics).toContain('SEQUENCE:1');
    expect((await pub('GET', `/bookings/${b.token}`)).body).toMatchObject({ start, status: 'booked', canReschedule: true });
    expect(await b.events()).toMatchObject([{ action: 'booking_moved', changes: { from: b.slot, to: start, by: 'team' } }]);
    // It counts as the team's move, not as one of the customer's three.
    expect(await b.booking()).toMatchObject({ reschedules: 0 });
  });

  it('what the customer doesn’t see changes without a word; so does everything once it is over or canceled', async () => {
    const b = await booked();
    const r = await b.c.patch(`/activities/${b.act}`, { subject: 'VIP visit', description: 'Bring the X2', priority: 'high', reminderMinutesBefore: 60, dueAt: b.slot, assigneeId: b.me.id });
    expect(r.status).toBe(200);
    expect(iso((await b.activity()).reminder_at)).toBe(minutes(b.slot, -60));
    expect(await b.mails()).toHaveLength(1);

    // Marked as done before its time: the customer still comes, so the time stays taken.
    await b.c.patch(`/activities/${b.act}`, { status: 'done' });
    expect((await pub('GET', `/book/${b.slug}`)).body.days.flatMap((d: { slots: string[] }) => d.slots)).not.toContain(b.slot);
    expect(await b.mails()).toHaveLength(1);

    await q(sql`UPDATE bookings SET starts_at = now() - interval '2 hours', ends_at = now() - interval '90 minutes' WHERE activity_id = ${b.act}`);
    expect((await b.c.patch(`/activities/${b.act}`, { status: 'open', dueAt: minutes(b.slot, 60) })).body.booking).toBeNull();
    expect((await b.c.del(`/activities/${b.act}`)).status).toBe(204);
    expect(await b.mails()).toHaveLength(1);
    expect(await b.booking()).toMatchObject({ status: 'booked' });
  });

  it('refuses no time, no person, a time that is over and one that is taken; nothing changes then', async () => {
    const b = await booked();
    await b.c.post('/activities', { kind: 'meeting', subject: 'Busy', dueAt: minutes(b.slot, 120), durationMinutes: 60, assigneeId: b.me.id });
    const patch = (body: object) => b.c.patch(`/activities/${b.act}`, { subject: 'Changed', ...body });
    expect((await patch({ dueAt: null })).body.error.fields).toHaveProperty('dueAt');
    expect((await patch({ assigneeId: null })).body.error.fields).toHaveProperty('assigneeId');
    expect((await patch({ dueAt: minutes(new Date().toISOString(), -5) })).body.error.fields).toHaveProperty('dueAt');
    const busy = await patch({ dueAt: minutes(b.slot, 105) });
    expect([busy.status, busy.body.error.code]).toEqual([409, 'BUSY']);
    expect(busy.body.error.fields).toHaveProperty('dueAt');
    expect((await patch({ durationMinutes: 150 })).status).toBe(409);
    expect(await b.activity()).toMatchObject({ subject: 'Showroom visit — Dara Sok', duration_minutes: 30 });
    expect(await b.mails()).toHaveLength(1);
    // Nobody else's meetings are held back: an ordinary one may overlap.
    expect((await b.c.post('/activities', { kind: 'meeting', subject: 'Also', dueAt: minutes(b.slot, 120), assigneeId: b.me.id })).status).toBe(201);
  });

  it('a new person: both are told, the customer sees who, and moves on their link follow the new one', async () => {
    const b = await booked({ video: true });
    const rita = await inviteUser(b.c, 'Manager', 'Rita');
    const bo = await inviteUser(b.c, 'Manager', 'Bo');
    await b.c.post('/activities', { kind: 'call', subject: 'Taken', dueAt: b.slot, assigneeId: bo.id });
    expect((await b.c.patch(`/activities/${b.act}`, { assigneeId: bo.id })).status).toBe(409);
    expect((await rita.c.patch(`/activities/${b.act}`, { assigneeId: rita.id })).status).toBe(200); // Rita takes it over
    expect(await b.booking()).toMatchObject({ host_id: rita.id });
    const mail = (await b.mails())[1];
    expect(mail.subject).toMatch(/^Changed: Showroom visit on /);
    expect(mail.text).toContain('Rita changed your booking.');
    expect(mail.text).toContain('With: Rita,');
    expect(mail.text).toMatch(/Join the video call: http/);
    expect((await pub('GET', `/bookings/${b.token}`)).body).toMatchObject({ host: 'Rita', start: b.slot });
    const notes = async (id: number) => (await q<{ title: string }>(sql`SELECT title FROM notifications WHERE user_id = ${id} AND kind = 'booking' ORDER BY id`)).map((n) => n.title);
    expect(await notes(b.me.id)).toEqual(['Rita took over Dara Sok’s booking']);
    expect(await notes(rita.id)).toEqual([]); // did it themselves
    // Person and time at once: one email.
    const start = minutes(b.slot, 24 * 60);
    await b.c.patch(`/activities/${b.act}`, { assigneeId: bo.id, dueAt: start });
    expect((await b.mails()).slice(2)).toMatchObject([{ subject: expect.stringMatching(/^Moved: /), text: expect.stringContaining('With: Bo,') }]);
    expect(await notes(bo.id)).toEqual([`${b.me.name} gave you Dara Sok’s booking`]);
    expect(await b.events()).toMatchObject([{ action: 'booking_moved', changes: { host: bo.id } }, { action: 'booking_changed', changes: { host: rita.id } }]);
    expect(iso((await q1<{ at: Date }>(sql`SELECT scheduled_for AS at FROM calls WHERE activity_id = ${b.act}`))!.at)).toBe(minutes(start, 30));
  });

  it('a new place or length reaches the customer, in their language', async () => {
    const b = await booked({ lang: 'km' });
    await b.c.patch(`/activities/${b.act}`, { location: 'Factory 2, Kandal', durationMinutes: 60 });
    const [, mail] = await b.mails();
    expect(mail.subject).toMatch(/^បានកែប្រែ៖ Showroom visit/);
    expect(mail.text).toContain('Factory 2, Kandal');
    expect(mail.text).toContain('60 នាទី');
    expect(iso((await b.booking()).ends_at)).toBe(minutes(b.slot, 60));
    // Moved from Settings later: length and place stay.
    const id = (await b.booking()).id;
    expect((await b.c.post(`/bookings/${id}/reschedule`, { start: minutes(b.slot, 24 * 60) })).status).toBe(200);
    expect((await b.mails())[2].text).toContain('Factory 2, Kandal');
    expect(await b.activity()).toMatchObject({ duration_minutes: 60 });
  });

  it('deleting or canceling the meeting cancels the booking; without the right to, nothing happens', async () => {
    const b = await booked({ video: true });
    const rep = await inviteUser(b.c, 'Sales rep'); // sees and edits own activities only
    const other = await signup();
    for (const who of [rep.c, other.c]) {
      expect([403, 404]).toContain((await who.del(`/activities/${b.act}`)).status);
      expect([403, 404]).toContain((await who.patch(`/activities/${b.act}`, { dueAt: minutes(b.slot, 60) })).status);
    }
    expect(await b.mails()).toHaveLength(1);
    expect((await b.c.del(`/activities/${b.act}`)).status).toBe(204);
    expect(await b.booking()).toMatchObject({ status: 'canceled', canceled_by: 'team' });
    const mail = (await b.mails())[1];
    expect(mail.subject).toMatch(/^Canceled: Showroom visit on /);
    expect(mail.ics).toContain('STATUS:CANCELLED');
    expect((await pub('GET', `/bookings/${b.token}`)).body).toMatchObject({ status: 'canceled', videoUrl: null });
    expect((await pub('GET', `/book/${b.slug}`)).body.days[1].slots).toContain(b.slot); // free again

    const d = await booked();
    await d.c.patch(`/activities/${d.act}`, { status: 'canceled', dueAt: minutes(d.slot, 60) });
    expect((await d.mails()).map((m) => m.subject.split(':')[0])).toEqual(['Booked', 'Canceled']);
  });

  it('any activity: the reminder moves along with it', async () => {
    const { c } = await signup();
    const due = minutes(new Date().toISOString(), 3 * 24 * 60);
    const { id } = (await c.post('/activities', { kind: 'task', subject: 'Call back', dueAt: due, reminderMinutesBefore: 60 })).body;
    expect((await c.patch(`/activities/${id}`, { dueAt: minutes(due, 24 * 60) })).body.reminderAt).toBe(minutes(due, 23 * 60));
    expect((await c.patch(`/activities/${id}`, { dueAt: null })).body.reminderAt).toBeNull();
  });
});
