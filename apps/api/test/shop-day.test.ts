/** "Today" is the shop's day, not the server's (lib/day.ts). The zone is chosen so that both days differ right now. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { runRecurringInvoices } from '../src/routes/recurring.ts';
import { client, getApp, signup, uniq, type Client } from './helpers.ts';

const ahead = new Date().getUTCHours() >= 11;
/** 14 hours before UTC, or 11 behind it. */
const ZONE = ahead ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const utcToday = new Date().toISOString().slice(0, 10);
const today = plus(utcToday, ahead ? 1 : -1);
/** A moment on that zone's clock. */
const at = (day: string, time: string) => new Date(Date.parse(`${day}T${time}:00Z`) - (ahead ? 14 : -11) * 3_600_000).toISOString();

let c: Client;
let dealId: number;
beforeAll(async () => {
  ({ c } = await signup());
  expect((await c.patch('/workspace', { timezone: ZONE })).status).toBe(200);
  dealId = (await c.post('/deals', { title: 'Two lamps', amount: '100' })).body.id;
});
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const invoice = async (extra: object = {}) => {
  const id = (await c.post(`/deals/${dealId}/documents`, { kind: 'invoice' })).body.id as number;
  expect((await c.patch(`/documents/${id}`, { items: [{ name: 'Lamp', quantity: '1', unitPrice: '100' }], ...extra })).status).toBe(200);
  return id;
};

describe('the shop’s day', () => {
  it('a new workspace takes the time zone of the browser; one the server doesn’t know is left out', async () => {
    for (const [timezone, saved] of [['Asia/Phnom_Penh', 'Asia/Phnom_Penh'], ['Mars/Olympus', 'UTC'], [undefined, 'UTC']]) {
      const n = client(await getApp());
      expect((await n.post('/auth/signup', { workspaceName: 'Shop', name: 'Sok', email: `${uniq()}@t.test`, password: 'password123', timezone })).status).toBe(201);
      expect((await n.get('/auth/me')).body.workspace.timezone).toBe(saved);
    }
  });

  it('invoices and payments are dated today, and an invoice is overdue from the day after its last day', async () => {
    const id = await invoice();
    expect((await c.post(`/documents/${id}/status`, { status: 'sent' })).status).toBe(200);
    expect((await c.get(`/documents/${id}`)).body.issueDate).toBe(today);
    const inTime = await invoice({ dueDate: today }), late = await invoice({ dueDate: plus(today, -1) });
    for (const d of [inTime, late]) expect((await c.post(`/documents/${d}/status`, { status: 'sent' })).status).toBe(200);
    const list = (await c.get('/documents?status=overdue')).body;
    expect(list.data.map((d: { id: number }) => d.id)).toEqual([late]);
    expect(list.totals.overdueCount).toBe(1);
    await c.post(`/documents/${late}/status`, { status: 'paid' });
    expect(await q(sql`SELECT paid_on FROM document_payments WHERE document_id = ${late}`)).toEqual([{ paid_on: today }]);
  });

  it('a repeated invoice is made when its day has come', async () => {
    const id = await invoice();
    const made = async (startOn: string) => (await c.post('/recurring-invoices', { sourceId: id, everyMonths: 1, startOn, mode: 'draft' }));
    expect((await made(plus(today, -1))).status).toBe(400);
    expect((await made(today)).status).toBe(201);
    expect((await made(plus(today, 1))).status).toBe(201);
    const before = (await c.get(`/deals/${dealId}/documents`)).body.data.length;
    await runRecurringInvoices();
    expect((await c.get(`/deals/${dealId}/documents`)).body.data.length).toBe(before + 1);
  });

  it('a deal won now belongs to today in Home, reports and targets; “created on” and the audit log too', async () => {
    const won = (await c.post('/deals', { title: 'Sold', amount: '50' })).body.id;
    expect((await c.post(`/deals/${won}/close`, { outcome: 'won' })).status).toBe(200);
    const contact = (await c.post('/contacts', { firstName: 'Dara' })).body.id;
    for (const [day, n] of [[today, 1], [plus(today, -1), 0], [plus(today, 1), 0]] as const) {
      expect((await c.get(`/dashboard?from=${day}&to=${day}`)).body.kpis.wonCount, day).toBe(n);
      expect((await c.get(`/reports/won-deals?from=${day}&to=${day}`)).body.rows.length, day).toBe(n);
      expect((await c.get(`/contacts?createdFrom=${day}&createdTo=${day}`)).body.data.map((x: { id: number }) => x.id), day).toEqual(n ? [contact] : []);
      expect((await c.get(`/audit-log?from=${day}&to=${day}`)).body.data.length > 0, day).toBe(!!n);
    }
    // This month, when nothing is asked for: the month of that day.
    expect((await c.get('/targets')).body.month).toBe(today.slice(0, 7));
    expect((await c.get('/dashboard')).body.trend.at(-1)).toMatchObject({ month: today.slice(0, 7), won: '50.00' });
  });

  it('“Today” in Activities is the reader’s own day', async () => {
    const make = async (subject: string, dueAt: string) => (await c.post('/activities', { kind: 'task', subject, dueAt })).body.id;
    await make('Late this evening', at(today, '23:59')); await make('Tomorrow morning', at(plus(today, 1), '00:30'));
    const names = async (bucket: string) => (await c.get(`/activities?bucket=${bucket}`)).body.data.map((a: { subject: string }) => a.subject);
    expect(await names('today')).toEqual(['Late this evening']);
    expect(await names('upcoming')).toEqual(['Tomorrow morning']);
    expect((await c.get('/activities/counts')).body).toMatchObject({ today: 1, upcoming: 1 });
    expect((await c.get('/dashboard')).body.myDay.map((a: { subject: string }) => a.subject)).toEqual(['Late this evening']);
    // Somebody who works elsewhere has another evening.
    await c.patch('/auth/profile', { timezone: ahead ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati' });
    expect(await names('today')).not.toEqual(['Late this evening']);
  });
});
