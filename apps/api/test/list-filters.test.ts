import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatFilters, parseFilters, periodDays, type RecordFilter } from '@crm/shared';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const f = (key: string, op: RecordFilter['op'], ...values: string[]): RecordFilter => ({ key, op, values });
const url = (path: string, list: RecordFilter[], more = '') => `${path}?filter=${encodeURIComponent(formatFilters(list))}${more}`;
const ok = async (r: Promise<{ status: number; body: any }>) => { const x = await r; if (x.status >= 300) throw new Error(JSON.stringify(x.body)); return x.body; };

describe('filter format', () => {
  it('survives the round trip with any character in a value', () => {
    const list = [f('city', 'has', 'Phnom Penh, Khan 7; "A:B" 100% ភ្នំពេញ'), f('custom.region', 'any', 'a;b', 'c,d'), f('custom.vip', 'yes')];
    expect(parseFilters(formatFilters(list))).toEqual(list);
    expect(parseFilters('')).toEqual([]);
    expect(parseFilters('city:has:%E0%A4%A')).toEqual([f('city', 'has', '%E0%A4%A')]); // broken encoding stays as typed
  });

  it('knows the days of each period', () => {
    expect(periodDays('this_week', '2026-12-27')).toEqual(['2026-12-21', '2026-12-27']); // a Sunday ends the week
    expect(periodDays('this_week', '2026-12-28')).toEqual(['2026-12-28', '2027-01-03']);
    expect(periodDays('next_month', '2026-12-31')).toEqual(['2027-01-01', '2027-01-31']);
    expect(periodDays('last_month', '2028-03-31')).toEqual(['2028-02-01', '2028-02-29']);
    expect(periodDays('last_7', '2026-01-03')).toEqual(['2025-12-28', '2026-01-03']);
    expect(periodDays('past', '2026-01-01')).toEqual([null, '2025-12-31']);
  });
});

