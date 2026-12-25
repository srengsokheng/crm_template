/**
 * The customer's history in one place: chats from every channel (one entry per conversation and day), calls, who took
 * or closed a chat, deals, quotes, invoices and payments, tasks and who finished them. Each part only for people who
 * may see it where it lives. (What related deals and leads show to whom: timeline-access.test.ts.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { tx } from '../src/db/index.ts';
import { recordOutside } from '../src/inbox/outside.ts';
import { recordInbound, type ChannelRow } from '../src/inbox/store.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

let owner: Client;
let ws = 0, ownerId = 0;
let rep: Awaited<ReturnType<typeof inviteUser>>; // chats: own and unassigned ones
let n = 1;
beforeAll(async () => {
  const s = await signup();
  owner = s.c; ownerId = s.me.user.id;
  rep = await inviteUser(owner, 'Sales rep', 'Rita Rep');
  ws = Number((await pool.query('SELECT workspace_id FROM memberships WHERE user_id = $1', [ownerId])).rows[0].workspace_id);
  expect((await owner.patch('/workspace', { timezone: 'Asia/Phnom_Penh' })).status).toBe(200); // UTC+7
});

const newContact = async (firstName: string, more: Record<string, unknown> = {}) => (await owner.post('/contacts', { firstName, ...more })).body as { id: number };
/** A connected channel, without its platform: messages are stored below exactly as its webhook stores them. */
async function channel(kind: string, name = kind): Promise<ChannelRow> {
  return (await pool.query(`INSERT INTO channels (workspace_id, kind, name, public_key, status) VALUES ($1, $2, $3, $4, 'active') RETURNING *`, [ws, kind, name, `k${ws}-${n++}`])).rows[0];
}
type Said = [from: 'customer' | 'team' | 'outside', body: string, at: string];
/** A conversation linked to a record; the team's replies are Rita's. Times are UTC. */
async function chat(ch: ChannelRow, link: { contactId?: number; leadId?: number }, said: Said[], o: { title?: string; assigneeId?: number | null } = {}) {
  const chatId = `c${n++}`;
  let id = 0;
  for (const [from, body, at] of said) {
    const sentAt = new Date(at), position = sentAt.getTime();
    if (from === 'customer') {
      id = (await tx((db) => recordInbound(db, { channel: ch, chatId, kind: 'direct', title: o.title ?? 'Dara', profile: { name: 'Dara' }, messageId: `m${n++}`, position, sentAt, senderName: 'Dara', body })))!.conversationId;
    } else if (from === 'outside') {
      await recordOutside({ channelId: ch.id, chatId, messageId: `m${n++}`, position, sentAt: sentAt.toISOString(), senderName: '', body, file: null });
    } else {
      await pool.query(`INSERT INTO messages (workspace_id, conversation_id, direction, sender_name, author_id, body, status, position, sent_at) VALUES ($1, $2, 'out', 'Rita Rep', $3, $4, 'sent', $5, $6)`, [ws, id, rep.id, body, position, sentAt]);
    }
  }
  await pool.query('UPDATE conversations SET contact_id = $2, lead_id = $3, assignee_id = $4 WHERE id = $1', [id, link.contactId ?? null, link.leadId ?? null, o.assigneeId ?? null]);
  return id;
}
const page = async (c: Client, type: string, id: number, query = '', limit = 100) => {
  const r = await c.get(`/timeline/${type}/${id}?limit=${limit}${query}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { items: { type: string; at: string; data: any }[]; nextCursor: string | null };
};
const items = async (c: Client, type: string, id: number, kind = 'all') => (await page(c, type, id, `&kind=${kind}`)).items;
const chats = async (c: Client, type: string, id: number) => (await items(c, type, id, 'chat')).map((i) => i.data);
const events = async (c: Client, type: string, id: number) => (await items(c, type, id, 'event')).map((i) => i.data);

describe('chats', () => {
  it('shows every channel in one stream: one entry per conversation and day, newest first', async () => {
    const dara = await newContact('Dara');
    const wa = await chat(await channel('whatsapp', 'Shop WhatsApp'), { contactId: dara.id }, [
      ['customer', 'Hello, do you have the X2 arm?', '2026-03-02T03:00:00Z'], ['team', 'Yes, 3 left.', '2026-03-02T03:05:00Z'], ['customer', 'Great, thanks', '2026-03-02T03:06:00Z'],
      ['customer', 'Is it still there?', '2026-03-05T02:00:00Z'],
    ]);
    const tg = await chat(await channel('telegram_bot', 'Acme bot'), { contactId: dara.id }, [['customer', 'Where is my order?', '2026-03-03T08:00:00Z'], ['outside', 'On its way', '2026-03-03T09:00:00Z']], { title: 'Dara on Telegram' });
    const got = await chats(owner, 'contact', dara.id);
    expect(got.map((d) => [d.conversationId, d.channelKind, d.day, d.messages, d.received, d.lastDirection, d.lastBody])).toEqual([
      [wa, 'whatsapp', '2026-03-05', 1, 1, 'in', 'Is it still there?'],
      [tg, 'telegram_bot', '2026-03-03', 2, 1, 'out', 'On its way'],
      [wa, 'whatsapp', '2026-03-02', 3, 2, 'in', 'Great, thanks'],
    ]);
    expect(got[2]).toMatchObject({ channelName: 'Shop WhatsApp', title: 'Dara', authorNames: ['Rita Rep'], outside: false, lastAt: '2026-03-02T03:06:00.000Z' });
    expect(got[1]).toMatchObject({ title: 'Dara on Telegram', authorNames: [], outside: true });
    expect(got[0]).toMatchObject({ authorNames: [], outside: false });
    // Internal columns don't travel to the browser.
    for (const k of ['authorIds', 'lastId', 'feedUs']) expect(got[0]).not.toHaveProperty(k);
  });

  it('a day starts at midnight where the reader is', async () => {
    const c = await newContact('Midnight');
    const id = await chat(await channel('whatsapp'), { contactId: c.id }, [['customer', 'Before midnight', '2026-04-10T16:59:00Z'], ['customer', 'After midnight', '2026-04-10T17:01:00Z']]);
    expect((await chats(owner, 'contact', c.id)).map((d) => [d.day, d.lastBody])).toEqual([['2026-04-11', 'After midnight'], ['2026-04-10', 'Before midnight']]);
    const day = async (who: Client, d: string) => (await who.get(`/inbox/conversations/${id}/messages?day=${d}`)).body.messages.map((m: any) => m.body);
    expect(await day(owner, '2026-04-11')).toEqual(['After midnight']);
    expect(await day(owner, '2026-04-10')).toEqual(['Before midnight']);
    // Someone travelling has their own time zone.
    await pool.query("UPDATE users SET timezone = 'UTC' WHERE id = $1", [rep.id]);
    try {
      expect((await chats(rep.c, 'contact', c.id)).map((d) => [d.day, d.messages])).toEqual([['2026-04-10', 2]]);
      expect(await day(rep.c, '2026-04-10')).toEqual(['Before midnight', 'After midnight']);
    } finally { await pool.query('UPDATE users SET timezone = NULL WHERE id = $1', [rep.id]); }
  });

  it('opens to the messages of that day, in order, in pages', async () => {
    const c = await newContact('Long');
    const at = (i: number) => new Date(Date.UTC(2026, 4, 4, 2) + i * 60_000).toISOString();
    const id = await chat(await channel('telegram_bot'), { contactId: c.id }, [['customer', 'The day before', '2026-05-03T03:00:00Z'], ...Array.from({ length: 53 }, (_, i): Said => ['customer', `m${i}`, at(i)]), ['customer', 'The day after', '2026-05-05T03:00:00Z']]);
    const latest = (await owner.get(`/inbox/conversations/${id}/messages?day=2026-05-04`)).body;
    expect(latest.messages.map((m: any) => m.body)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 3}`));
    expect(latest.hasOlder).toBe(true);
    const older = (await owner.get(`/inbox/conversations/${id}/messages?day=2026-05-04&beforeId=${latest.messages[0].id}`)).body;
    expect(older).toMatchObject({ hasOlder: false }); expect(older.messages.map((m: any) => m.body)).toEqual(['m0', 'm1', 'm2']);
    expect((await owner.get(`/inbox/conversations/${id}/messages?day=2020-01-01`)).body).toEqual({ messages: [], hasOlder: false });
    for (const bad of ['yesterday', '2026-13-45', '2026-02-30', '2026-5-4', '']) expect((await owner.get(`/inbox/conversations/${id}/messages?day=${bad}`)).status, bad).toBe(400);
    expect((await owner.get(`/inbox/conversations/${id}/messages`)).status).toBe(400);
  });

  it('only to people who may open them in the Inbox', async () => {
    const c = await newContact('Private chat');
    const ch = await channel('whatsapp');
    const mine = await chat(ch, { contactId: c.id }, [['customer', 'For Rita', '2026-03-02T03:00:00Z']], { assigneeId: rep.id });
    const free = await chat(ch, { contactId: c.id }, [['customer', 'For anyone', '2026-03-03T03:00:00Z']]);
    const other = await chat(ch, { contactId: c.id }, [['customer', 'Secret for the owner', '2026-03-04T03:00:00Z']], { assigneeId: ownerId });
    await owner.patch(`/inbox/conversations/${other}`, { status: 'closed' });
    expect((await chats(owner, 'contact', c.id)).map((d) => d.conversationId)).toEqual([other, free, mine]);
    expect((await chats(rep.c, 'contact', c.id)).map((d) => d.conversationId)).toEqual([free, mine]);
    const all = JSON.stringify(await items(rep.c, 'contact', c.id));
    expect(all).not.toContain('Secret'); expect(all).not.toContain('"closed"'); // nor that it was closed
    expect((await rep.c.get(`/inbox/conversations/${other}/messages?day=2026-03-04`)).status).toBe(404);
    // A role without the Inbox sees no chats at all.
    const role = await owner.post('/roles', { name: 'No inbox', grants: { contact: { view: 'all' }, deal: { view: 'all' } } });
    expect(role.status).toBe(201);
    const outsider = await inviteUser(owner, 'No inbox', 'Nita');
    expect(await chats(outsider.c, 'contact', c.id)).toEqual([]);
    expect(JSON.stringify(await items(outsider.c, 'contact', c.id))).not.toMatch(/For Rita|For anyone|Secret/);
  });

  it('stay in another workspace’s hands', async () => {
    const c = await newContact('Ours');
    const id = await chat(await channel('whatsapp'), { contactId: c.id }, [['customer', 'Ours', '2026-03-02T03:00:00Z']]);
    const stranger = (await signup()).c;
    expect((await stranger.get(`/timeline/contact/${c.id}`)).status).toBe(404);
    expect((await stranger.get(`/inbox/conversations/${id}/messages?day=2026-03-02`)).status).toBe(404);
  });
});

