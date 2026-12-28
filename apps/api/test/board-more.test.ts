import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { boardLimits } from '../src/lib/list.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const perStage = (rows: { stageId: number }[]) => rows.reduce<Record<number, number>>((m, r) => ({ ...m, [r.stageId]: (m[r.stageId] ?? 0) + 1 }), {});

describe('Kanban "Show more" (per-column limits)', () => {
  it('parses and caps the limits', () => {
    expect(boardLimits({})).toEqual({ limit: 50, stageIds: [], limits: [] });
    expect(boardLimits({ limit: '9999', more: '7:100' })).toEqual({ limit: 500, stageIds: [7], limits: [500] });
    // Never below the default, never above 500; junk ignored.
    expect(boardLimits({ more: '1:10,2:100,3:9999,x:1,4:,;DROP' })).toEqual({ limit: 50, stageIds: [1, 2, 3], limits: [50, 100, 500] });
  });

  it('deals: one column shows more, the others keep the default; counts stay whole', async () => {
    const { c, dealPipeline } = await signup();
    const [a, b] = dealPipeline.stages.filter((s: any) => s.kind === 'open');
    for (let i = 0; i < 5; i++) await c.post('/deals', { title: `A${i}`, pipelineId: dealPipeline.id, stageId: a.id });
    for (let i = 0; i < 3; i++) await c.post('/deals', { title: `B${i}`, pipelineId: dealPipeline.id, stageId: b.id });
    const base = (await c.get(`/deals/board?pipelineId=${dealPipeline.id}&limit=2`)).body;
    expect(perStage(base.deals)).toEqual({ [a.id]: 2, [b.id]: 2 });
    expect(base.stats.find((s: any) => s.stageId === a.id).count).toBe(5);
    const more = (await c.get(`/deals/board?pipelineId=${dealPipeline.id}&limit=2&more=${a.id}:4`)).body;
    expect(perStage(more.deals)).toEqual({ [a.id]: 4, [b.id]: 2 });
    // Newest-moved first, and the extra cards continue the same order.
    expect(more.deals.filter((d: any) => d.stageId === a.id).slice(0, 2).map((d: any) => d.id)).toEqual(base.deals.filter((d: any) => d.stageId === a.id).map((d: any) => d.id));
  });

  it('leads: the same', async () => {
    const { c, leadPipeline } = await signup();
    const [a] = leadPipeline.stages.filter((s: any) => s.kind === 'open');
    for (let i = 0; i < 4; i++) await c.post('/leads', { title: `L${i}`, stageId: a.id });
    expect((await c.get('/leads/board?limit=1')).body.leads).toHaveLength(1);
    expect((await c.get(`/leads/board?limit=1&more=${a.id}:3`)).body.leads).toHaveLength(3);
  });
});

describe('weighted sums on the deal board', () => {
  it('each amount × the deal’s own chance, in the base currency; won deals are not in the total; same as the dashboard', async () => {
    const { c, dealPipeline, stage } = await signup();
    await c.post('/exchange-rates', { currency: 'EUR', rate: '1.10', validFrom: '2020-01-01' });
    const add = async (title: string, amount: string | undefined, stageName: string, extra = {}) => (await c.post('/deals', { title, amount, stageId: stage(dealPipeline, stageName).id, ...extra })).body;
    await add('Half', '1000.01', 'Proposal'); // the stage's 50%
    await add('Own chance', '200', 'Proposal', { probability: 80 });
    await add('Euro', '100', 'Qualified', { currency: 'EUR' }); // 110 at 25%
    await add('No value', undefined, 'Qualified');
    const won = await add('Won', '9999', 'New');
    await c.post(`/deals/${won.id}/close`, { outcome: 'won' });

    const board = (await c.get('/deals/board')).body;
    const stat = (name: string) => board.stats.find((s: any) => s.stageId === stage(dealPipeline, name).id);
    expect(stat('Proposal')).toMatchObject({ sum: '1200.01', weighted: '660.01' }); // 500.005 + 160, rounded once
    expect(stat('Qualified')).toMatchObject({ count: 2, sum: '110.00', weighted: '27.50' });
    expect(board.total).toEqual({ sum: '1310.01', weighted: '687.51' });
    const { kpis } = (await c.get('/dashboard')).body;
    expect([kpis.openAmount, kpis.weightedAmount]).toEqual([board.total.sum, board.total.weighted]);

    expect((await c.get('/deals/board?q=Own')).body.total).toEqual({ sum: '200.00', weighted: '160.00' });
    expect((await c.get('/deals/board?q=nothing')).body.total).toEqual({ sum: '0', weighted: '0.00' });
  });

  it('counts only the deals a person may see', async () => {
    const { c } = await signup();
    await c.post('/roles', { name: 'Own deals', grants: { deal: { view: 'own', create: 'own' } } });
    const rep = await inviteUser(c, 'Own deals');
    await c.post('/deals', { title: 'Hidden', amount: '5000' });
    await rep.c.post('/deals', { title: 'Mine', amount: '100' });
    expect((await rep.c.get('/deals/board')).body.total).toEqual({ sum: '100.00', weighted: '10.00' });
  });
});
