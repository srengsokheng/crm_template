/** What the lists, the board, the search and the reports can tell about deals: columns, time in a stage, lost reasons. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

let c: Client;
let me: number;
let rep: Awaited<ReturnType<typeof inviteUser>>;
beforeAll(async () => { ({ c } = await signup()); me = (await c.get('/auth/me')).body.user.id; rep = await inviteUser(c, 'Sales rep'); });
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const titles = (r: { body: { data: { title: string }[] } }) => r.body.data.map((d) => d.title);

describe('custom fields as columns', () => {
  it('come with ?custom=1 on every record list, and never when the role may not see them', async () => {
    const roles = (await c.get('/roles')).body.data as { id: number; name: string }[];
    const bodies = { deal: { title: 'Lamps' }, lead: { title: 'Asks for lamps' }, contact: { firstName: 'Dara' }, company: { name: 'Lamp shop' } } as const;
    const paths = { deal: 'deals', lead: 'leads', contact: 'contacts', company: 'companies' } as const;
    const rules: Record<string, Record<string, string>> = {};
    const keys: Record<string, [string, string]> = {};
    for (const entity of ['deal', 'lead', 'contact', 'company'] as const) {
      const area = (await c.post('/fields', { entityType: entity, label: 'Area', type: 'text' })).body.key as string;
      const margin = (await c.post('/fields', { entityType: entity, label: 'Margin', type: 'number' })).body.key as string;
      rules[entity] = { [`custom.${margin}`]: 'hidden' }; keys[entity] = [area, margin];
      expect((await c.post(`/${paths[entity]}`, { ...bodies[entity], ownerId: rep.id, custom: { [area]: 'Toul Kork', [margin]: 30 } })).status).toBe(201);
    }
    expect((await c.patch(`/roles/${roles.find((r) => r.name === 'Sales rep')!.id}`, { fieldRules: rules })).status).toBe(200);
    for (const entity of ['deal', 'lead', 'contact', 'company'] as const) {
      const [area, margin] = keys[entity];
      expect((await c.get(`/${paths[entity]}`)).body.data[0], entity).not.toHaveProperty('custom');
      expect((await c.get(`/${paths[entity]}?custom=1`)).body.data[0].custom, entity).toEqual({ [area]: 'Toul Kork', [margin]: 30 });
      expect((await rep.c.get(`/${paths[entity]}?custom=1`)).body.data[0].custom, entity).toEqual({ [area]: 'Toul Kork' });
    }
  });
});

describe('deals', () => {
  it('that are stuck: sorted by and filtered on the days in their stage; closed ones don’t count', async () => {
    const deal = async (title: string, days: number) => {
      const id = (await c.post('/deals', { title })).body.id as number;
      await q(sql`UPDATE deals SET stage_changed_at = now() - make_interval(days => ${days}, hours => 1) WHERE id = ${id}`);
      return id;
    };
    await deal('Stuck', 20); await deal('Moving', 3);
    const lost = await deal('Lost long ago', 40);
    await c.post(`/deals/${lost}/close`, { outcome: 'lost' });
    await q(sql`UPDATE deals SET stage_changed_at = now() - interval '40 days' WHERE id = ${lost}`);
    expect(titles(await c.get('/deals?filter=daysInStage:min:14'))).toEqual(['Stuck']);
    expect(titles(await c.get('/deals?filter=daysInStage:min:3,daysInStage:max:19'))).toEqual(['Moving']);
    expect(titles(await c.get('/deals?sort=inStage')).slice(0, 2)).toEqual(['Stuck', 'Moving']);
    const board = (await c.get('/deals/board?filter=daysInStage:min:14')).body;
    expect(board.deals.map((d: { title: string }) => d.title)).toEqual(['Stuck']);
    expect((await c.get('/leads?filter=daysInStage:min:14')).body.data).toEqual([]);
  });

  it('that were lost say why in the list, the export, a filter and a report', async () => {
    const reason = (await c.get('/meta')).body.dictionaries.find((d: { kind: string }) => d.kind === 'lost_reason') as { id: number; label: string };
    const { c: o } = await signup();
    const own = (await o.get('/meta')).body.dictionaries.find((d: { kind: string }) => d.kind === 'lost_reason') as { id: number; label: string };
    for (const [title, amount, lostReasonId] of [['One', '10', own.id], ['Two', '20', own.id], ['Three', '50', null]] as const) {
      const id = (await o.post('/deals', { title, amount })).body.id;
      expect((await o.post(`/deals/${id}/close`, { outcome: 'lost', lostReasonId, lostNote: title === 'Two' ? 'Found it cheaper' : null })).status).toBe(200);
    }
    expect(titles(await o.get(`/deals?filter=lostReasonId:any:${own.id}&sort=title`))).toEqual(['One', 'Two']);
    expect((await o.get('/deals?sort=title')).body.data.map((d: { lostReason: string | null }) => d.lostReason)).toEqual([own.label, null, own.label]);
    const csv = (await o.get('/deals?format=csv')).body as string;
    expect(csv.split('\n')[0]).toContain('Lost reason,Lost note');
    expect(csv).toContain(`${own.label},Found it cheaper`);
    const report = (await o.get('/reports/lost-reasons')).body;
    expect(report.rows).toEqual([{ reason: own.label, deals: 2, share: 66.7, lostAmount: '30.00' }, { reason: 'No reason given', deals: 1, share: 33.3, lostAmount: '50.00' }]);
    expect(report.totals).toEqual({ deals: 3, lostAmount: '80.00' });
    // Another workspace's reason finds nothing here.
    expect(titles(await o.get(`/deals?filter=lostReasonId:any:${reason.id}`))).toEqual([]);
    // Nothing lost in the period: an empty report, not an error.
    expect((await o.get('/reports/lost-reasons?from=2020-01-01&to=2020-01-31')).body).toMatchObject({ rows: [], totals: { deals: 0, lostAmount: '0.00' } });
  });

  it('are found by their customer in the search on top, within what the person may see', async () => {
    const company = (await c.post('/companies', { name: 'Mekong Hotel' })).body.id;
    const contact = (await c.post('/contacts', { firstName: 'Bopha', lastName: 'Sim' })).body.id;
    await c.post('/deals', { title: '40 chairs', companyId: company, contactIds: [contact] });
    const deals = async (who: Client, term: string) => (await who.get(`/search?q=${encodeURIComponent(term)}`)).body.data.filter((x: { type: string }) => x.type === 'deal');
    expect(await deals(c, 'mekong')).toMatchObject([{ title: '40 chairs', subtitle: expect.stringContaining('Mekong Hotel') }]);
    expect(await deals(c, 'bopha sim')).toMatchObject([{ title: '40 chairs' }]);
    expect(await deals(rep.c, 'mekong')).toEqual([]); // a rep sees their own deals only
  });

  it('say whose next step it is, and the calendar whose deal', async () => {
    const id = (await c.post('/deals', { title: 'Shared', expectedCloseDate: '2027-03-10' })).body.id;
    await c.post('/activities', { kind: 'task', subject: 'Measure the room', dueAt: '2027-03-09T03:00:00Z', assigneeId: rep.id, links: [{ entityType: 'deal', entityId: id }] });
    const row = (await c.get('/deals/board')).body.deals.find((d: { id: number }) => d.id === id);
    expect(row).toMatchObject({ ownerId: me, nextActivity: { subject: 'Measure the room', assigneeId: rep.id, assigneeName: 'Rep' } });
    const days = 'from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z&fromDate=2027-03-01&toDate=2027-03-31';
    const all = (await c.get(`/calendar?${days}&assigneeId=all`)).body;
    expect(all.deals).toMatchObject([{ title: 'Shared', ownerName: expect.any(String) }]);
    expect(all.activities).toHaveLength(1);
    const reps = (await c.get(`/calendar?${days}&assigneeId=${rep.id}`)).body;
    expect([reps.activities.length, reps.deals.length]).toEqual([1, 0]);
  });
});