describe('whose chats', () => {
  it('a lead’s chats show on the lead, and on the contact it became, until linked to someone else', async () => {
    const lead = (await owner.post('/leads', { title: 'Lina', firstName: 'Lina' })).body;
    const id = await chat(await channel('messenger'), { leadId: lead.id }, [['customer', 'Asked as a lead', '2026-03-02T03:00:00Z']]);
    expect((await chats(owner, 'lead', lead.id)).map((d) => d.conversationId)).toEqual([id]);
    expect((await owner.post(`/leads/${lead.id}/convert`, { contact: { mode: 'create' }, company: { mode: 'skip' }, deal: { create: true, title: 'Lina deal' } })).status).toBeLessThan(300);
    const row = (await pool.query('SELECT converted_contact_id AS contact, (SELECT id FROM deals WHERE lead_id = l.id) AS deal FROM leads l WHERE id = $1', [lead.id])).rows[0];
    expect((await chats(owner, 'contact', Number(row.contact))).map((d) => d.conversationId)).toEqual([id]);
    expect(await chats(owner, 'deal', Number(row.deal))).toEqual([]); // a deal shows no chats
    const someoneElse = await newContact('Someone else');
    await owner.patch(`/inbox/conversations/${id}`, { contactId: someoneElse.id });
    expect(await chats(owner, 'contact', Number(row.contact))).toEqual([]);
    expect((await chats(owner, 'contact', someoneElse.id)).map((d) => d.conversationId)).toEqual([id]);
  });

  it('a company shows the chats of its people, but not of people the reader may not see', async () => {
    const co = (await owner.post('/companies', { name: 'Angkor Foods' })).body;
    const a = await newContact('Anna', { primaryCompanyId: co.id }), b = await newContact('Bora', { companyIds: [co.id], visibility: 'private' }), x = await newContact('Elsewhere');
    const ch = await channel('whatsapp');
    const ids: number[] = [];
    for (const [i, p] of [a, b, x].entries()) ids.push(await chat(ch, { contactId: p.id }, [['customer', `Hi ${i}`, `2026-03-0${i + 1}T03:00:00Z`]], { title: `Person ${i}` }));
    expect((await chats(owner, 'company', co.id)).map((d) => [d.conversationId, d.title])).toEqual([[ids[1], 'Person 1'], [ids[0], 'Person 0']]);
    expect((await chats(rep.c, 'company', co.id)).map((d) => d.conversationId)).toEqual([ids[0]]);
  });

  it('merging contacts or leads brings their chats along; undoing gives them back', async () => {
    const ch = await channel('telegram_bot');
    for (const [type, make] of [['contact', () => newContact('Twin')], ['lead', async () => (await owner.post('/leads', { title: 'Twin lead' })).body as { id: number }]] as const) {
      const keep = await make(), dup = await make();
      const link = (id: number) => (type === 'contact' ? { contactId: id } : { leadId: id });
      const k = await chat(ch, link(keep.id), [['customer', 'kept', '2026-03-01T03:00:00Z']]), d = await chat(ch, link(dup.id), [['customer', 'merged', '2026-03-02T03:00:00Z']]);
      const m = await owner.post(`/merge/${type}`, { survivorId: keep.id, mergedId: dup.id });
      expect(m.status, JSON.stringify(m.body)).toBe(200);
      expect((await chats(owner, type, keep.id)).map((c) => c.conversationId), type).toEqual([d, k]);
      expect((await owner.get(`/inbox/conversations?status=all&${type}Id=${keep.id}`)).body.data).toHaveLength(2); // the "Conversations" card
      expect((await owner.post(`/merge/${type}/undo/${m.body.undoId}`, {})).status).toBe(200);
      expect((await chats(owner, type, keep.id)).map((c) => c.conversationId), type).toEqual([k]);
      expect((await chats(owner, type, dup.id)).map((c) => c.conversationId), type).toEqual([d]);
    }
  });
});

