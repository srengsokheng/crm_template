/**
 * Telegram messages are shown in the order they were sent, however they arrive: almost together, late, twice, or after
 * a failure. Webhook calls go over real HTTP, so they are handled by concurrent transactions as in production.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { pool } from '../src/db/pool.ts';
import { setTgUserDriver, stopTelegramUsers, syncTelegramUsers } from '../src/inbox/telegramUser.ts';
import { fakeTelegramUser, incoming } from './fakes/telegramUser.ts';
import { drainJobs, getApp, signup, type Client } from './helpers.ts';

/** Like Telegram: one counter numbers both sides of the bot's chats. sendMessage refuses the texts in `refuse`. */
const tg = { nextId: 1000, refuse: new Set<string>() };
let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const [, id, method] = /^\/bot(\d+):[^/]+\/(\w+)$/.exec(req.url ?? '') ?? [];
      if (method === 'getMe') return reply(200, { ok: true, result: { id: Number(id), is_bot: true, first_name: 'Order bot', username: `order_${id}_bot` } });
      if (method === 'sendMessage') {
        const p = JSON.parse(raw);
        if (tg.refuse.has(p.text)) return reply(403, { ok: false, description: 'Forbidden: bot was blocked by the user' });
        return reply(200, { ok: true, result: { message_id: tg.nextId++, date: now(), chat: { id: p.chat_id } } });
      }
      return reply(200, { ok: true, result: true });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  config.telegram.apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = await (await getApp()).listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => { await stopTelegramUsers(); setTgUserDriver(null); server.close(); await (await getApp()).close(); await pool.end(); });

