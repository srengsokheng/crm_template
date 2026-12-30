/** Small things people tripped over: empty quotes, activities made twice, what a document knows about its deal. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q1, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { drainJobs, getApp, signup, type Client } from './helpers.ts';

let c: Client;
beforeAll(async () => { ({ c } = await signup()); });
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('a quote from a deal', () => {
  it('starts with one line for the deal’s amount when it has no products', async () => {
    const deal = (await c.post('/deals', { title: 'Office lighting', amount: '740' })).body;
    const doc = (await c.post(`/deals/${deal.id}/documents`, { kind: 'quote' })).body;
    expect(doc.items).toMatchObject([{ name: 'Office lighting', unitPrice: '740.00' }]);
    expect(doc.total).toBe('740.00');
  });
  it('takes the products when there are some, and stays empty when there is nothing to take', async () => {
    const deal = (await c.post('/deals', { title: 'Chairs', amount: '999' })).body;
    await c.put(`/deals/${deal.id}/line-items`, { items: [{ name: 'Chair', unitPrice: '25', quantity: 4 }] });
    const doc = (await c.post(`/deals/${deal.id}/documents`, { kind: 'invoice' })).body;
    expect(doc.items.map((i: { name: string }) => i.name)).toEqual(['Chair']);
    expect(doc.total).toBe('100.00');
    const none = (await c.post('/deals', { title: 'Nothing yet' })).body;
    expect((await c.post(`/deals/${none.id}/documents`, { kind: 'quote' })).body.items).toEqual([]);
  });
  it('knows whether its deal is still open', async () => {
    const deal = (await c.post('/deals', { title: 'Curtains', amount: '80' })).body;
    const doc = (await c.post(`/deals/${deal.id}/documents`, { kind: 'quote' })).body;
    expect((await c.get(`/documents/${doc.id}`)).body).toMatchObject({ dealStatus: 'open', dealStageId: deal.stageId });
    await c.post(`/deals/${deal.id}/close`, { outcome: 'won' });
    expect((await c.get(`/documents/${doc.id}`)).body.dealStatus).toBe('won');
  });
});

describe('an automatic activity', () => {
  it('isn’t made again while the same one waits; once it is done, it is', async () => {
    const p = (await c.get('/meta')).body.pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
    const [first, second] = p.stages;
    expect((await c.post('/automation-rules', { entityType: 'deal', pipelineId: p.id, stageId: second.id, trigger: 'stage_entered', action: 'create_activity', name: 'Call',
      config: { kind: 'call', subject: 'Call about {{title}}', dueInDays: 1 } })).status).toBe(201);
    const deal = (await c.post('/deals', { title: 'Garden lamps' })).body.id;
    const enter = async () => { await c.post(`/deals/${deal}/move`, { stageId: first.id }); await c.post(`/deals/${deal}/move`, { stageId: second.id }); await drainJobs(); };
    const calls = async () => (await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM activities a JOIN activity_links l ON l.activity_id = a.id WHERE l.entity_type = 'deal' AND l.entity_id = ${deal} AND a.kind = 'call'`))!.n;
    await enter(); expect(await calls()).toBe(1);
    await enter(); expect(await calls()).toBe(1);
    const id = (await q1<{ id: number }>(sql`SELECT a.id FROM activities a JOIN activity_links l ON l.activity_id = a.id WHERE l.entity_type = 'deal' AND l.entity_id = ${deal}`))!.id;
    expect((await c.patch(`/activities/${id}`, { status: 'done' })).status).toBe(200);
    await enter(); expect(await calls()).toBe(2);
  });
});