describe('who did what', () => {
  it('who took, assigned, closed and reopened a chat', async () => {
    const c = await newContact('Handled');
    const id = await chat(await channel('webchat', 'Website'), { contactId: c.id }, [['customer', 'Anyone there?', '2026-03-02T03:00:00Z']]);
    expect((await rep.c.post(`/inbox/conversations/${id}/messages`, { body: 'Yes, I am' })).status).toBe(201); // takes it
    expect((await owner.patch(`/inbox/conversations/${id}`, { assigneeId: ownerId })).status).toBe(200);
    expect((await owner.patch(`/inbox/conversations/${id}`, { status: 'closed' })).status).toBe(200);
    expect((await owner.patch(`/inbox/conversations/${id}`, { status: 'open' })).status).toBe(200);
    const got = (await events(owner, 'contact', c.id)).filter((e) => e.entityType === 'conversation');
    expect(got.map((e) => [e.actorName, e.changes])).toEqual([
      [expect.any(String), { status: ['closed', 'open'] }], [expect.any(String), { status: ['open', 'closed'] }],
      [expect.any(String), { assignee_id: [rep.id, ownerId] }], ['Rita Rep', { assignee_id: [null, rep.id], via: 'reply' }],
    ]);
    expect(got[0]).toMatchObject({ channelKind: 'webchat', entityTitle: 'Dara' });
  });

  it('deals: stages, owner, quotes, invoices and payments; not every small edit', async () => {
    const c = await newContact('Buyer');
    const deal = (await owner.post('/deals', { title: 'Big order', amount: '500', contactIds: [c.id] })).body;
    const stages = (await owner.get('/meta')).body.pipelines.find((p: any) => p.entityType === 'deal' && p.isDefault).stages;
    expect((await owner.post(`/deals/${deal.id}/move`, { stageId: stages[1].id })).status).toBe(200);
    expect((await owner.patch(`/deals/${deal.id}`, { ownerId: rep.id })).status).toBe(200);
    expect((await owner.patch(`/deals/${deal.id}`, { description: 'A small edit' })).status).toBe(200);
    expect((await owner.put(`/deals/${deal.id}/line-items`, { items: [{ name: 'Arm', quantity: '1', unitPrice: '500' }] })).status).toBeLessThan(300);
    const inv = await owner.post(`/deals/${deal.id}/documents`, { kind: 'invoice' });
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    expect((await owner.post(`/documents/${inv.body.id}/status`, { status: 'sent' })).status).toBe(200);
    expect((await owner.post(`/documents/${inv.body.id}/payments`, { amount: '200.00', paidOn: '2026-03-05', method: 'KHQR' })).status).toBeLessThan(300);
    const got = (await events(owner, 'contact', c.id)).filter((e) => e.entityType === 'deal').reverse();
    expect(got.map((e) => e.action)).toEqual(['created', 'stage_changed', 'updated', 'invoice_sent', 'invoice_payment']);
    expect(got[2].changes).toHaveProperty('owner_id');
    expect(got[4]).toMatchObject({ entityTitle: 'Big order', changes: { amount: '200.00', document: { currency: 'USD' } } });
    // The deal's own page keeps everything.
    expect((await events(owner, 'deal', deal.id)).length).toBeGreaterThan(got.length);
  });

  it('none of a deal’s business to people who may not open it', async () => {
    const c = await newContact('Quiet');
    const deal = (await owner.post('/deals', { title: 'Hidden order', amount: '500', contactIds: [c.id] })).body;
    const stages = (await owner.get('/meta')).body.pipelines.find((p: any) => p.entityType === 'deal' && p.isDefault).stages;
    await owner.post(`/deals/${deal.id}/move`, { stageId: stages[1].id });
    const got = (await events(rep.c, 'contact', c.id)).filter((e) => e.entityType === 'deal');
    expect(got.map((e) => [e.action, e.changes, e.entityTitle])).toEqual([['created', {}, null]]);
  });

  it('who finished a task, not only whose it was; notes and tasks say which deal they belong to', async () => {
    const c = await newContact('Tasks');
    const deal = (await owner.post('/deals', { title: 'Kitchen', contactIds: [c.id] })).body;
    const t = (await owner.post('/activities', { kind: 'task', subject: 'Send samples', assigneeId: rep.id, links: [{ entityType: 'deal', entityId: deal.id }] })).body;
    expect((await owner.patch(`/activities/${t.id}`, { status: 'done' })).status).toBe(200);
    await owner.post('/notes', { entityType: 'deal', entityId: deal.id, body: 'Prefers steel' });
    const got = await items(owner, 'contact', c.id);
    const me = (await owner.get('/auth/me')).body.user.name;
    expect(got.find((i) => i.type === 'activity')!.data).toMatchObject({ subject: 'Send samples', assigneeName: 'Rita Rep', completedByName: me, links: [{ entityType: 'deal', title: 'Kitchen' }] });
    expect(got.find((i) => i.type === 'note')!.data).toMatchObject({ body: 'Prefers steel', entityTitle: 'Kitchen' });
  });

  it('video calls with the customer: how long and who took part; not the ones nobody joined', async () => {
    const c = await newContact('Caller');
    const id = await chat(await channel('webchat'), { contactId: c.id }, [['customer', 'Can we talk?', '2026-03-02T03:00:00Z']]);
    const held = (await owner.post('/calls', { conversationId: id })).body, never = (await owner.post('/calls', { conversationId: id })).body;
    await pool.query(`INSERT INTO call_peers (call_id, peer_id, secret_hash, name, left_at) VALUES ($1, 'p1-${held.id}', 'x', 'Dara', now()), ($1, 'p2-${held.id}', 'x', 'Rita Rep', now())`, [held.id]);
    await pool.query(`UPDATE calls SET status = 'ended', started_at = '2026-03-02T04:00:00Z', ended_at = '2026-03-02T04:12:00Z' WHERE id = $1`, [held.id]);
    await pool.query(`UPDATE calls SET status = 'ended', ended_at = now() WHERE id = $1`, [never.id]);
    for (const kind of ['all', 'activity']) {
      const got = (await items(owner, 'contact', c.id, kind)).filter((i) => i.type === 'call');
      expect(got).toEqual([expect.objectContaining({ at: '2026-03-02T04:00:00.000Z', data: expect.objectContaining({ id: held.id, title: 'Call with Dara', minutes: 12, people: ['Dara', 'Rita Rep'], channelKind: 'webchat' }) })]);
    }
    await owner.patch(`/inbox/conversations/${id}`, { assigneeId: ownerId });
    expect((await items(rep.c, 'contact', c.id)).filter((i) => i.type === 'call')).toEqual([]); // like the chat it came from
  });
});

