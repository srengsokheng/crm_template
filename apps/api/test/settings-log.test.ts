import { afterAll, describe, expect, it } from 'vitest';
import { processJobs, processOutbox } from '../src/automation/engine.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

// The audit log says it has changes to settings too: every one of them, in words, with the old and the new value, and no keys.
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

type Client = Awaited<ReturnType<typeof signup>>['c'];
type Entry = { action: string; entityType: string; title: string; changes: Record<string, unknown>; actorName: string };
const log = async (c: Client, query = 'entityType=settings'): Promise<Entry[]> => (await c.get(`/audit-log?${query}&pageSize=100`)).body.data;
const newest = async (c: Client) => (await log(c))[0];

describe('settings in the audit log', () => {
  it('pipelines, stages, fields and lists: old and new value, and what happened to the deals of a deleted stage', async () => {
    const { c } = await signup();
    const p = (await c.get('/meta')).body.pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
    const stage = (await c.post(`/pipelines/${p.id}/stages`, { name: 'Site visit', color: 'blue', probability: 40 })).body;
    expect(await newest(c)).toMatchObject({ action: 'created', entityType: 'stage', title: 'Site visit', changes: { _in: p.name, Probability: [null, '40%'] } });
    await c.patch(`/stages/${stage.id}`, { name: 'Visit', probability: 45 });
    expect((await newest(c)).changes).toEqual({ _name: 'Visit', _in: p.name, _order: ['Name', 'Probability'], Name: ['Site visit', 'Visit'], Probability: ['40%', '45%'] });
    await c.patch(`/stages/${stage.id}`, { name: 'Visit' }); // nothing changed: nothing to tell
    expect((await log(c)).filter((e) => e.action === 'updated')).toHaveLength(1);
    await c.post('/deals', { title: 'Fit-out', stageId: stage.id });
    const first = p.stages[0];
    await c.del(`/stages/${stage.id}`, { moveToStageId: first.id });
    expect(await newest(c)).toMatchObject({ action: 'deleted', title: 'Visit', changes: { '1 record moved to': [null, first.name] } });

    const order = p.stages.map((s: { id: number }) => s.id);
    await c.post(`/pipelines/${p.id}/stages/reorder`, { ids: [order[1], order[0], ...order.slice(2)] });
    const moved = (await newest(c)).changes.Stages as string[];
    expect(moved[1].split(', ').slice(0, 2)).toEqual(moved[0].split(', ').slice(0, 2).reverse());

    const field = (await c.post('/fields', { entityType: 'deal', label: 'Budget code', type: 'select', options: [{ id: 'a', label: 'A' }] })).body;
    expect(field.id).toBeGreaterThan(0);
    await c.patch(`/fields/${field.id}`, { required: 'always' });
    expect(await newest(c)).toMatchObject({ entityType: 'field', title: 'Budget code', changes: { Required: ['never', 'always'], _in: 'Deals' } });
    const choice = (await c.post('/dictionaries', { kind: 'lost_reason', label: 'Too far' })).body;
    await c.patch(`/dictionaries/${choice.id}`, { isActive: false });
    expect(await newest(c)).toMatchObject({ entityType: 'list_choice', title: 'Too far', changes: { 'In use': ['yes', 'no'], _in: 'Lost reasons' } });
  });

  it('people, roles and teams: who may do what is written down with names', async () => {
    const { c, me } = await signup();
    const roles = (await c.get('/roles')).body.data as { id: number; name: string }[];
    const rep = roles.find((r) => r.name === 'Sales rep')!, viewer = roles.find((r) => r.name === 'Viewer')!;
    await c.post('/users/invite', { email: `new-${me.user.id}@example.com`, name: 'Bora', roleId: rep.id });
    const invited = await newest(c);
    expect(invited).toMatchObject({ action: 'created', entityType: 'user', title: 'Bora', actorName: me.user.name, changes: { Role: [null, 'Sales rep'], Status: [null, 'invited'] } });
    expect(JSON.stringify(invited)).not.toMatch(/token|invite\//);
    const rita = await inviteUser(c, 'Sales rep', 'Rita');
    expect((await log(c, 'action=joined'))[0]).toMatchObject({ entityType: 'user', title: 'Rita', actorName: 'Rita' });
    await c.patch(`/users/${rita.id}`, { roleId: viewer.id });
    expect((await newest(c)).changes).toEqual({ _name: 'Rita', Role: ['Sales rep', 'Viewer'] });
    await c.patch(`/users/${rita.id}`, { status: 'disabled' });
    expect((await newest(c)).changes).toMatchObject({ Status: ['active', 'disabled'] });
    await c.patch(`/roles/${rep.id}`, { grants: { deal: { view: 'own', create: 'all' } }, fieldRules: { deal: { amount: 'readonly' } } });
    const role = await newest(c);
    expect(role).toMatchObject({ entityType: 'role', title: 'Sales rep' });
    expect((role.changes.Deals as string[])[1]).toBe('view own, create');
    expect(role.changes['Deals: Amount (and products)']).toEqual([null, 'read-only']);
    const team = (await c.post('/teams', { name: 'North', memberIds: [me.user.id] })).body;
    await c.del(`/teams/${team.id}`);
    expect(await newest(c)).toMatchObject({ action: 'deleted', entityType: 'team', title: 'North', changes: { Members: [me.user.name, null] } });
  });

  it('money and the workspace: the KHQR account, rates, targets, and only what really changed', async () => {
    const { c, me } = await signup();
    const before = (await c.get('/settings/documents')).body;
    const { ...docs } = before.settings ?? before;
    await c.put('/settings/documents', { ...docs, paymentTermsDays: 7, khqr: { ...docs.khqr, enabled: true, accountId: 'shop@aclb', merchantName: 'Shop' } });
    expect((await newest(c)).changes).toMatchObject({ 'Invoices are due after': ['14 days', '7 days'], KHQR: ['no', 'yes'], 'KHQR account': [null, 'shop@aclb'] });
    expect(Object.keys((await newest(c)).changes)).not.toContain('Quotes are valid for'); // a default that was not touched
    await c.put('/settings/documents', { ...docs, paymentTermsDays: 7, khqr: { ...docs.khqr, enabled: true, accountId: 'other@aclb', merchantName: 'Shop' } });
    expect((await newest(c)).changes).toMatchObject({ 'KHQR account': ['shop@aclb', 'other@aclb'] });
    await c.patch('/workspace', { timezone: 'Asia/Phnom_Penh' });
    expect((await newest(c)).changes['Time zone']).toEqual([expect.any(String), 'Asia/Phnom_Penh']);
    await c.post('/exchange-rates', { currency: 'KHR', rate: '0.00025', validFrom: '2026-01-01' });
    await c.post('/exchange-rates', { currency: 'KHR', rate: '0.00024', validFrom: '2026-01-01' });
    expect(await newest(c)).toMatchObject({ action: 'updated', entityType: 'exchange_rate', title: 'KHR', changes: { '1 KHR in USD': ['0.00025', '0.00024'] } });
    await c.put('/targets', { month: '2026-11', targets: [{ userId: me.user.id, amount: '3000' }, { userId: null, amount: '9000' }] });
    expect(await newest(c)).toMatchObject({ entityType: 'sales_target', title: '2026-11', changes: { 'Whole team': [null, '9000.00 USD'], [me.user.name]: [null, '3000.00 USD'] } });
    await c.put('/settings/feedback', { enabled: true, delayDays: 3 });
    expect((await newest(c)).changes).toMatchObject({ 'Ask customers for feedback': ['no', 'yes'] });
  });

  it('automation and webhooks: the rule in words, never the whole address or the key', async () => {
    const { c, me } = await signup();
    const p = (await c.get('/meta')).body.pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
    await c.put('/settings/webhooks', { allowedHosts: ['hooks.example.com'] });
    expect((await newest(c)).changes).toMatchObject({ 'Addresses webhooks may go to': [null, 'hooks.example.com'] });
    const secret = (await c.post('/settings/webhooks/rotate-secret')).body.secret as string;
    expect((await newest(c)).changes).toMatchObject({ 'Key that signs webhooks': [null, 'replaced'] });
    const base = { entityType: 'deal', pipelineId: p.id, stageId: p.stages[1].id, trigger: 'stage_entered' };
    const r = (await c.post('/automation-rules', { ...base, delayMinutes: 2880, action: 'create_activity', config: { kind: 'call', subject: 'Call {{title}}', assignTo: String(me.user.id), dueInDays: 1 } })).body;
    expect(await newest(c)).toMatchObject({ entityType: 'automation_rule', title: `When a deal enters ${p.stages[1].name}: create an activity`,
      changes: { Waits: [null, '2 days'], For: [null, me.user.name], Subject: [null, 'Call {{title}}'] } });
    await c.patch(`/automation-rules/${r.id}`, { isEnabled: false });
    expect((await newest(c)).changes).toMatchObject({ 'Switched on': ['yes', 'no'] });
    await c.post('/automation-rules', { ...base, action: 'webhook', config: { url: 'https://hooks.example.com/catch/s3cret-part' } });
    expect((await newest(c)).changes.Address).toEqual([null, expect.stringMatching(/^hooks\.example\.com\/… \(\w{6}\)$/)]);
    const all = JSON.stringify(await log(c));
    expect(all).not.toContain('s3cret-part');
    expect(all).not.toContain(secret);
  });

  it('accounts and shared replies; personal ones stay personal, and only admins read the log', async () => {
    const { c } = await signup();
    const rita = await inviteUser(c, 'Sales rep', 'Rita');
    await c.post('/inbox/saved-replies', { title: 'Hours', body: 'We are open 8 to 5', shared: true });
    expect(await newest(c)).toMatchObject({ entityType: 'saved_reply', title: 'Hours' });
    await rita.c.post('/inbox/saved-replies', { title: 'Private thing', body: 'only mine', shared: false });
    expect(JSON.stringify(await log(c))).not.toContain('Private thing');
    expect((await rita.c.get('/audit-log?entityType=settings')).status).toBe(403);
    // Another workspace sees nothing of it.
    const other = await signup();
    expect((await log(other.c)).filter((e) => e.entityType === 'saved_reply')).toEqual([]);
  });
});

describe('what automation did on a record', () => {
  it('has the filled-in text and names, not {{title}} and numbers', async () => {
    const { c, me } = await signup();
    const p = (await c.get('/meta')).body.pipelines.find((x: { entityType: string }) => x.entityType === 'deal');
    const rule = (action: string, config: object) => c.post('/automation-rules', { entityType: 'deal', pipelineId: p.id, trigger: 'created', action, config });
    await rule('create_activity', { kind: 'call', subject: 'Call about {{title}}', assignTo: 'owner', dueInDays: 1 });
    await rule('notify', { userId: 'owner', title: 'New: {{title}}' });
    await rule('move_stage', { stageId: p.stages[1].id });
    const d = (await c.post('/deals', { title: 'Fit-out' })).body;
    for (let i = 0; i < 20; i++) if (!((await processOutbox()) + (await processJobs()))) break;
    const said = (await c.get(`/automation-runs/deal/${d.id}`)).body.data.map((r: { message: string }) => r.message);
    expect(said).toEqual(expect.arrayContaining(['Created the call “Call about Fit-out”', `Notified ${me.user.name}`, `Moved to ${p.stages[1].name}`]));
  });
});

describe('a record’s history', () => {
  it('keeps the old value of phones, people and products, and names companies only to those who may see them', async () => {
    const { c, me } = await signup();
    const acme = (await c.post('/companies', { name: 'Acme' })).body, beta = (await c.post('/companies', { name: 'Beta', visibility: 'private' })).body;
    const dara = (await c.post('/contacts', { firstName: 'Dara', methods: [{ kind: 'phone', label: 'work', value: '012 345 678' }] })).body;
    await c.patch(`/contacts/${dara.id}`, { methods: [{ kind: 'phone', label: 'work', value: '012 999 999' }] });
    const history = async (client: Client, path: string) => (await client.get(`/history/${path}`)).body.data as { action: string; changes: Record<string, unknown>; names?: unknown }[];
    expect((await history(c, `contact/${dara.id}`))[0].changes).toEqual({ methods: [['012 345 678'], ['012 999 999']] });
    await c.patch(`/contacts/${dara.id}`, { methods: [{ kind: 'phone', label: 'work', value: '012 999 999' }] });
    expect(await history(c, `contact/${dara.id}`)).toHaveLength(2); // the same again is no change

    const deal = (await c.post('/deals', { title: 'Fit-out', amount: '100', currency: 'KHR', companyId: acme.id })).body;
    await c.patch(`/deals/${deal.id}`, { companyId: beta.id, contactIds: [dara.id], amount: '250' });
    const mine = (await history(c, `deal/${deal.id}`))[0];
    expect(mine).toMatchObject({ changes: { company_id: [acme.id, beta.id], contacts: [[], [dara.id]], amount: ['100.00', '250'], _currency: 'KHR' },
      names: { company: { [acme.id]: 'Acme', [beta.id]: 'Beta' }, contact: { [dara.id]: 'Dara' } } });
    // The timeline has the same; a colleague who can't open Beta doesn't learn its name from it.
    const manager = await inviteUser(c, 'Manager', 'Mony');
    const feed = (await manager.c.get(`/timeline/deal/${deal.id}?kind=event`)).body.items as { data: { action: string; names?: { company: Record<string, string> } } }[];
    expect(feed.find((i) => i.data.action === 'updated')!.data.names!.company).toEqual({ [acme.id]: 'Acme' });
    expect(me.user.id).toBeGreaterThan(0);
  });
});
