import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

// The same thing counted in two places gives the same number, and a number never shows more or less than it says.
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString();

describe('numbers agree', () => {
  it('overdue activities: the tab, the list and Home count the same people', async () => {
    const { c, me } = await signup();
    const rep = await inviteUser(c, 'Sales rep', 'Rita');
    const add = (assigneeId: number, kind: string, subject: string, dueAt: string) => c.post('/activities', { kind, subject, dueAt, assigneeId });
    await add(me.user.id, 'task', 'Mine', day(-1));
    await add(rep.id, 'call', 'Hers one', day(-2));
    await add(rep.id, 'task', 'Hers two', day(-1));
    await add(rep.id, 'task', 'Hers later', day(5));
    const overdue = async (query: string) => [(await c.get(`/activities/counts${query}`)).body.overdue, (await c.get(`/activities${query}${query ? '&' : '?'}bucket=overdue`)).body.total];
    expect(await overdue('')).toEqual([1, 1]);
    expect(await overdue('?assigneeId=all')).toEqual([3, 3]);
    expect(await overdue(`?assigneeId=${rep.id}`)).toEqual([2, 2]);
    expect(await overdue('?assigneeId=all&kind=task')).toEqual([2, 2]);
    expect(await overdue('?assigneeId=all&q=hers')).toEqual([2, 2]);
    expect((await c.get('/activities/counts?assigneeId=all')).body).toMatchObject({ overdue: 3, upcoming: 1 });
    const home = async (client: typeof c, scope: string) => (await client.get(`/dashboard?scope=${scope}`)).body.kpis.overdueActivities;
    expect([await home(c, 'me'), await home(c, 'all')]).toEqual([1, 3]);
    // Whoever sees only some people's activities gets the number of those, never the others'.
    const seen = (await rep.c.get('/activities?assigneeId=all&bucket=overdue')).body.total;
    expect((await rep.c.get('/activities/counts?assigneeId=all')).body.overdue).toBe(seen);
    expect(await home(rep.c, 'all')).toBe(seen);
    const viewless = await inviteUser(c, 'Viewer', 'Vera');
    await c.patch(`/roles/${(await c.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Viewer').id}`, { grants: { deal: { view: 'all' }, activity: { view: 'none' } } });
    expect((await viewless.c.get('/activities/counts?assigneeId=all')).status).toBe(403);
    expect(await home(viewless.c, 'all')).toBe(0);
  });

  it('payments received: by day in the period, with the total and what came in by each method', async () => {
    const { c } = await signup();
    const rep = await inviteUser(c, 'Sales rep', 'Rita');
    const invoice = async (client: typeof c, title: string, currency = 'USD') => {
      const deal = (await client.post('/deals', { title, currency })).body;
      const doc = (await client.post(`/deals/${deal.id}/documents`, { kind: 'invoice' })).body;
      await client.patch(`/documents/${doc.id}`, { billToName: `${title} Ltd`, items: [{ name: 'Fan', unitPrice: '100', quantity: 5, unit: 'pcs' }] });
      return (await client.post(`/documents/${doc.id}/status`, { status: 'sent' })).body;
    };
    const pay = async (client: typeof c, id: number, amount: string, paidOn: string, method = '') => expect((await client.post(`/documents/${id}/payments`, { amount, paidOn, method })).status).toBe(201);
    const [a, b, h] = [await invoice(c, 'Alpha'), await invoice(c, 'Baht', 'THB'), await invoice(rep.c, 'Hers')];
    await pay(c, a.id, '200', '2026-03-02', 'ABA');
    await pay(c, a.id, '50.50', '2026-03-31', 'aba');
    await pay(c, a.id, '10', '2026-04-01', 'Cash'); // next month
    await pay(rep.c, h.id, '99.50', '2026-03-10');
    await pay(c, b.id, '100', '2026-03-15', 'Cash');
    const report = async (client: typeof c, more = '') => (await client.get(`/reports/payments-received?from=2026-03-01&to=2026-03-31${more}`)).body;
    const all = await report(c);
    expect(all.rows.map((r: Record<string, unknown>) => [r.paidOn, r.customer, r.method, r.amount, r.currency, r.amountInBase])).toEqual([
      ['2026-03-31', 'Alpha Ltd', 'aba', '50.50', 'USD', '50.50'], ['2026-03-15', 'Baht Ltd', 'Cash', '100.00', 'THB', null],
      ['2026-03-10', 'Hers Ltd', null, '99.50', 'USD', '99.50'], ['2026-03-02', 'Alpha Ltd', 'ABA', '200.00', 'USD', '200.00'],
    ]);
    expect(all.totals).toEqual({ payments: 4, received: '350.00' });
    expect(all.parts).toEqual([{ label: 'aba', amount: '250.50', count: 2 }, { label: 'No method', amount: '99.50', count: 1 }, { label: 'Cash', amount: '0.00', count: 1 }]);
    expect(all.missingRates).toContain('THB'); // the page says that this amount isn't in the total
    expect((await report(c, '&scope=me')).totals.payments).toBe(3);
    // Money follows the deal: somebody who sees only their own deals sees only that money.
    const role = (await c.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Sales rep');
    await c.patch(`/roles/${role.id}`, { grants: { ...role.grants, deal: { ...role.grants.deal, view: 'own' } } });
    expect((await report(rep.c)).rows.map((r: { customer: string }) => r.customer)).toEqual(['Hers Ltd']);
  });

  it('deals by stage: open, won and lost money are told apart', async () => {
    const { c } = await signup();
    const deal = async (amount: string, outcome?: string) => { const d = (await c.post('/deals', { title: amount, amount })).body; if (outcome) await c.post(`/deals/${d.id}/close`, { outcome }); };
    await deal('100'); await deal('20.50'); await deal('300', 'won'); await deal('4000', 'lost');
    const r = (await c.get('/reports/deals-by-stage')).body;
    expect(r.totals).toEqual({ deals: 4, openAmount: '120.50', wonAmount: '300.00', lostAmount: '4000.00' });
  });

  it('the team’s target is only shown next to everybody’s sales', async () => {
    const { c } = await signup();
    const rep = await inviteUser(c, 'Sales rep', 'Rita');
    const month = new Date().toISOString().slice(0, 7);
    await c.put('/targets', { month, targets: [{ userId: rep.id, amount: '1000' }, { userId: null, amount: '12000' }] });
    const role = (await c.get('/roles')).body.data.find((r: { name: string }) => r.name === 'Sales rep');
    await c.patch(`/roles/${role.id}`, { grants: { ...role.grants, deal: { ...role.grants.deal, view: 'own' } } });
    const [hers, admins] = [(await rep.c.get(`/targets?month=${month}`)).body, (await c.get(`/targets?month=${month}`)).body];
    expect(hers.team.target).toBeNull();
    expect(hers.people).toMatchObject([{ userId: rep.id, target: '1000.00', myTeam: true }]);
    expect(admins.team.target).toBe('12000.00');
  });
});