describe('one stream', () => {
  it('pages through everything without gaps or repeats, also when entries share an instant', async () => {
    const c = await newContact('Everything');
    const at = '2026-03-02T03:00:00Z', ch = await channel('whatsapp'), ch2 = await channel('messenger');
    const one = await chat(ch, { contactId: c.id }, [['customer', 'x', at], ['customer', 'y', '2026-03-01T03:00:00Z'], ['customer', 'z', '2026-02-20T03:00:00Z']]);
    await chat(ch2, { contactId: c.id }, [['customer', 'x', at]]);
    for (let i = 0; i < 3; i++) {
      await owner.post('/notes', { entityType: 'contact', entityId: c.id, body: `note ${i}` });
      await owner.post('/activities', { kind: 'task', subject: `task ${i}`, status: 'done', links: [{ entityType: 'contact', entityId: c.id }] });
      const call = (await owner.post('/calls', { conversationId: one })).body;
      await pool.query(`UPDATE calls SET status = 'ended', started_at = $2, ended_at = $2 WHERE id = $1`, [call.id, at]);
    }
    await owner.patch(`/inbox/conversations/${one}`, { status: 'closed' });
    await pool.query(`UPDATE notes SET created_at = $2 WHERE entity_type = 'contact' AND entity_id = $1`, [c.id, at]);
    await pool.query(`UPDATE activities SET completed_at = $2 WHERE id IN (SELECT activity_id FROM activity_links WHERE entity_type = 'contact' AND entity_id = $1)`, [c.id, at]);
    await pool.query(`UPDATE audit_events SET created_at = $2 WHERE entity_type = 'contact' AND entity_id = $1`, [c.id, at]);
    const key = (i: any) => `${i.type}:${i.data.id}:${i.data.day ?? ''}`;
    const whole = (await items(owner, 'contact', c.id)).map(key);
    expect(whole.length).toBe(3 * 3 + 4 + 2); // notes, tasks, calls + 4 chat days + created, closed
    expect(new Set(whole).size).toBe(whole.length);
    for (const limit of [1, 2, 4]) {
      const seen: string[] = [];
      for (let before = '', i = 0; i < 40; i++) {
        const p = await page(owner, 'contact', c.id, before ? `&before=${before}` : '', limit);
        expect(p.items.length).toBeLessThanOrEqual(limit);
        seen.push(...p.items.map(key));
        if (!p.nextCursor) break;
        before = p.nextCursor;
      }
      expect(seen, `limit ${limit}`).toEqual(whole);
    }
    const times = (await items(owner, 'contact', c.id)).map((i) => +new Date(i.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it('the filters show their part; an unknown one shows everything', async () => {
    const c = await newContact('Filters');
    await chat(await channel('whatsapp'), { contactId: c.id }, [['customer', 'x', '2026-03-02T03:00:00Z']]);
    await owner.post('/notes', { entityType: 'contact', entityId: c.id, body: 'n' });
    const types = async (k: string) => [...new Set((await items(owner, 'contact', c.id, k)).map((i) => i.type))].sort();
    expect(await types('chat')).toEqual(['chat']); expect(await types('note')).toEqual(['note']); expect(await types('event')).toEqual(['event']);
    for (const k of ['all', 'constructor', 'nonsense']) expect(await types(k)).toEqual(['chat', 'event', 'note']);
    expect((await owner.get('/timeline/constructor/1')).status).toBe(400);
    expect((await owner.get(`/timeline/contact/${c.id}?before=${Buffer.from('1|9|1').toString('base64url')}`)).status).toBe(400);
  });
});
