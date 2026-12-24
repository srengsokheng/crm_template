/**
 * Messenger, Instagram and WhatsApp messages are shown in the order they were sent, by Meta's clock, however the webhook
 * calls arrive: almost together, late, twice, or around our own replies. Calls go over real HTTP, so they are handled
 * by concurrent transactions as in production. (Telegram: inbox-order.test.ts.)
 */
import { createHmac } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { pool } from '../src/db/pool.ts';
import { ingestMeta, metaTime } from '../src/inbox/meta.ts';
import type { ChannelRow } from '../src/inbox/store.ts';
import { drainJobs, getApp, signup, type Client } from './helpers.ts';

type Kind = 'messenger' | 'instagram' | 'whatsapp';
const KINDS: Kind[] = ['messenger', 'instagram', 'whatsapp'];
const ACCOUNT: Record<Kind, string> = { messenger: '1111111', instagram: '2222222', whatsapp: '3333333' };
const SECRET = '0123456789abcdef0123456789abcdef';

/** A fake Graph API. `date`: the Date header on answers to a send (null: none). `lookupMs`: how long a name lookup takes. */
const fake = { nextId: 1, down: false, date: undefined as Date | null | undefined, lookupMs: {} as Record<string, number>, onSend: null as ((id: string) => Promise<void>) | null, sent: [] as string[] };
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => void answer(new URL(req.url!, 'http://x').pathname.slice(1), req.method!, raw, res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  config.meta.graphUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = await (await getApp()).listen({ port: 0, host: '127.0.0.1' });
});
async function answer(path: string, method: string, raw: string, res: ServerResponse) {
  const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (method === 'GET') {
    if (fake.lookupMs[path]) await sleep(fake.lookupMs[path]);
    return reply(200, { id: path, name: `Name ${path}`, first_name: 'Customer', last_name: path, username: 'acme', verified_name: 'Acme' });
  }
  if (!path.endsWith('/messages')) return reply(200, { success: true });
  if (fake.down) return reply(503, { error: { message: 'Service temporarily unavailable', code: 2 } });
  const body = JSON.parse(raw);
  const id = `out.${fake.nextId++}`;
  await fake.onSend?.(id);
  fake.sent.push(body.text?.body ?? body.message?.text);
  if (fake.date === null) res.sendDate = false;
  else if (fake.date) res.setHeader('date', fake.date.toUTCString());
  return reply(200, { message_id: id, messages: [{ id }] });
}
beforeEach(() => { Object.assign(fake, { down: false, date: undefined, lookupMs: {}, onSend: null, sent: [] }); });
afterAll(async () => { server.close(); await (await getApp()).close(); await pool.end(); });

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
/** The same shuffle every run (a failure can be repeated), different for each seed. */
function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed * 7919 + 17;
  for (let i = out.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2147483648; const j = s % (i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

let nextIn = 1;
type Said = { text: string; at?: number | string; id?: string };
/** The webhook body for messages a customer sent; `at` in milliseconds (WhatsApp gets whole seconds, like the real one). */
function payload(kind: Kind, from: string, ...said: Said[]): any {
  const list = said.map((m) => ({ id: `in.${nextIn++}`, ...m }));
  if (kind !== 'whatsapp') {
    return { object: kind === 'messenger' ? 'page' : 'instagram', entry: [{ id: ACCOUNT[kind], time: Date.now(),
      messaging: list.map((m) => ({ sender: { id: from }, recipient: { id: ACCOUNT[kind] }, timestamp: m.at, message: { mid: m.id, text: m.text } })) }] };
  }
  return wa({ contacts: [{ wa_id: from, profile: { name: 'Sok Dara' } }], messages: list.map((m) => ({
    from, id: m.id, type: 'text', text: { body: m.text }, timestamp: typeof m.at === 'number' ? String(Math.floor(m.at / 1000)) : m.at })) });
}
const wa = (value: Record<string, unknown>) =>
  ({ object: 'whatsapp_business_account', entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: ACCOUNT.whatsapp }, ...value } }] }] });
