import { afterAll, describe, expect, it } from 'vitest';
import { q, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('settings say what is wrong next to the field', () => {
  it('a rule: missing and impossible values are named by field', async () => {
    const { c, dealPipeline, stage } = await signup();
    const base = { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created' };
    const wrong = async (rule: object) => { const r = await c.post('/automation-rules', { ...base, ...rule }); expect(r.status, JSON.stringify(r.body)).toBe(400); return r.body.error; };
    expect(await wrong({ action: 'create_activity', config: { subject: ' ', dueInDays: 1.5 } })).toMatchObject({
      message: 'Enter a subject for the activity', fields: { 'config.subject': 'Enter a subject for the activity', 'config.dueInDays': 'Use a whole number from 0 to 365' } });
    expect((await wrong({ action: 'add_note', config: { text: 'About {{titel}}' } })).fields).toEqual({ 'config.text': 'There is no {{titel}}. Use {{title}}, {{amount}} or {{owner}}' });
    expect((await wrong({ action: 'notify', config: { userId: 'owner' } })).fields).toEqual({ 'config.message': 'Enter a title or a message' });
    expect((await wrong({ action: 'assign_owner', config: { mode: 'round_robin' } })).fields).toEqual({ 'config.teamId': 'Choose a team' });
    expect((await wrong({ action: 'webhook', config: { url: 'https://hooks.example.com/x' } })).fields['config.url']).toContain('allow-list');
    expect((await wrong({ action: 'add_note', config: { text: 'Big' }, conditions: [{ field: 'amount', op: 'gt', value: '' }] })).fields).toEqual({ conditions: 'Enter the value the condition compares with' });
    const id = stage(dealPipeline, 'Proposal').id;
    expect((await wrong({ trigger: 'stage_entered', stageId: id, action: 'move_stage', config: { stageId: id } })).fields).toEqual({ 'config.stageId': 'Choose another stage than the one that starts the rule' });
  });

  it('a rule saved with less care before can still be switched off, but not saved again as it is', async () => {
    const { c, dealPipeline } = await signup();
    const rule = (await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action: 'add_note', config: { text: 'Hello' } })).body;
    await q(sql`UPDATE automation_rules SET config = ${JSON.stringify({ text: 'Hi {{nobody}}' })}::jsonb WHERE id = ${rule.id}`);
    expect((await c.patch(`/automation-rules/${rule.id}`, { isEnabled: false })).body.isEnabled).toBe(false);
    expect((await c.patch(`/automation-rules/${rule.id}`, { config: { text: 'Hi {{nobody}}' } })).status).toBe(400);
  });

  it('no two stages of a pipeline, choices of a list or product categories with the same name', async () => {
    const { c, dealPipeline, stage } = await signup();
    const taken = async (r: Promise<{ status: number; body: any }>) => { const { status, body } = await r; expect(status).toBe(400); return body.error.fields; };
    const stages = `/pipelines/${dealPipeline.id}/stages`;
    expect(await taken(c.post(stages, { name: 'proposal', kind: 'open', color: 'sky' }))).toEqual({ name: 'There is already a stage with this name' });
    const mine = stage(dealPipeline, 'Proposal');
    expect(await taken(c.patch(`/stages/${mine.id}`, { name: 'Won' }))).toEqual({ name: 'There is already a stage with this name' });
    expect((await c.patch(`/stages/${mine.id}`, { name: 'PROPOSAL', color: mine.color })).status).toBe(200); // its own name, written differently
    // The same name in another pipeline is no problem.
    const other = (await c.post('/pipelines', { entityType: 'deal', name: 'Service' })).body;
    for (const url of [stages, `/pipelines/${other.id}/stages`]) expect((await c.post(url, { name: 'Fitting', kind: 'open', color: 'sky' })).status).toBe(201);

    const first = (await c.post('/dictionaries', { kind: 'lead_source', label: 'Trade fair' })).body;
    expect(await taken(c.post('/dictionaries', { kind: 'lead_source', label: 'trade fair' }))).toEqual({ label: 'There is already a choice with this name' });
    expect((await c.post('/dictionaries', { kind: 'industry', label: 'Trade fair' })).status).toBe(201);
    const second = (await c.post('/dictionaries', { kind: 'lead_source', label: 'Radio' })).body;
    expect(await taken(c.patch(`/dictionaries/${second.id}`, { label: 'Trade Fair' }))).toEqual({ label: 'There is already a choice with this name' });
    expect((await c.patch(`/dictionaries/${first.id}`, { label: 'Trade Fair' })).status).toBe(200);

    await c.post('/product-categories', { name: 'Arms' });
    expect(await taken(c.post('/product-categories', { name: 'arms' }))).toEqual({ name: 'There is already a category with this name' });
  });

  it('another workspace’s names do not count', async () => {
    const a = await signup(), b = await signup();
    await a.c.post('/product-categories', { name: 'Shared name' });
    await a.c.post('/dictionaries', { kind: 'lead_source', label: 'Shared name' });
    expect((await b.c.post('/product-categories', { name: 'Shared name' })).status).toBe(201);
    expect((await b.c.post('/dictionaries', { kind: 'lead_source', label: 'Shared name' })).status).toBe(201);
  });

  it('a website for the chat can be pasted as people know it', async () => {
    const { c } = await signup();
    const chat = (await c.post('/channels', { kind: 'webchat', name: 'Shop' })).body;
    const saved = await c.patch(`/channels/${chat.id}`, { allowedOrigins: ['www.example.com/contact', 'https://shop.example.com/', 'http://localhost:5173'] });
    expect(saved.body.config.allowedOrigins).toEqual(['https://www.example.com', 'https://shop.example.com', 'http://localhost:5173']);
    const wrong = await c.patch(`/channels/${chat.id}`, { allowedOrigins: ['www.example.com', 'my shop'] });
    expect(wrong.body.error.fields).toEqual({ 'allowedOrigins.1': 'Not a website: my shop. Use an address like https://www.example.com' });
  });
});