const now = () => Math.floor(Date.now() / 1000);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
/** The same shuffle every run (a failure can be repeated), different for each seed. */
function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed * 7919 + 17;
  for (let i = out.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2147483648; const j = s % (i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

interface Update { update_id: number; message: Record<string, any> }
let updateId = 1;
/** A customer writes: Telegram gives the message its number now, whenever it gets delivered to us. */
const write = (chat: number, text: string, extra: Record<string, unknown> = {}): Update => {
  const who = { id: chat, first_name: `Customer ${chat}` };
  return { update_id: updateId++, message: { message_id: tg.nextId++, date: now(), chat: { ...who, type: 'private' }, from: who, text, ...extra } };
};

let bots = 0;
async function connectBot() {
  const { c } = await signup();
  const ch = (await c.post('/channels', { kind: 'telegram_bot', token: `${880000 + ++bots}:AAOrderTestToken_0123456789_abcdefgh` })).body;
  const secret = (await pool.query('SELECT webhook_secret FROM channels WHERE id = $1', [ch.id])).rows[0].webhook_secret as string;
  /** Telegram calls the webhook. */
  const deliver = async (u: Update) => (await fetch(`${base}/api/v1/hooks/telegram/${ch.publicKey}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(u),
  })).status;
  return { c, channelId: ch.id as number, deliver };
}
const allOk = (statuses: number[]) => expect(statuses.filter((s) => s !== 200)).toEqual([]);

async function conversation(c: Client, channelId: number, chat: number | string) {
  const id = (await pool.query('SELECT id FROM conversations WHERE channel_id = $1 AND external_id = $2', [channelId, String(chat)])).rows[0].id;
  return (await c.get(`/inbox/conversations/${id}`)).body;
}
const bodies = (d: { messages: { body: string }[] }) => d.messages.map((m) => m.body);
async function listed(c: Client, id: number) { return (await c.get('/inbox/conversations')).body.data.find((x: any) => x.id === id); }

describe('Telegram message order: concurrent webhook calls', () => {
  it('two messages sent almost together stay in order (first contact included)', async () => {
    const { c, channelId, deliver } = await connectBot();
    for (const chat of range(25).map((i) => 1000 + i)) {
      const [a, b] = [write(chat, 'Hello'), write(chat, 'Do you have the X2 arm?')];
      allOk(await Promise.all([deliver(a), deliver(b)]));
      expect(bodies(await conversation(c, channelId, chat))).toEqual(['Hello', 'Do you have the X2 arm?']);
    }
  });

  it('a burst of messages with identical timestamps stays in order', async () => {
    const { c, channelId, deliver } = await connectBot();
    const date = now();
    for (const chat of range(5).map((i) => 1100 + i)) {
      const burst = range(30).map((i) => write(chat, `m${i}`, { date }));
      allOk(await Promise.all(shuffled(burst, chat).map(deliver)));
      const d = await conversation(c, channelId, chat);
      expect(bodies(d)).toEqual(range(30).map((i) => `m${i}`));
      expect(d.unread).toBe(30);
      expect(await listed(c, d.id)).toMatchObject({ lastMessagePreview: 'm29', lastDirection: 'in' });
    }
  });

  it('conversations arriving at the same time don’t disturb each other', async () => {
    const { c, channelId, deliver } = await connectBot();
    const chats = range(8).map((i) => 1200 + i);
    const all = range(12).flatMap((i) => chats.map((chat) => write(chat, `${chat}: ${i}`)));
    allOk(await Promise.all(shuffled(all, 3).map(deliver)));
    for (const chat of chats) expect(bodies(await conversation(c, channelId, chat))).toEqual(range(12).map((i) => `${chat}: ${i}`));
  });

  it('duplicate deliveries, also at the same moment, are stored once', async () => {
    const { c, channelId, deliver } = await connectBot();
    for (const chat of range(5).map((i) => 1300 + i)) {
      const updates = range(6).map((i) => write(chat, `m${i}`));
      allOk(await Promise.all(shuffled([...updates, ...updates, ...updates], chat).map(deliver)));
      allOk(await Promise.all(updates.map(deliver))); // and once more afterwards
      const d = await conversation(c, channelId, chat);
      expect(bodies(d)).toEqual(range(6).map((i) => `m${i}`));
      expect(d.unread).toBe(6);
    }
  });
});

describe('Telegram message order: late and retried deliveries', () => {
  it('a delayed message takes its place, without replacing the newer preview or name', async () => {
    const { c, channelId, deliver } = await connectBot();
    const first = write(2000, 'First');
    const late = write(2000, 'Second, stuck on the way', { date: now() - 1800, chat: { id: 2000, type: 'private', first_name: 'Dara', username: 'old_name' } });
    const third = write(2000, 'Third', { chat: { id: 2000, type: 'private', first_name: 'Dara', username: 'new_name' } });
    allOk([await deliver(first), await deliver(third), await deliver(late)]);
    const d = await conversation(c, channelId, 2000);
    expect(bodies(d)).toEqual(['First', 'Second, stuck on the way', 'Third']);
    expect(d.profile.username).toBe('new_name');
    expect(d.unread).toBe(3);
    expect(await listed(c, d.id)).toMatchObject({ lastMessagePreview: 'Third' });
    // Shown with the time it was sent, not the time it reached us.
    expect(new Date(d.messages[1].sentAt).getTime()).toBe(late.message.date * 1000);
  });

  it('a group keeps its newest name when an older message arrives late', async () => {
    const { c, channelId, deliver } = await connectBot();
    const group = (title: string) => ({ chat: { id: -2050, type: 'supergroup', title } });
    const [before, after] = [write(-2050, 'before', group('Old name')), write(-2050, 'after', group('New name'))];
    allOk([await deliver(after), await deliver(before)]);
    const d = await conversation(c, channelId, -2050);
    expect(d.title).toBe('New name');
    expect(bodies(d)).toEqual(['before', 'after']);
  });

  it('a delivery that failed and is retried by Telegram ends up in place, once', async () => {
    const { c, channelId, deliver } = await connectBot();
    allOk([await deliver(write(2100, 'First'))]);
    const id = (await conversation(c, channelId, 2100)).id;
    // The second message waits for a lock and its query is cancelled: we answer 5xx and nothing is stored.
    const second = write(2100, 'Second');
    const blocker = await pool.connect();
    let failed: number;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [id]);
      const answer = deliver(second);
      const me = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await expect.poll(async () => (await pool.query('SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [me])).rowCount).toBe(1);
      failed = await answer;
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    expect(failed).toBeGreaterThanOrEqual(500);
    expect(bodies(await conversation(c, channelId, 2100))).toEqual(['First']);
    // A newer message gets through first, then Telegram tries again (twice: our first answer got lost).
    allOk([await deliver(write(2100, 'Third')), await deliver(second), await deliver(second)]);
    expect(bodies(await conversation(c, channelId, 2100))).toEqual(['First', 'Second', 'Third']);
  });

  it('the customer’s latest STOP or START counts, whatever arrives last', async () => {
    const { c, channelId, deliver } = await connectBot();
    const optedOut = async (chat: number) => (await pool.query('SELECT opted_out_at IS NOT NULL AS out FROM conversations WHERE channel_id = $1 AND external_id = $2', [channelId, String(chat)])).rows[0].out;
    const [stop, start] = [write(2200, 'STOP'), write(2200, 'START')];
    allOk([await deliver(start), await deliver(stop)]);
    expect(await optedOut(2200)).toBe(false);
    const [stop2, thanks] = [write(2201, 'STOP'), write(2201, 'Thanks')];
    allOk([await deliver(thanks), await deliver(stop2)]);
    expect(await optedOut(2201)).toBe(true); // only another STOP/START overrules it
    expect(bodies(await conversation(c, channelId, 2201)).slice(0, 2)).toEqual(['STOP', 'Thanks']);
  });

  it('older pages keep the order, without gaps or repeats', async () => {
    const { c, channelId, deliver } = await connectBot();
    const updates = range(130).map((i) => write(2300, `m${i}`));
    for (let i = 0; i < updates.length; i += 26) allOk(await Promise.all(shuffled(updates, 5).slice(i, i + 26).map(deliver)));
    const d = await conversation(c, channelId, 2300);
    let all = d.messages, more = d.hasOlder;
    while (more) {
      const page = (await c.get(`/inbox/conversations/${d.id}/messages?beforeId=${all[0].id}`)).body;
      expect(page.messages.length).toBeGreaterThan(0);
      all = [...page.messages, ...all];
      more = page.hasOlder;
    }
    expect(all.map((m: any) => m.body)).toEqual(range(130).map((i) => `m${i}`));
  });
});

describe('Telegram message order: replies', () => {
  const reply = (c: Client, id: number, body: string) => c.post(`/inbox/conversations/${id}/messages`, { body });

  it('questions and replies follow Telegram’s order, whatever the clocks say', async () => {
    const { c, channelId, deliver } = await connectBot();
    // Telegram's clock is an hour ahead of ours, then an hour behind.
    allOk([await deliver(write(3000, 'Question 1', { date: now() + 3600 }))]);
    const { id } = await conversation(c, channelId, 3000);
    await reply(c, id, 'Answer 1');
    expect(bodies(await conversation(c, channelId, 3000))).toEqual(['Question 1', 'Answer 1']); // before it is delivered too
    await drainJobs();
    allOk([await deliver(write(3000, 'Question 2', { date: now() - 3600 }))]);
    await reply(c, id, 'Answer 2');
    await drainJobs();
    const d = await conversation(c, channelId, 3000);
    expect(bodies(d)).toEqual(['Question 1', 'Answer 1', 'Question 2', 'Answer 2']);
    expect(new Date(d.messages[0].sentAt).getTime()).toBeLessThanOrEqual(Date.now()); // never "in an hour"
  });

  it('a message that crossed the reply on the way is shown where Telegram has it', async () => {
    const { c, channelId, deliver } = await connectBot();
    allOk([await deliver(write(3100, 'Hi'))]);
    const { id } = await conversation(c, channelId, 3100);
    const before = write(3100, 'Written before the reply, arrives after it');
    await reply(c, id, 'Reply');
    await drainJobs();
    allOk([await deliver(write(3100, 'Written after the reply')), await deliver(before)]);
    const d = await conversation(c, channelId, 3100);
    expect(bodies(d)).toEqual(['Hi', 'Written before the reply, arrives after it', 'Reply', 'Written after the reply']);
    expect(await listed(c, id)).toMatchObject({ lastMessagePreview: 'Written after the reply', lastDirection: 'in' });
  });

  it('a failed reply stays where it was written; sent again, it moves to where the customer got it', async () => {
    const { c, channelId, deliver } = await connectBot();
    allOk([await deliver(write(3200, 'Are you open?'))]);
    const { id } = await conversation(c, channelId, 3200);
    tg.refuse.add('Yes, until 6');
    await reply(c, id, 'Yes, until 6');
    await drainJobs();
    tg.refuse.clear();
    allOk([await deliver(write(3200, 'Hello??'))]);
    let d = await conversation(c, channelId, 3200);
    expect(d.messages.map((m: any) => [m.body, m.status])).toEqual([['Are you open?', 'received'], ['Yes, until 6', 'failed'], ['Hello??', 'received']]);
    await c.post(`/inbox/conversations/${id}/messages/${d.messages[1].id}/retry`);
    await drainJobs();
    d = await conversation(c, channelId, 3200);
    expect(d.messages.map((m: any) => [m.body, m.status])).toEqual([['Are you open?', 'received'], ['Hello??', 'received'], ['Yes, until 6', 'sent']]);
  });

  it('replies written one after the other stay in that order, also while waiting and when one fails', async () => {
    const { c, channelId, deliver } = await connectBot();
    allOk([await deliver(write(3250, 'Price?'))]);
    const { id } = await conversation(c, channelId, 3250);
    const wrote = ['Price?', 'It is $120', 'With delivery $125', 'Shall I reserve one?'];
    for (const text of wrote.slice(1)) await reply(c, id, text);
    expect(bodies(await conversation(c, channelId, 3250))).toEqual(wrote);
    tg.refuse.add('With delivery $125');
    await drainJobs();
    tg.refuse.clear();
    const d = await conversation(c, channelId, 3250);
    expect(bodies(d)).toEqual(wrote);
    expect(d.messages.map((m: any) => m.status)).toEqual(['received', 'sent', 'failed', 'sent']);
  });

  it('messages stored before positions existed stay first, in their old order', async () => {
    const { c, channelId, deliver } = await connectBot();
    allOk([await deliver(write(3300, 'old 1')), await deliver(write(3300, 'old 2'))]);
    const { id } = await conversation(c, channelId, 3300);
    await pool.query('UPDATE messages SET position = 0 WHERE conversation_id = $1', [id]); // as migration 0046 leaves them
    const [a, b] = [write(3300, 'new 1'), write(3300, 'new 2')];
    allOk([await deliver(b), await deliver(a)]);
    expect(bodies(await conversation(c, channelId, 3300))).toEqual(['old 1', 'old 2', 'new 1', 'new 2']);
  });
});

describe('Telegram message order: personal account', () => {
  it('live bursts and the catch-up after a restart are in order, stored once', async () => {
    const fake = fakeTelegramUser();
    setTgUserDriver(fake.driver);
    await pool.query(`UPDATE channels SET status = 'disabled' WHERE kind = 'telegram_user'`); // other tests' accounts
    const { c } = await signup();
    const phone = '+85512345678';
    const ch = (await c.post('/channels', { kind: 'telegram_user', phone, apiId: 123456, apiHash: '0123456789abcdef0123456789abcdef' })).body;
    expect((await c.post(`/channels/${ch.id}/login`, { code: '12345' })).status).toBe(200);
    const say = (chat: number, n: number) => incoming({ messageId: String(5000 + n), chatId: String(chat), peerRef: `user:${chat}:1`, body: `m${n}`, sentAt: new Date() });
    const chats = range(6).map((i) => 4000 + i);
    // m0–m9 were written while the CRM was off; m10–m19 arrive live while it is still catching up. m9 comes both ways.
    fake.state.unread.set(phone, chats.flatMap((chat) => range(10).map((n) => say(chat, n))));
    const catchUp = syncTelegramUsers();
    await expect.poll(() => fake.state.listeners.get(phone)?.length ?? 0).toBe(1);
    for (const n of shuffled(range(11).map((i) => 9 + i), 7)) for (const chat of chats) fake.deliver(phone, say(chat, n));
    await catchUp;
    await expect.poll(async () => (await pool.query('SELECT count(*)::int AS n FROM messages m JOIN conversations cv ON cv.id = m.conversation_id WHERE cv.channel_id = $1', [ch.id])).rows[0].n, { timeout: 10_000 }).toBe(120);
    for (const chat of chats) {
      const d = await conversation(c, ch.id, chat);
      expect(bodies(d)).toEqual(range(20).map((n) => `m${n}`));
      expect(d.unread).toBe(20);
    }
  });
});

describe('comments between colleagues', () => {
  const texts = (d: { messages: { comment?: boolean; body: string }[] }) => d.messages.map((m) => `${m.comment ? '#' : ''}${m.body}`);

  it('stay right after the reply they were written after once it is sent, and where they were when it is sent again later', async () => {
    const { c, channelId, deliver } = await connectBot();
    const chat = 7701;
    allOk([await deliver(write(chat, 'Do you deliver?'))]);
    const { id } = await conversation(c, channelId, chat);
    const reply = async (body: string) => expect((await c.post(`/inbox/conversations/${id}/messages`, { body })).status).toBe(201);
    const comment = async (body: string) => expect((await c.post(`/inbox/conversations/${id}/comments`, { body })).status).toBe(201);
    // Written before the replies are really sent, which gives them their number.
    await comment('ask Rita'); await reply('Yes'); await comment('free above $50'); await reply('Free above $50'); await comment('done'); await comment('really');
    const written = ['Do you deliver?', '#ask Rita', 'Yes', '#free above $50', 'Free above $50', '#done', '#really'];
    expect(texts(await conversation(c, channelId, chat))).toEqual(written);
    await drainJobs();
    expect(texts(await conversation(c, channelId, chat))).toEqual(written);
    allOk([await deliver(write(chat, 'Great'))]);

    tg.refuse.add('See you');
    await reply('See you'); await drainJobs();
    await comment('he blocked us, call him');
    allOk([await deliver(write(chat, 'Sorry, unblocked'))]);
    tg.refuse.clear();
    const failed = (await conversation(c, channelId, chat)).messages.find((m: { status?: string }) => m.status === 'failed');
    expect((await c.post(`/inbox/conversations/${id}/messages/${failed.id}/retry`, {})).status).toBe(200);
    await drainJobs(); await comment('sent again');
    expect(texts(await conversation(c, channelId, chat)).slice(written.length)).toEqual(['Great', '#he blocked us, call him', 'Sorry, unblocked', 'See you', '#sent again']);
  });
});