const failure = (id: string) => wa({ statuses: [{ id, status: 'failed', timestamp: String(Math.floor(Date.now() / 1000)), errors: [{ code: 131026 }] }] });

async function connect(kind: Kind) {
  const { c } = await signup();
  const ch = (await c.post('/channels', { kind, accountId: ACCOUNT[kind], accessToken: 'GOOD_token_abcdefghijklmnopqrstuvwxyz', appSecret: SECRET })).body;
  const row = (await pool.query('SELECT * FROM channels WHERE id = $1', [ch.id])).rows[0] as ChannelRow;
  /** Meta calls the webhook. */
  const deliver = async (body: unknown) => {
    const raw = JSON.stringify(body);
    return (await fetch(`${base}/api/v1/hooks/meta/${ch.publicKey}`, { method: 'POST', body: raw,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` } })).status;
  };
  const chat = async (from: string) => {
    const id = (await pool.query('SELECT id FROM conversations WHERE channel_id = $1 AND external_id = $2', [ch.id, from])).rows[0].id;
    return (await c.get(`/inbox/conversations/${id}`)).body;
  };
  const reply = async (from: string, body: string) => { expect((await c.post(`/inbox/conversations/${(await chat(from)).id}/messages`, { body })).status).toBe(201); };
  return { c, row, deliver, chat, reply };
}
const allOk = (statuses: number[]) => expect(statuses.filter((s) => s !== 200)).toEqual([]);
const bodies = (d: { messages: { body: string }[] }) => d.messages.map((m) => m.body);
const listed = async (c: Client, id: number) => (await c.get('/inbox/conversations')).body.data.find((x: any) => x.id === id);
const MIN = 60_000;
const later = () => new Date(Date.now() + 10 * MIN); // for jobs that wait before they run

describe.each(KINDS)('%s: messages keep the order they were sent', (kind) => {
  it('arriving almost together, first contact and later', async () => {
    const { c, deliver, chat } = await connect(kind);
    for (const i of range(12)) {
      const from = `8551000${i}`;
      const t = Date.now() - 5 * MIN;
      const texts = range(5).map((k) => `m${k}`);
      if (i % 2) { allOk([await deliver(payload(kind, from, { text: 'first', at: t - MIN }))]); texts.unshift('first'); }
      allOk(await Promise.all(shuffled(range(5), i).map((k) => deliver(payload(kind, from, { text: `m${k}`, at: t + k * 1000 })))));
      const d = await chat(from);
      expect(bodies(d)).toEqual(texts);
      expect(d.unread).toBe(texts.length);
      expect(await listed(c, d.id)).toMatchObject({ lastMessagePreview: 'm4', lastDirection: 'in' });
    }
  });

  it('a delayed message takes its place and shows when it was sent; the newer preview stays', async () => {
    const { c, deliver, chat } = await connect(kind);
    const t = Math.floor((Date.now() - 30 * MIN) / 1000) * 1000;
    const late = payload(kind, '85520001', { text: 'late', at: t + 60_000 });
    allOk([await deliver(payload(kind, '85520001', { text: 'one', at: t })), await deliver(payload(kind, '85520001', { text: 'three', at: t + 120_000 })), await deliver(late)]);
    const d = await chat('85520001');
    expect(bodies(d)).toEqual(['one', 'late', 'three']);
    expect(d.messages.map((m: any) => +new Date(m.sentAt))).toEqual([t, t + 60_000, t + 120_000]);
    expect(await listed(c, d.id)).toMatchObject({ lastMessagePreview: 'three', unread: 3 });
  });

  it('repeated webhook calls, also at the same moment, change nothing', async () => {
    const { c, deliver, chat } = await connect(kind);
    const t = Date.now() - 30 * MIN;
    const first = payload(kind, '85530001', { text: 'one', at: t });
    allOk(await Promise.all(range(4).map(() => deliver(first))));
    allOk([await deliver(payload(kind, '85530001', { text: 'two', at: t + 5000 }))]);
    const before = await chat('85530001');
    allOk(await Promise.all(range(4).map(() => deliver(first))));
    const d = await chat('85530001');
    expect(bodies(d)).toEqual(['one', 'two']);
    expect(d.messages).toEqual(before.messages);
    expect(await listed(c, d.id)).toMatchObject({ lastMessagePreview: 'two', unread: 2 });
  });

  it('with the same time, they stay in the order they reached us', async () => {
    const { row, chat } = await connect(kind);
    const at = Date.now() - MIN;
    fake.lookupMs['85540001'] = 60; // the first call waits for the customer's name, the others must not overtake it
    await Promise.all(range(12).map((i) => ingestMeta(row, payload(kind, '85540001', { text: `m${i}`, at }))));
    expect(bodies(await chat('85540001'))).toEqual(range(12).map((i) => `m${i}`));
    // Several in one call: in the order Meta lists them.
    await ingestMeta(row, payload(kind, '85540002', ...range(4).map((i) => ({ text: `n${i}`, at }))));
    expect(bodies(await chat('85540002'))).toEqual(range(4).map((i) => `n${i}`));
  });

  it('without a usable time, they go last, as they arrive', async () => {
    const { deliver, chat } = await connect(kind);
    const t = Date.now() - 30 * MIN;
    const inAYear = Date.now() + 365 * 24 * 60 * MIN;
    allOk([await deliver(payload(kind, '85550001', { text: 'one', at: t }))]);
    allOk([await deliver(payload(kind, '85550001', { text: 'no time' }))]);
    allOk([await deliver(payload(kind, '85550001', { text: 'nonsense', at: 'yesterday' }))]);
    allOk([await deliver(payload(kind, '85550001', { text: 'in a year', at: inAYear }))]);
    allOk([await deliver(payload(kind, '85550001', { text: 'now', at: Date.now() }))]);
    const d = await chat('85550001');
    expect(bodies(d)).toEqual(['one', 'no time', 'nonsense', 'in a year', 'now']);
    for (const m of d.messages.slice(1)) expect(Math.abs(Date.now() - +new Date(m.sentAt))).toBeLessThan(MIN);
  });

  it('messages stored before this rule keep their order, and new ones follow them', async () => {
    const { deliver, chat } = await connect(kind);
    const t = Date.now() - 30 * MIN;
    allOk([await deliver(payload(kind, '85560001', { text: 'old 1', at: t + 9000 })), await deliver(payload(kind, '85560001', { text: 'old 2', at: t + 9500 }))]);
    const { id } = await chat('85560001');
    await pool.query('UPDATE messages SET position = 0 WHERE conversation_id = $1', [id]);
    allOk([await deliver(payload(kind, '85560001', { text: 'new', at: t }))]);
    expect(bodies(await chat('85560001'))).toEqual(['old 1', 'old 2', 'new']);
  });

  it('a reply stands between what the customer sent before and after it, whenever those arrive', async () => {
    const { deliver, chat, reply } = await connect(kind);
    const t = Math.floor((Date.now() - 10 * MIN) / 1000) * 1000;
    allOk([await deliver(payload(kind, '85570001', { text: 'question', at: t }))]);
    const before = payload(kind, '85570001', { text: 'sent before the reply', at: t + 20_000 });
    const after = payload(kind, '85570001', { text: 'sent after the reply', at: t + 40_000 });
    await reply('85570001', 'reply');
    expect(bodies(await chat('85570001'))).toEqual(['question', 'reply']); // still being sent
    fake.date = new Date(t + 30_000);
    await drainJobs();
    allOk([await deliver(after), await deliver(before)]);
    expect(bodies(await chat('85570001'))).toEqual(['question', 'sent before the reply', 'reply', 'sent after the reply']);
  });

  it('a reply never goes above a message it was written under, whatever Meta’s answer says', async () => {
    const { deliver, chat, reply } = await connect(kind);
    const t = Date.now() - 10 * MIN;
    allOk([await deliver(payload(kind, '85580001', { text: 'question', at: t }))]);
    fake.date = new Date(t - 5 * MIN);
    await reply('85580001', 'early clock');
    await drainJobs();
    fake.date = null; // no Date header
    await reply('85580001', 'no clock');
    await drainJobs();
    const d = await chat('85580001');
    expect(bodies(d)).toEqual(['question', 'early clock', 'no clock']);
    expect(d.messages.map((m: any) => m.status)).toEqual(['received', 'sent', 'sent']);
  });

  it('a reply that could not be sent goes where it was finally sent; replies waiting behind it stay behind', async () => {
    const { c, deliver, chat, reply } = await connect(kind);
    const t = Date.now() - 10 * MIN;
    allOk([await deliver(payload(kind, '85590001', { text: 'question', at: t }))]);
    fake.down = true;
    await reply('85590001', 'reply 1');
    for (const i of range(3)) await drainJobs(new Date(Date.now() + (i + 1) * 10 * MIN));
    let d = await chat('85590001');
    expect(d.messages[1]).toMatchObject({ body: 'reply 1', status: 'failed' });
    allOk([await deliver(payload(kind, '85590001', { text: 'hello?', at: t + MIN }))]);
    fake.down = false;
    expect((await c.post(`/inbox/conversations/${d.id}/messages/${d.messages[1].id}/retry`)).status).toBe(200);
    await reply('85590001', 'reply 2');
    await drainJobs();
    d = await chat('85590001');
    expect(bodies(d)).toEqual(['question', 'hello?', 'reply 1', 'reply 2']);
    expect(fake.sent).toEqual(['reply 1', 'reply 2']);
  });
});

describe('Meta webhooks that wait for each other', () => {
  it('a slow name lookup holds up only its own chat', async () => {
    const { deliver, chat } = await connect('messenger');
    fake.lookupMs['85510'] = 1500;
    const slow = deliver(payload('messenger', '85510', { text: 'slow', at: Date.now() }));
    await sleep(50);
    const start = Date.now();
    allOk([await deliver(payload('messenger', '85511', { text: 'quick', at: Date.now() }))]);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(bodies(await chat('85511'))).toEqual(['quick']);
    allOk([await slow]);
  });

  it('calls that share chats in a different order don’t block each other', async () => {
    const { row, chat } = await connect('whatsapp');
    const at = Date.now() - MIN;
    const both = (a: string, b: string, text: string) => {
      const [x, y] = [payload('whatsapp', a, { text, at }), payload('whatsapp', b, { text, at })] as any[];
      return { ...x, entry: [...x.entry, ...y.entry] };
    };
    await Promise.all([ingestMeta(row, both('8551', '8552', 'A')), ingestMeta(row, both('8552', '8551', 'B')), ingestMeta(row, both('8551', '8552', 'C'))]);
    expect(bodies(await chat('8551'))).toEqual(['A', 'B', 'C']);
    expect(bodies(await chat('8552'))).toEqual(['A', 'B', 'C']);
  });

  it('a call that fails lets the next one through', async () => {
    const { row, chat } = await connect('whatsapp');
    const at = Date.now() - MIN;
    const broken = ingestMeta(row, payload('whatsapp', '8553', { text: 'the database refuses \u0000', at }));
    const next = ingestMeta(row, payload('whatsapp', '8553', { text: 'next', at }));
    await expect(broken).rejects.toThrow();
    expect(await next).toBe(1);
    expect(bodies(await chat('8553'))).toEqual(['next']);
  });
});

describe('WhatsApp: STOP/START and delivery reports out of order', () => {
  const optedOut = async (id: number) => (await pool.query('SELECT opted_out_at IS NOT NULL AS o FROM conversations WHERE id = $1', [id])).rows[0].o;

  it('the customer’s latest word counts, also when an older one arrives after it', async () => {
    const { deliver, chat } = await connect('whatsapp');
    const t = Date.now() - 30 * MIN;
    allOk([await deliver(payload('whatsapp', '8561', { text: 'hi', at: t })), await deliver(payload('whatsapp', '8561', { text: 'STOP', at: t + 9000 })), await deliver(payload('whatsapp', '8561', { text: 'START', at: t + 5000 }))]);
    expect(await optedOut((await chat('8561')).id)).toBe(true);
    allOk([await deliver(payload('whatsapp', '8561', { text: 'START', at: t + 20_000 })), await deliver(payload('whatsapp', '8561', { text: 'STOP', at: t + 15_000 }))]);
    expect(await optedOut((await chat('8561')).id)).toBe(false);
  });

  it('a failure report that overtakes the answer to our send is applied', async () => {
    const { deliver, chat, reply } = await connect('whatsapp');
    allOk([await deliver(payload('whatsapp', '8562', { text: 'hi', at: Date.now() - MIN }))]);
    fake.onSend = async (id) => { allOk([await deliver(failure(id))]); };
    await reply('8562', 'Are you there?');
    await drainJobs();
    fake.onSend = null;
    expect((await chat('8562')).messages.at(-1)).toMatchObject({ body: 'Are you there?', status: 'sent' });
    await drainJobs(later());
    expect((await chat('8562')).messages.at(-1)).toMatchObject({ status: 'failed', error: expect.stringMatching(/could not deliver/) });
  });

  it('a repeated failure report does not stop a reply that is being tried again', async () => {
    const { c, deliver, chat, reply } = await connect('whatsapp');
    allOk([await deliver(payload('whatsapp', '8563', { text: 'hi', at: Date.now() - MIN }))]);
    let id = '';
    fake.onSend = async (x) => { id = x; };
    await reply('8563', 'Are you there?');
    await drainJobs();
    const report = failure(id);
    allOk([await deliver(report)]);
    let d = await chat('8563');
    expect(d.messages.at(-1).status).toBe('failed');
    expect((await c.post(`/inbox/conversations/${d.id}/messages/${d.messages.at(-1).id}/retry`)).status).toBe(200);
    allOk([await deliver(report)]);
    await drainJobs();
    await drainJobs(later());
    d = await chat('8563');
    expect(d.messages.at(-1)).toMatchObject({ body: 'Are you there?', status: 'sent', error: null });
    expect(fake.sent).toEqual(['Are you there?', 'Are you there?']);
  });

  it('reports about unknown messages, or another workspace’s, change nothing', async () => {
    const [a, b] = [await connect('whatsapp'), await connect('whatsapp')];
    allOk([await a.deliver(payload('whatsapp', '8564', { text: 'hi', at: Date.now() - MIN }))]);
    let id = '';
    fake.onSend = async (x) => { id = x; };
    await a.reply('8564', 'Hello');
    await drainJobs();
    allOk([await b.deliver(failure(id)), await b.deliver(failure('wamid.not-ours'))]);
    await drainJobs(later());
    expect((await a.chat('8564')).messages.at(-1)).toMatchObject({ body: 'Hello', status: 'sent' });
  });
});

describe('metaTime', () => {
  it('reads milliseconds and whole seconds, as numbers or text', () => {
    const at = new Date('2026-05-04T03:02:01.234Z');
    expect(metaTime(+at)).toEqual(at);
    expect(metaTime(String(+at))).toEqual(at);
    expect(metaTime(String(Math.floor(+at / 1000)))).toEqual(new Date('2026-05-04T03:02:01Z'));
    expect(metaTime(Math.floor(+at / 1000) + 0.1234567)?.getTime()).toSatisfy(Number.isInteger);
  });
  it('ignores missing and impossible values', () => {
    for (const x of [undefined, null, '', 'soon', NaN, 0, 1, -5, Infinity, {}, Date.now() * 1000, Date.now() + 2 * 60 * MIN]) expect(metaTime(x)).toBeUndefined();
  });
});
