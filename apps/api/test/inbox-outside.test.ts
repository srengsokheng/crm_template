/**
 * Replies written outside the CRM (Meta's inbox, the Instagram / WhatsApp Business / Telegram app) are shown in the
 * conversation, once and in their place, and the CRM's own replies, which the platforms report back as well, never twice.
 */
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { pool } from '../src/db/pool.ts';
import { processJobs } from '../src/automation/engine.ts';
import { recordOutside } from '../src/inbox/outside.ts';
import { setTgUserDriver, stopTelegramUsers, syncTelegramUsers } from '../src/inbox/telegramUser.ts';
import { fakeTelegramUser, incoming, written } from './fakes/telegramUser.ts';
import { drainJobs, getApp, inviteUser, signup, type Client } from './helpers.ts';

type Kind = 'messenger' | 'instagram' | 'whatsapp';
const KINDS: Kind[] = ['messenger', 'instagram', 'whatsapp'];
const ACCOUNT: Record<Kind, string> = { messenger: '1111111', instagram: '2222222', whatsapp: '3333333' };
const SECRET = '0123456789abcdef0123456789abcdef';
const DARA = '855100200';
const MIN = 60_000;
const later = (s = 21) => new Date(Date.now() + s * 1000);

/** A fake Graph API; `onSend` runs before the CRM gets the answer with the message's id. */
const fake = { nextId: 1, down: false, onSend: null as ((id: string, text: string) => Promise<void>) | null, sent: [] as string[], fields: [] as string[] };
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => void (async () => {
      const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const path = req.url!.split('?')[0].slice(1);
      if (path === 'cdn/photo') { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(Buffer.from([0xff, 0xd8, 0xff, 1])); }
      if (req.method === 'GET') return reply(200, { id: path, name: 'Acme', first_name: 'Sok', last_name: 'Dara', username: 'sokdara', verified_name: 'Acme', url: `${config.meta.graphUrl}/cdn/photo` });
      if (path.endsWith('/subscribed_apps')) { fake.fields = JSON.parse(raw).subscribed_fields; return reply(200, { success: true }); }
      if (fake.down) return reply(503, { error: { message: 'Service temporarily unavailable', code: 2 } });
      const text = (JSON.parse(raw).text?.body ?? JSON.parse(raw).message?.text) as string;
      const id = `out.${fake.nextId++}`;
      fake.sent.push(text);
      await fake.onSend?.(id, text);
      reply(200, { message_id: id, messages: [{ id }] });
    })());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  config.meta.graphUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = await (await getApp()).listen({ port: 0, host: '127.0.0.1' });
});
beforeEach(() => { Object.assign(fake, { down: false, onSend: null, sent: [] }); });
afterAll(async () => { server.close(); await (await getApp()).close(); await pool.end(); });

let nextIn = 1;
type Said = { text?: string; at?: number; id?: string; extra?: Record<string, unknown> };
function payload(kind: Kind, m: Said, fromBusiness: boolean, customer = DARA): any {
  const id = m.id ?? `m.${nextIn++}`;
  const at = m.at ?? Date.now();
  if (kind !== 'whatsapp') {
    const [sender, recipient] = fromBusiness ? [ACCOUNT[kind], customer] : [customer, ACCOUNT[kind]];
    return { object: kind === 'messenger' ? 'page' : 'instagram', entry: [{ id: ACCOUNT[kind], time: at, messaging: [
      { sender: { id: sender }, recipient: { id: recipient }, timestamp: at, message: { mid: id, text: m.text, ...(fromBusiness ? { is_echo: true, app_id: 26390203743090 } : {}), ...m.extra } }] }] };
  }
  const msg = { id, timestamp: String(Math.floor(at / 1000)), type: 'text', text: { body: m.text }, ...m.extra };
  const metadata = { display_phone_number: '85523999000', phone_number_id: ACCOUNT.whatsapp };
  return { object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [fromBusiness
    ? { field: 'smb_message_echoes', value: { messaging_product: 'whatsapp', metadata, message_echoes: [{ from: '85523999000', to: customer, ...msg }] } }
    : { field: 'messages', value: { messaging_product: 'whatsapp', metadata, contacts: [{ wa_id: customer, profile: { name: 'Sok Dara' } }], messages: [{ from: customer, ...msg }] } }] }] };
}