describe('filtering lists', () => {
  let s: Awaited<ReturnType<typeof signup>>, c: Client;
  const key: Record<string, string> = {};
  const found = async (list: RecordFilter[], client = c) => (await ok(client.get(url('/deals', list, '&sort=title')))).data.map((d: any) => d.title);

  beforeAll(async () => {
    s = await signup(); c = s.c;
    const opt = (...ids: string[]) => ids.map((id) => ({ id, label: id.toUpperCase() }));
    for (const [label, type, options] of [['Note', 'text'], ['Margin', 'number'], ['Budget', 'money'], ['Renewal', 'date'], ['Visit', 'datetime'], ['Vip', 'boolean'],
      ['Region', 'select', opt('north', 'south')], ['Tags', 'multiselect', opt('a', 'b', 'c')], ['Engineer', 'user']] as const) {
      key[label] = `custom.${(await ok(c.post('/fields', { entityType: 'deal', label, type, options }))).key}`;
    }
    const custom = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [key[k].slice(7), v]));
    await ok(c.post('/deals', { title: 'A', amount: '1000', expectedCloseDate: '2026-03-10', custom: custom({
      Note: '100% cotton', Margin: 9, Budget: '900.00', Renewal: '2026-05-01', Visit: '2026-05-01T18:30:00.000Z', Vip: true, Region: 'north', Tags: ['a', 'b'], Engineer: s.me.user.id }) }));
    await ok(c.post('/deals', { title: 'B', amount: '2500.50', expectedCloseDate: '2026-04-10', custom: custom({
      Note: '1000 shirts', Margin: 10.5, Budget: '10000.00', Renewal: '2026-06-01', Visit: '2026-05-02T18:30:00.000Z', Vip: false, Region: 'south', Tags: ['c'] }) }));
    await ok(c.post('/deals', { title: 'C', amount: '400' }));
  });

  it('by every kind of custom field', async () => {
    expect(await found([f(key.Note, 'has', '100%')])).toEqual(['A']); // % is a character, not a wildcard
    expect(await found([f(key.Note, 'has', 'SHIRT')])).toEqual(['B']);
    expect(await found([f(key.Margin, 'min', '10')])).toEqual(['B']); // as numbers: 9 < 10
    expect(await found([f(key.Budget, 'max', '900')])).toEqual(['A']);
    expect(await found([f(key.Renewal, 'from', '2026-05-01'), f(key.Renewal, 'until', '2026-05-31')])).toEqual(['A']);
    expect(await found([f(key.Vip, 'yes')])).toEqual(['A']);
    expect(await found([f(key.Vip, 'no')])).toEqual(['B', 'C']);
    expect(await found([f(key.Region, 'any', 'north', 'south')])).toEqual(['A', 'B']);
    expect(await found([f(key.Tags, 'any', 'b', 'c')])).toEqual(['A', 'B']);
    expect(await found([f(key.Tags, 'any', 'b')])).toEqual(['A']);
    expect(await found([f(key.Engineer, 'any', 'me')])).toEqual(['A']);
    expect(await found([f(key.Region, 'empty')])).toEqual(['C']);
    expect(await found([f(key.Tags, 'filled')])).toEqual(['A', 'B']);
  });

  it('counts days in the reader’s time zone', async () => {
    const visit = [f(key.Visit, 'from', '2026-05-02'), f(key.Visit, 'until', '2026-05-02')];
    await pool.query('UPDATE users SET timezone = $1 WHERE id = $2', ['Asia/Phnom_Penh', s.me.user.id]);
    expect(await found(visit)).toEqual(['A']); // 18:30 UTC on 1 May is 01:30 on 2 May in Phnom Penh
    await pool.query('UPDATE users SET timezone = $1 WHERE id = $2', ['UTC', s.me.user.id]);
    expect(await found(visit)).toEqual(['B']);
  });

  it('by built-in fields, all conditions together, with the search, total and sum', async () => {
    expect(await found([f('amount', 'min', '1000'), f('amount', 'max', '2500.50')])).toEqual(['A', 'B']);
    expect(await found([f('expectedCloseDate', 'until', '2026-03-31')])).toEqual(['A']);
    expect(await found([f('expectedCloseDate', 'empty')])).toEqual(['C']);
    expect(await found([f('createdAt', 'period', 'today'), f('ownerId', 'any', 'me')])).toEqual(['A', 'B', 'C']);
    expect(await found([f('createdAt', 'period', 'past')])).toEqual([]);
    expect(await found([f('stageId', 'any', String(s.dealPipeline.stages[1].id))])).toEqual([]);
    const r = await ok(c.get(url('/deals', [f('amount', 'min', '500')], '&q=A')));
    expect(r).toMatchObject({ total: 1, aggregates: { amountSum: '1000.00' } });
  });

  it('on the board and in the export', async () => {
    const board = await ok(c.get(url('/deals/board', [f(key.Region, 'any', 'south')])));
    expect(board.deals.map((d: any) => d.title)).toEqual(['B']);
    expect(board.stats).toEqual([expect.objectContaining({ count: 1, sum: '2500.50' })]);
    const csv = (await c.download(url('/deals', [f(key.Region, 'any', 'south')], '&format=csv'))).body.toString('utf8').trim().split('\n');
    expect(csv).toHaveLength(2);
    expect(csv[1]).toContain('B');
  });

  it('on contacts, companies and leads', async () => {
    for (const [entity, path, body] of [['contact', '/contacts', (n: string) => ({ firstName: n })], ['company', '/companies', (n: string) => ({ name: n })], ['lead', '/leads', (n: string) => ({ title: n })]] as const) {
      const field = (await ok(c.post('/fields', { entityType: entity, label: 'Level', type: 'number' }))).key;
      const x = await ok(c.post(path, { ...body('Hit'), custom: { [field]: 5 }, address: { city: 'Siem Reap' } }));
      await ok(c.post(path, { ...body('Miss'), custom: { [field]: 1 }, address: { city: 'Kampot' } }));
      const ids = async (list: RecordFilter[]) => (await ok(c.get(url(path, list)))).data.map((r: any) => r.id);
      expect(await ids([f(`custom.${field}`, 'min', '2')]), entity).toEqual([x.id]);
      expect(await ids([f('city', 'has', 'siem')]), entity).toEqual([x.id]);
    }
    const leads = await ok(c.get(url('/leads/board', [f('city', 'has', 'siem')])));
    expect(leads.leads.map((l: any) => l.title)).toEqual(['Hit']);
  });

  it('says what is wrong with a filter instead of ignoring it', async () => {
    const status = async (text: string) => (await c.get(`/deals?filter=${encodeURIComponent(text)}`)).status;
    for (const bad of ['nope:has:x', 'custom.nope:has:x', 'amount:has:5', 'amount:min:abc', 'amount:min', 'amount:between:1', `${key.Region}:any`, 'createdAt:period:toString', 'createdAt:from:yesterday', 'typeId:any:1',
      Array(11).fill('amount:min:1').join(',')]) expect(await status(bad), bad).toBe(400);
    expect(await status(`${key.Note}:has:${encodeURIComponent("'; DROP TABLE deals; --")}`)).toBe(200);
    expect(await found([f(key.Note, 'has', "' OR 1=1 --")])).toEqual([]);
  });

  it('a value from an old import that does not fit its field leaves the list working', async () => {
    const odd = await ok(c.post('/deals', { title: 'Odd' }));
    await pool.query('UPDATE deals SET custom = $1 WHERE id = $2', [JSON.stringify({ [key.Margin.slice(7)]: 'lots', [key.Visit.slice(7)]: 'soon', [key.Renewal.slice(7)]: '2026-02-31' }), odd.id]);
    expect(await found([f(key.Margin, 'min', '10')])).toEqual(['B']);
    expect((await c.get(url('/deals', [f(key.Visit, 'period', 'this_year')]))).status).toBe(200);
    expect((await c.get(url('/deals', [f(key.Renewal, 'period', 'this_year')]))).status).toBe(200);
    await c.del(`/deals/${odd.id}`);
  });
});

