 
import { afterAll, describe, expect, it } from 'vitest';
import { evaluateConditions, sendReminders } from '../src/automation/engine.ts';
import { q, sql } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { drainJobs, getApp, inviteUser, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const drain = (now?: Date) => drainJobs(now);

describe('automation', () => {
  it('creates a follow-up task when a deal enters a stage', async () => {
    const { c, dealPipeline, stage } = await signup();
    const rule = await c.post('/automation-rules', {
      entityType: 'deal', pipelineId: dealPipeline.id, stageId: stage(dealPipeline, 'Proposal').id, trigger: 'stage_entered',
      action: 'create_activity', config: { kind: 'task', subject: 'Send proposal for {{title}}', dueInDays: 1, assignTo: 'owner' },
    });
    expect(rule.status).toBe(201);
    const d = (await c.post('/deals', { title: 'Robots', amount: '900' })).body;
    await drain();
    expect((await c.get(`/timeline/deal/${d.id}`)).body.upcoming).toHaveLength(0);
    await c.post(`/deals/${d.id}/move`, { stageId: stage(dealPipeline, 'Proposal').id });
    await drain();
    const tl = (await c.get(`/timeline/deal/${d.id}`)).body;
    expect(tl.upcoming.map((a: any) => a.subject)).toEqual(['Send proposal for Robots']);
    const runs = (await c.get(`/automation-runs/deal/${d.id}`)).body.data;
    expect(runs[0]).toMatchObject({ status: 'success', action: 'create_activity' });
  });

  it('an activity “due in 0 days” is due today and not overdue at once', async () => {
    const { c, dealPipeline } = await signup();
    // Working hours that ended a minute after midnight: the end of the day has passed.
    expect((await c.patch('/workspace', { timezone: 'Asia/Phnom_Penh', workingHours: { days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '00:01' } })).status).toBe(200);
    expect((await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action: 'create_activity',
      config: { kind: 'call', subject: 'First call', dueInDays: 0, assignTo: 'owner' } })).status).toBe(201);
    const deal = (await c.post('/deals', { title: 'Lamp' })).body;
    await drain();
    const [a] = (await c.get(`/timeline/deal/${deal.id}`)).body.upcoming;
    expect(a.subject).toBe('First call');
    expect(Date.parse(a.dueAt) - Date.now()).toBeGreaterThan(55 * 60_000);
  });

  it('delays rules and skips them if the deal left the stage; respects conditions', async () => {
    const { c, dealPipeline, stage } = await signup();
    await c.post('/automation-rules', {
      entityType: 'deal', pipelineId: dealPipeline.id, stageId: stage(dealPipeline, 'Qualified').id, trigger: 'stage_entered',
      delayMinutes: 60, action: 'add_note', config: { text: 'Still qualified after an hour' },
    });
    await c.post('/automation-rules', {
      entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', conditions: [{ field: 'amount', op: 'gt', value: 10000 }],
      action: 'add_note', config: { text: 'Big deal: {{amount}}' },
    });
    const stay = (await c.post('/deals', { title: 'Stays', amount: '50000', stageId: stage(dealPipeline, 'Qualified').id })).body;
    const leave = (await c.post('/deals', { title: 'Leaves', amount: '10', stageId: stage(dealPipeline, 'Qualified').id })).body;
    await drain();
    await c.post(`/deals/${leave.id}/move`, { stageId: stage(dealPipeline, 'Proposal').id });
    const notes = async (id: number) => (await c.get(`/timeline/deal/${id}`)).body.items.filter((i: any) => i.type === 'note').map((i: any) => i.data.body);
    expect(await notes(stay.id)).toEqual(['Big deal: USD 50,000']);
    expect(await notes(leave.id)).toEqual([]);
    await drain(new Date(Date.now() + 61 * 60_000)); // time-travel past the delay
    expect((await notes(stay.id)).sort()).toEqual(['Big deal: USD 50,000', 'Still qualified after an hour']);
    expect(await notes(leave.id)).toEqual([]);
    const runs = (await c.get(`/automation-runs/deal/${leave.id}`)).body.data.map((r: any) => r.status).sort();
    expect(runs).toEqual(['skipped', 'skipped']);
  });

  it('moves stages and assigns owners round-robin without infinite loops', async () => {
    const { c, dealPipeline, stage } = await signup();
    const r1 = await inviteUser(c, 'Sales rep', 'R1');
    const r2 = await inviteUser(c, 'Sales rep', 'R2');
    const team = (await c.post('/teams', { name: 'Round', memberIds: [r1.id, r2.id] })).body;
    await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action: 'assign_owner', config: { mode: 'round_robin', teamId: team.id } });
    // Ping-pong rules: New → Qualified → New … must stop at the depth guard.
    await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, stageId: stage(dealPipeline, 'New').id, trigger: 'stage_entered', action: 'move_stage', config: { stageId: stage(dealPipeline, 'Qualified').id } });
    await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, stageId: stage(dealPipeline, 'Qualified').id, trigger: 'stage_entered', action: 'move_stage', config: { stageId: stage(dealPipeline, 'New').id } });
    const a = (await c.post('/deals', { title: 'A' })).body;
    const b = (await c.post('/deals', { title: 'B' })).body;
    for (let i = 0; i < 12; i++) await drain();
    const owners = [(await c.get(`/deals/${a.id}`)).body.ownerId, (await c.get(`/deals/${b.id}`)).body.ownerId].sort();
    expect(owners).toEqual([r1.id, r2.id].sort());
    const pending = await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox_events WHERE processed_at IS NULL`);
    expect(pending[0].n).toBe(0);
    const moves = (await c.get(`/history/deal/${a.id}`)).body.data.filter((h: any) => h.action === 'stage_changed').length;
    expect(moves).toBeLessThanOrEqual(6);
  });

  it('compares amounts, dates, choices and check boxes the way people mean it', () => {
    const rec = { amount: '100.00', probability: 25, source_id: 7, expected_close_date: '2027-01-31', custom: { segment: 'o1', tags: ['o1', 'o2'], start: '2027-02-01', budget: '1500', zip: '007' } };
    const is = (field: string, op: string, value?: unknown) => evaluateConditions(rec, [{ field, op, value }]);
    expect([is('amount', 'eq', '100'), is('amount', 'neq', '100'), is('amount', 'gt', '99.5'), is('amount', 'lt', 1000), is('amount', 'gt', '100')]).toEqual([true, false, true, true, false]);
    expect([is('probability', 'eq', '25'), is('sourceId', 'eq', 7), is('sourceId', 'neq', 8)]).toEqual([true, true, true]);
    expect([is('custom.segment', 'eq', 'o1'), is('custom.segment', 'eq', 'o2')]).toEqual([true, false]);
    expect([is('custom.tags', 'eq', 'o2'), is('custom.tags', 'neq', 'o2'), is('custom.tags', 'eq', 'o3'), is('custom.tags', 'neq', 'o3')]).toEqual([true, false, false, true]); // includes / doesn't include
    expect([is('custom.start', 'gt', '2027-01-31'), is('custom.start', 'lt', '2027-01-31'), is('custom.start', 'eq', '2027-02-01'), is('expectedCloseDate', 'lt', '2027-02-01')]).toEqual([true, false, true, true]);
    expect([is('custom.budget', 'gt', '900'), is('custom.zip', 'eq', '7')]).toEqual([true, false]); // a code isn't a number
    expect([is('custom.vip', 'eq', false), is('custom.vip', 'eq', true), is('custom.vip', 'empty')]).toEqual([true, false, true]); // never ticked
    expect([is('custom.gone', 'gt', 5), is('custom.gone', 'lt', 5), is('custom.segment', 'gt', 'a')]).toEqual([false, false, false]);
  });

  it('refuses a rule whose value the field would never accept', async () => {
    const { c, dealPipeline, leadPipeline } = await signup();
    const stranger = await signup();
    const seg = (await c.post('/fields', { entityType: 'deal', label: 'Segment', type: 'select', options: [{ id: 'ent', label: 'Enterprise' }, { id: 'smb', label: 'Small' }] })).body;
    const who = (await c.post('/fields', { entityType: 'deal', label: 'Engineer', type: 'user' })).body;
    const set = (field: string, value: unknown, entityType = 'deal') => c.post('/automation-rules', { entityType, pipelineId: entityType === 'deal' ? dealPipeline.id : leadPipeline.id, trigger: 'created', action: 'update_field', config: { field, value } });
    for (const [field, value] of [['visibility', 'Private'], ['visibility', ''], ['probability', 'high'], ['probability', 120], [`custom.${seg.key}`, 'Enterprise'], [`custom.${who.key}`, stranger.me.user.id], ['custom.unknown', 'x'], ['ownerId', 1]] as const) {
      expect((await set(field, value)).status, `${field} = ${value}`).toBe(400);
    }
    expect((await set('probability', 50, 'lead')).status).toBe(400);
    for (const [field, value] of [['visibility', 'private'], ['probability', 40], ['probability', ''], [`custom.${seg.key}`, seg.options[0].id], [`custom.${seg.key}`, ''], ['description', '']] as const) {
      expect((await set(field, value)).status, `${field} = ${value}`).toBe(201);
    }
    const when = (conditions: unknown[]) => c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action: 'add_note', config: { text: 'Big one' }, conditions });
    expect((await when([{ field: 'amount', op: 'gt', value: '' }])).status).toBe(400);
    expect((await when([{ field: 'amount', op: 'empty' }])).status).toBe(201);
    const deal = (await c.post('/deals', { title: 'New', probability: 70, custom: { [seg.key]: seg.options[1].id }, description: 'x' })).body;
    for (let i = 0; i < 3; i++) await drain();
    const runs = (await c.get(`/automation-runs/deal/${deal.id}`)).body.data;
    expect(runs.filter((r: any) => r.status === 'failed')).toEqual([]);
    expect(runs.length).toBe(7);
  });

  it('names only people of its own workspace, also when someone left since', async () => {
    const { c, dealPipeline, dict } = await signup();
    const stranger = (await signup()), rep = await inviteUser(c, 'Sales rep', 'Leaver');
    const rule = (action: string, config: Record<string, unknown>) => c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action, config });
    const foreign = stranger.me.user.id, foreignSource = stranger.dict('lead_source')[0].id;
    expect((await rule('assign_owner', { userId: foreign })).status).toBe(400);
    expect((await rule('notify', { userId: foreign, message: 'x' })).status).toBe(400);
    expect((await rule('create_activity', { assignTo: foreign, subject: 'x' })).status).toBe(400);
    expect((await rule('update_field', { field: 'sourceId', value: foreignSource })).status).toBe(400);
    expect((await rule('update_field', { field: 'sourceId', value: dict('lead_source')[0].id })).status).toBe(201);
    const mine = await rule('assign_owner', { userId: rep.id });
    expect(mine.status).toBe(201);
    expect((await c.patch(`/automation-rules/${mine.body.id}`, { config: { userId: foreign } })).status).toBe(400);

    expect((await c.patch(`/users/${rep.id}`, { status: 'disabled' })).status).toBe(200);
    const deal = (await c.post('/deals', { title: 'New' })).body;
    for (let i = 0; i < 3; i++) await drain();
    expect((await c.get(`/deals/${deal.id}`)).body.ownerId).toBe(deal.ownerId);
    expect((await c.get(`/automation-runs/deal/${deal.id}`)).body.data.map((r: any) => r.message)).toContain('The person this rule names is no longer in the workspace');
    expect((await c.patch(`/automation-rules/${mine.body.id}`, { isEnabled: false })).body.isEnabled).toBe(false);
  });

  it('validates rule configuration', async () => {
    const { c, dealPipeline, leadPipeline } = await signup();
    expect((await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'stage_entered', action: 'add_note', config: { text: 'x' } })).status).toBe(400);
    expect((await c.post('/automation-rules', { entityType: 'deal', pipelineId: leadPipeline.id, trigger: 'created', action: 'add_note', config: { text: 'x' } })).status).toBe(400);
    expect((await c.post('/automation-rules', { entityType: 'deal', pipelineId: dealPipeline.id, trigger: 'created', action: 'create_activity', config: {} })).status).toBe(400);
  });

  it('sends due reminders as notifications', async () => {
    const { c } = await signup();
    const due = new Date(Date.now() + 30 * 60_000).toISOString();
    await c.post('/activities', { kind: 'meeting', subject: 'Demo with Globex', dueAt: due, reminderMinutesBefore: 15 });
    await sendReminders(new Date());
    expect((await c.get('/notifications')).body.unread).toBe(0);
    await sendReminders(new Date(Date.now() + 20 * 60_000));
    const n = (await c.get('/notifications')).body;
    expect(n.unread).toBe(1);
    expect(n.data[0].title).toBe('Reminder: Demo with Globex');
    await sendReminders(new Date(Date.now() + 25 * 60_000));
    expect((await c.get('/notifications')).body.unread).toBe(1); // not sent twice
    await c.post('/notifications/read', {});
    expect((await c.get('/notifications')).body.unread).toBe(0);
  });
});