const listed = async (c: Client) => (await c.get('/inbox/conversations')).body.data as any[];
async function connect(kind: Kind) {
  const { c, me } = await signup();
  const r = await c.post('/channels', { kind, accountId: ACCOUNT[kind], accessToken: 'GOOD_token_abcdefghijklmnopqrstuvwxyz', appSecret: SECRET });
  expect(r.status).toBe(201);
  const ch = r.body;
  const deliver = async (body: unknown) => {
    const raw = JSON.stringify(body);
    const res = await fetch(`${base}/api/v1/hooks/meta/${ch.publicKey}`, { method: 'POST', body: raw,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` } });
    expect(res.status).toBe(200);
  };
  /** The customer writes / the business writes outside the CRM (or Meta reports the CRM's own reply). */
  const customer = (text: string, m: Said = {}) => deliver(payload(kind, { text, ...m }, false));
  const echo = (text: string, m: Said = {}) => deliver(payload(kind, { text, ...m }, true));
  const conv = async () => (await listed(c))[0];
  const thread = async () => (await c.get(`/inbox/conversations/${(await conv()).id}`)).body;
  const lines = async () => (await thread()).messages.map((m: any) => `${m.direction}${m.outside ? '*' : ''} ${m.body}`);
  const reply = async (body: string) => { expect((await c.post(`/inbox/conversations/${(await conv()).id}/messages`, { body })).status).toBe(201); };
  return { c, me, ch, deliver, customer, echo, conv, thread, lines, reply };
}

describe.each(KINDS)('%s: replies written outside the CRM', (kind) => {
  it('appear in the conversation, once, and count as an answer', async () => {
    const { c, customer, echo, conv, thread, lines } = await connect(kind);
    const t = Date.now() - 10 * MIN;
    await customer('Is it in stock?', { at: t });
    expect(await conv()).toMatchObject({ unread: 1, lastDirection: 'in' });
    await echo('Yes, 3 left', { at: t + MIN, id: 'e.1' });
    await echo('Yes, 3 left', { at: t + MIN, id: 'e.1' }); // Meta repeats a call it got no answer to
    expect(await lines()).toEqual(['in Is it in stock?', 'out* Yes, 3 left']);
    const m = (await thread()).messages[1];
    expect(m).toMatchObject({ outside: true, status: 'sent', authorId: null, authorName: null });
    expect(Math.abs(+new Date(m.sentAt) - (t + MIN))).toBeLessThan(1000);
    expect(await conv()).toMatchObject({ unread: 0, lastDirection: 'out', lastMessagePreview: 'Yes, 3 left', assigneeId: null });
    expect((await c.get('/inbox/summary')).body.unread).toBe(0); // the badge in the menu
    await customer('I take one', { at: t + 2 * MIN });
    expect(await lines()).toEqual(['in Is it in stock?', 'out* Yes, 3 left', 'in I take one']);
    expect(await conv()).toMatchObject({ unread: 1, lastDirection: 'in' });
  });

  it('the CRM’s own replies are never shown twice, whenever Meta reports them', async () => {
    const { customer, echo, lines, thread, reply } = await connect(kind);
    await customer('Hi', { at: Date.now() - MIN });
    // Before the CRM has the id (the usual case), again right after, and once more much later.
    let id = '';
    fake.onSend = async (sent, text) => { id = sent; await echo(text, { id }); };
    await reply('Hello!');
    await drainJobs();
    await echo('Hello!', { id });
    await drainJobs(later());
    await echo('Hello!', { id });
    expect(await lines()).toEqual(['in Hi', 'out Hello!']);

    // A long one goes out in parts: each is reported.
    const long = 'x'.repeat(4000);
    const parts: string[] = [];
    fake.onSend = async (part, text) => { parts.push(part); await echo(text, { id: part }); };
    await reply(long);
    await drainJobs();
    for (const p of parts) await echo('part', { id: p });
    await drainJobs(later());
    expect(parts).toHaveLength({ messenger: 2, instagram: 4, whatsapp: 1 }[kind]);
    expect((await thread()).messages.map((m: any) => m.body.length)).toEqual([2, 6, long.length]);
  });

  it('one written while the CRM is sending a reply shows a moment later, in its place', async () => {
    const { customer, echo, lines, reply } = await connect(kind);
    await customer('Hi', { at: Date.now() - MIN });
    fake.onSend = async () => { await echo('Colleague on the phone', { id: 'e.2', at: Date.now() + 5000 }); };
    await reply('From the CRM');
    await drainJobs();
    expect(await lines()).toEqual(['in Hi', 'out From the CRM']); // could still be our own
    await drainJobs(later());
    expect(await lines()).toEqual(['in Hi', 'out From the CRM', 'out* Colleague on the phone']);
  });

  it('is not held up for long by a reply that can’t go out', async () => {
    const { customer, echo, lines, reply } = await connect(kind);
    await customer('Hi', { at: Date.now() - MIN });
    fake.down = true;
    await reply('Stuck');
    await echo('Answered elsewhere', { id: 'e.3', at: Date.now() - MIN / 2 });
    for (let i = 1; i <= 3; i++) await processJobs(100, later()); // looked at again, three times
    expect(await lines()).toEqual(['in Hi', 'out Stuck']);
    await processJobs(100, later());
    expect(await lines()).toEqual(['in Hi', 'out Stuck', 'out* Answered elsewhere']);
    // Once it does go out, it stands where the customer got it.
    fake.down = false;
    await drainJobs(later(300));
    expect(await lines()).toEqual(['in Hi', 'out* Answered elsewhere', 'out Stuck']);
    expect(fake.sent).toEqual(['Stuck']);
  });

  it('a report that comes late takes its place; what the customer wrote since stays unread; a closed conversation stays closed', async () => {
    const { c, customer, echo, conv, lines } = await connect(kind);
    const t = Date.now() - 10 * MIN;
    await customer('one', { at: t });
    await customer('two', { at: t + 3 * MIN });
    await customer('three', { at: t + 4 * MIN });
    await echo('answer to one', { at: t + MIN });
    expect(await lines()).toEqual(['in one', 'out* answer to one', 'in two', 'in three']);
    expect(await conv()).toMatchObject({ unread: 2, lastDirection: 'in', lastMessagePreview: 'three' });
    const { id } = await conv();
    await c.patch(`/inbox/conversations/${id}`, { status: 'closed' });
    await echo('Thanks, bye', { at: t + 5 * MIN });
    expect((await c.get(`/inbox/conversations/${id}`)).body).toMatchObject({ status: 'closed' });
  });

  it('one that overtakes the customer’s first message waits for it; chats the CRM doesn’t have are not opened', async () => {
    const { c, customer, echo, lines } = await connect(kind);
    const t = Date.now() - MIN;
    await echo('Thanks for writing! We answer soon.', { at: t + 1000 });
    expect(await listed(c)).toHaveLength(0);
    await customer('Hello?', { at: t });
    await drainJobs(later());
    expect(await lines()).toEqual(['in Hello?', 'out* Thanks for writing! We answer soon.']);

    const other = await connect(kind);
    await other.echo('Hi mum');
    for (let i = 0; i < 6; i++) await drainJobs(later());
    expect(await listed(other.c)).toHaveLength(0);
    expect((await pool.query(`SELECT count(*)::int AS n FROM jobs WHERE type = 'inbox.outside' AND status = 'pending'`)).rows[0].n).toBe(0);
  });

  it('photos are downloaded', async () => {
    const { customer, deliver, thread } = await connect(kind);
    await customer('Picture?', { at: Date.now() - MIN });
    await deliver(payload(kind, kind === 'whatsapp' ? { extra: { type: 'image', text: undefined, image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'Here' } } }
      : { text: 'Here', extra: { attachments: [{ type: 'image', payload: { url: `${config.meta.graphUrl}/cdn/photo` } }] } }, true));
    await drainJobs();
    expect((await thread()).messages[1]).toMatchObject({ outside: true, body: '[Photo] Here', files: [{ contentType: 'image/jpeg', status: 'stored', sizeBytes: 4 }] });
  });

  it('the assignee is told about the customer’s next message again', async () => {
    const { c, me, customer, echo, conv } = await connect(kind);
    const t = Date.now() - 10 * MIN;
    await customer('one', { at: t });
    await c.patch(`/inbox/conversations/${(await conv()).id}`, { assigneeId: me.user.id });
    const unread = async () => (await pool.query(`SELECT body FROM notifications WHERE user_id = $1 AND kind = 'message' AND read_at IS NULL`, [me.user.id])).rows.map((r) => r.body);
    await customer('two', { at: t + MIN });
    expect(await unread()).toEqual(['two']);
    await echo('answer', { at: t + 2 * MIN });
    expect(await unread()).toEqual([]);
    await customer('three', { at: t + 3 * MIN });
    expect(await unread()).toEqual(['three']);
  });

  it('nothing is stored for a disabled channel or another workspace', async () => {
    const a = await connect(kind);
    await a.customer('Hi', { at: Date.now() - MIN });
    const b = await connect(kind); // the same account, connected in another workspace
    await b.echo('To Dara');
    await drainJobs(later());
    expect(await a.lines()).toEqual(['in Hi']);
    expect(await listed(b.c)).toHaveLength(0);
    const id = (await a.conv()).id;
    await a.c.patch(`/channels/${a.ch.id}`, { status: 'disabled' });
    await a.echo('While it is off');
    expect((await a.c.get(`/inbox/conversations/${id}`)).body.messages).toHaveLength(1);
  });

  it('should our own reply have been taken for one written elsewhere, only ours is left and it is not sent again', async () => {
    const { customer, lines, reply, ch } = await connect(kind);
    await customer('Hi', { at: Date.now() - MIN });
    fake.onSend = async (id, text) => {
      expect(await recordOutside({ channelId: ch.id, chatId: DARA, messageId: id, senderName: '', body: text, file: null, waited: 4 })).toBe(true);
    };
    await reply('Once only');
    await drainJobs();
    await drainJobs(later(300));
    expect(fake.sent).toEqual(['Once only']);
    expect(await lines()).toEqual(['in Hi', 'out Once only']);
  });
});

describe('Meta: details', () => {
  it('Messenger is asked for them when the channel is connected', async () => {
    await connect('messenger');
    expect(fake.fields).toEqual(['messages', 'message_echoes']);
  });

  it('deleted messages, messages to oneself, and WhatsApp edits and deletions are left out', async () => {
    const ms = await connect('messenger');
    await ms.customer('Hi', { at: Date.now() - MIN });
    await ms.echo('gone', { extra: { is_deleted: true } });
    await ms.deliver(payload('messenger', { text: 'note to self' }, true, ACCOUNT.messenger));
    const wa = await connect('whatsapp');
    await wa.customer('Hi', { at: Date.now() - MIN });
    await wa.echo('', { extra: { type: 'revoke', text: undefined, revoke: { original_message_id: 'x' } } });
    await wa.echo('', { extra: { type: 'edit', text: undefined, edit: { original_message_id: 'x', message: { type: 'text', text: { body: 'edited' } } } } });
    await drainJobs(later());
    expect(await ms.lines()).toEqual(['in Hi']);
    expect(await wa.lines()).toEqual(['in Hi']);
  });

  it('a WhatsApp message from the app that did not arrive says so, and can’t be “tried again” from the CRM', async () => {
    const { c, customer, echo, deliver, thread, conv } = await connect('whatsapp');
    await customer('Hi', { at: Date.now() - MIN });
    await echo('From the app', { id: 'wamid.app.1' });
    await deliver({ object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: ACCOUNT.whatsapp },
      statuses: [{ id: 'wamid.app.1', status: 'failed', errors: [{ code: 131026 }] }] } }] }] });
    const m = (await thread()).messages[1];
    expect(m).toMatchObject({ status: 'failed', outside: true });
    expect((await c.post(`/inbox/conversations/${(await conv()).id}/messages/${m.id}/retry`, {})).status).toBe(404);
  });

  it('are seen only by those who may see the conversation', async () => {
    const { c, me, customer, echo, conv } = await connect('messenger');
    const rep = await inviteUser(c, 'Sales rep');
    await customer('Hi', { at: Date.now() - MIN });
    const { id } = await conv();
    await c.patch(`/inbox/conversations/${id}`, { assigneeId: me.user.id });
    await echo('Private answer');
    expect((await rep.c.get(`/inbox/conversations/${id}`)).status).toBe(404);
    expect(await listed(rep.c)).toHaveLength(0);
  });
});

describe('Telegram personal account: replies written in the Telegram app', () => {
  const PHONE = '+85512345678';
  const tg = fakeTelegramUser();
  const settle = () => new Promise((r) => setTimeout(r, 150));
  beforeAll(() => setTgUserDriver(tg.driver));
  beforeEach(() => { tg.state.onSent = null; tg.state.history.clear(); });
  afterEach(async () => { await stopTelegramUsers(); await pool.query(`UPDATE channels SET status = 'disabled' WHERE kind = 'telegram_user'`); });
  afterAll(() => setTgUserDriver(null));

  async function connectTg(ownReplies?: boolean) {
    const { c, me } = await signup();
    const rita = await inviteUser(c, 'Sales rep', 'Rita');
    const created = await c.post('/channels', { kind: 'telegram_user', phone: PHONE, apiId: 123456, apiHash: SECRET, ownerId: rita.id, ...(ownReplies === undefined ? {} : { ownReplies }) });
    const ch = (await c.post(`/channels/${created.body.id}/login`, { code: '12345' })).body;
    expect(ch.status).toBe('active');
    await syncTelegramUsers();
    const say = async (...list: ReturnType<typeof incoming>[]) => { for (const m of list) tg.deliver(PHONE, m); await settle(); };
    const messages = async () => (await c.get(`/inbox/conversations/${(await listed(c))[0].id}`)).body.messages as any[];
    const lines = async () => (await messages()).map((m) => `${m.direction}${m.outside ? '*' : ''} ${m.body}`);
    return { c, me, rita, ch, say, messages, lines };
  }

  it('stay in Telegram unless the channel says otherwise', async () => {
    const { c, rita, ch, say, lines } = await connectTg();
    expect(ch.config.ownReplies).toBe(false);
    expect(tg.state.asked).toEqual({ groups: false, own: false });
    await say(incoming({ messageId: '10' }));
    await say(written({ messageId: '11' }));
    expect(await lines()).toEqual(['in Hello']);
    expect((await rita.c.patch(`/channels/${ch.id}`, { ownReplies: true })).status).toBe(403); // admins only

    // Turned on: from then on. What was written before stays private, also when catching up.
    tg.state.history.set(PHONE, [written({ messageId: '11', sentAt: new Date(Date.now() - MIN) }), written({ messageId: '12', body: 'After', sentAt: new Date(Date.now() + 1000) })]);
    expect((await c.patch(`/channels/${ch.id}`, { ownReplies: true })).body.config.ownReplies).toBe(true);
    await syncTelegramUsers();
    expect(tg.state.asked).toEqual({ groups: false, own: true });
    expect(await lines()).toEqual(['in Hello', 'out* After']);

    // And off again.
    await c.patch(`/channels/${ch.id}`, { ownReplies: false });
    await syncTelegramUsers();
    await say(written({ messageId: '13' }));
    expect(await lines()).toEqual(['in Hello', 'out* After']);
  });

  it('show as the owner’s, in order, only in chats the Inbox has', async () => {
    const { c, rita, say, messages, lines } = await connectTg(true);
    await say(written({ messageId: '20', body: 'Hi mum', chatId: '7100', chatTitle: 'Mum', peerRef: 'user:7100:1' }));
    expect(await listed(c)).toHaveLength(0);
    await say(incoming({ messageId: '21', body: 'one' }), incoming({ messageId: '24', body: 'four' }));
    await say(written({ messageId: '22', body: 'two' }), written({ messageId: '23', body: 'three' }), written({ messageId: '22', body: 'two' }));
    await say(written({ messageId: '25', body: 'Family dinner', chatId: '-88', chatKind: 'group', chatTitle: 'Family', peerRef: 'chat:88' })); // groups are off
    expect(await lines()).toEqual(['in one', 'out* two', 'out* three', 'in four']);
    expect((await messages())[1]).toMatchObject({ authorId: rita.id, authorName: 'Rita', senderName: 'Sreng', outside: true });
    expect((await listed(c))[0]).toMatchObject({ unread: 1, lastMessagePreview: 'four', title: 'Sok Dara' });
    // Someone who left the team is not named as the author.
    await pool.query('DELETE FROM memberships WHERE user_id = $1', [rita.id]);
    await say(written({ messageId: '26', body: 'six' }));
    expect((await messages()).at(-1)).toMatchObject({ body: 'six', authorId: null, senderName: 'Sreng' });
  });

  it('the CRM’s own replies are never shown twice (text, and a file with a long text)', async () => {
    const { c, say, messages, lines } = await connectTg(true);
    await say(incoming({ messageId: '30' }));
    const { id } = (await listed(c))[0];
    tg.state.onSent = async (messageId, _ref, body) => { tg.deliver(PHONE, written({ messageId, body })); await settle(); };
    await c.post(`/inbox/conversations/${id}/messages`, { body: 'From the CRM' });
    await drainJobs();
    const long = 'Details '.repeat(150).trim();
    const up = await c.upload(`/inbox/conversations/${id}/files?fileName=offer.pdf&caption=${encodeURIComponent(long)}`, Buffer.from('%PDF-1.4'), { 'x-file-type': 'application/pdf' });
    expect(up.status).toBe(201);
    await drainJobs();
    await settle();
    await drainJobs(later());
    expect(await messages()).toHaveLength(3);
    expect(await lines()).toEqual(['in Hello', 'out From the CRM', `out ${long}`]);
  });

  it('after a restart, both sides of what was missed come in; not what was written while the channel was off', async () => {
    const { c, ch, say, lines } = await connectTg(true);
    await say(incoming({ messageId: '40', body: 'one' }));
    await stopTelegramUsers();
    const now = () => new Date(Date.now() + 1000);
    tg.state.files.set('42', Buffer.from([0xff, 0xd8, 0xff]));
    tg.state.history.set(PHONE, [incoming({ messageId: '40', body: 'one' }), incoming({ messageId: '41', body: 'two (read on the phone)', sentAt: now() }),
      written({ messageId: '42', body: '[Photo] three', sentAt: now(), file: { fileName: 'p.jpg', contentType: 'image/jpeg', size: null } }),
      written({ messageId: '43', body: 'To a stranger', chatId: '7100', sentAt: now() })]);
    expect(await syncTelegramUsers()).toBe(2);
    await drainJobs();
    expect(await lines()).toEqual(['in one', 'in two (read on the phone)', 'out* [Photo] three']);
    expect(await listed(c)).toHaveLength(1);
    expect((await listed(c))[0]).toMatchObject({ unread: 0, lastDirection: 'out' });
    expect((await pool.query(`SELECT f.status FROM message_files f JOIN messages m ON m.id = f.message_id JOIN conversations cv ON cv.id = m.conversation_id WHERE cv.channel_id = $1`, [ch.id])).rows).toEqual([{ status: 'stored' }]);

    await c.patch(`/channels/${ch.id}`, { status: 'disabled' });
    await syncTelegramUsers();
    tg.state.history.set(PHONE, [written({ messageId: '44', body: 'While it was off', sentAt: new Date() })]);
    await new Promise((r) => setTimeout(r, 20));
    await c.patch(`/channels/${ch.id}`, { status: 'active' });
    await syncTelegramUsers();
    expect(await lines()).toHaveLength(3);
  });

  it('count in the owner’s reply time, by when they were sent', async () => {
    const { c, rita, say } = await connectTg(true);
    const t = Date.now() - 60 * MIN;
    // Both reach the CRM now; the customer had waited 12 minutes.
    await say(incoming({ messageId: '50', sentAt: new Date(t) }));
    await say(written({ messageId: '51', sentAt: new Date(t + 12 * MIN) }));
    const day = (d: number) => new Date(d).toISOString().slice(0, 10);
    const row = (await c.get(`/reports/team-performance?from=${day(t)}&to=${day(Date.now())}`)).body.rows.find((r: any) => r.userId === rita.id);
    expect(row).toMatchObject({ replies: 1, replyTime: 12 });
  });
});