describe('filters and permissions', () => {
  it('hidden fields can’t be asked about, also through a shared view, and own scope still holds', async () => {
    const s = await signup(); const { c } = s;
    const margin = (await ok(c.post('/fields', { entityType: 'deal', label: 'Margin', type: 'number' }))).key;
    const role = (await ok(c.get('/roles'))).data.find((r: any) => r.name === 'Sales rep');
    await ok(c.patch(`/roles/${role.id}`, { fieldRules: { deal: { [`custom.${margin}`]: 'hidden' } }, grants: { ...role.grants, deal: { ...role.grants.deal, view: 'own' } } }));
    const rep = await inviteUser(c, 'Sales rep');
    await ok(c.post('/deals', { title: 'Mine', amount: '10', ownerId: rep.id, custom: { [margin]: 40 } }));
    await ok(c.post('/deals', { title: 'Theirs', amount: '10', custom: { [margin]: 40 } }));

    const secret = [f(`custom.${margin}`, 'min', '30')];
    expect((await ok(c.get(url('/deals', secret)))).total).toBe(2);
    const refused = await rep.c.get(url('/deals', secret));
    expect(refused.status).toBe(400);
    // Nothing tells a hidden field from one that doesn't exist.
    expect(refused.body).toEqual((await rep.c.get(url('/deals', [f('custom.nope', 'min', '30')]))).body);
    expect((await rep.c.get(url('/deals/board', secret))).status).toBe(400);
    expect((await ok(rep.c.get(url('/deals', [f('amount', 'min', '5')])))).data.map((d: any) => d.title)).toEqual(['Mine']);

    await ok(c.post('/views', { entityType: 'deal', name: 'Good margin', shared: true, query: { filter: formatFilters(secret) } }));
    await ok(c.post('/views', { entityType: 'deal', name: 'Big', shared: true, query: { filter: 'amount:min:5' } }));
    expect((await ok(c.get('/views?entityType=deal'))).data.map((v: any) => v.name).sort()).toEqual(['Big', 'Good margin']);
    expect((await ok(rep.c.get('/views?entityType=deal'))).data.map((v: any) => v.name)).toEqual(['Big']);
  });

  it('a workspace can’t use another one’s field', async () => {
    const a = await signup(), b = await signup();
    const field = (await ok(a.c.post('/fields', { entityType: 'deal', label: 'Only here', type: 'text' }))).key;
    expect((await b.c.get(url('/deals', [f(`custom.${field}`, 'has', 'x')]))).status).toBe(400);
  });
});
