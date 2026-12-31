/** Which customers still wait for an answer: not "unread" (opening a chat ends that), but nobody has replied. */
import { afterAll, describe, expect, it } from 'vitest';
import { q, q1, sql, tx } from '../src/db/index.ts';
import { pool } from '../src/db/pool.ts';
import { recordOutside } from '../src/inbox/outside.ts';
import { markFailed } from '../src/inbox/send.ts';
import { recordInbound, type ChannelRow } from '../src/inbox/store.ts';
import { updateWaiting } from '../src/inbox/waiting.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

let next = 1;
/** A workspace with a Telegram channel; `says` is a customer writing (minutes ago). */
async function shop() {
  const { c, me } = await signup();
  const ws = (await q1<{ workspace_id: number }>(sql`SELECT workspace_id FROM memberships WHERE user_id = ${me.user.id}`))!.workspace_id;
  const ch = (await q1<ChannelRow>(sql`INSERT INTO channels (workspace_id, kind, name, status, public_key, config) VALUES (${ws}, 'telegram_bot', 'Shop bot', 'active', ${`waiting${ws}`}, '{}') RETURNING *`))!;
  const at = (min: number) => new Date(Date.now() - min * 60_000);
  let position = 1000;
  const says = async (chat: string, body: string, min: number, extra: { kind?: 'direct' | 'group'; position?: number } = {}) => (await tx((db) => recordInbound(db, {
    channel: ch, chatId: chat, kind: extra.kind ?? 'direct', title: chat, senderName: chat, messageId: `in${next++}`, body, profile: { name: chat },
    sentAt: at(min), position: extra.position ?? position++ } as never)))!.conversationId;
  const waiting = async (as: Client = c) => (await as.get('/inbox/conversations?status=waiting')).body.data as { id: number; title: string; waitingSince: string }[];
  const names = async () => (await waiting()).map((x) => x.title);
  const count = async (as: Client = c) => (await as.get('/inbox/summary')).body.waiting;
  return { c, me, ch, says, waiting, names, count, at, place: () => position++ };
}

describe('customers who wait for an answer', () => {
  it('stay in the list after the chat was opened, longest first, since their first unanswered message', async () => {
    const { c, says, waiting, names, count, at } = await shop();
    const dara = await says('Dara', 'Do you have it in blue?', 50);
    await says('Sokha', 'Hello?', 90);
    await says('Dara', 'Hello?', 5); // asking again doesn't put them at the end of the list
    expect(await names()).toEqual(['Sokha', 'Dara']);
    expect(Math.abs(new Date((await waiting())[1].waitingSince).getTime() - at(50).getTime())).toBeLessThan(5000);
    await c.post(`/inbox/conversations/${dara}/read`);
    expect(await names()).toEqual(['Sokha', 'Dara']);
    expect((await c.get('/inbox/summary')).body).toMatchObject({ unread: 1, waiting: 2 });

    expect((await c.post(`/inbox/conversations/${dara}/messages`, { body: 'Yes, two left' })).status).toBe(201);
    expect(await names()).toEqual(['Sokha']);
    expect(await count()).toBe(1);
    expect((await c.get(`/inbox/conversations/${dara}`)).body.waitingSince).toBeNull();
    await says('Dara', 'Great, one please', 1);
    expect(await names()).toEqual(['Sokha', 'Dara']);

    // Paging goes on where the page before ended.
    await says('Bora', 'Open on Sunday?', 70);
    const p1 = (await c.get('/inbox/conversations?status=waiting&limit=2')).body;
    const p2 = (await c.get(`/inbox/conversations?status=waiting&limit=2&before=${p1.nextCursor}`)).body;
    expect([...p1.data, ...p2.data].map((x: { title: string }) => x.title)).toEqual(['Sokha', 'Bora', 'Dara']);
    expect(p2.nextCursor).toBeNull();
  });

  it('an answer counts when it arrived: not when it failed, also when it was written in another app or comes late', async () => {
    const { c, ch, says, names, place } = await shop();
    const dara = await says('Dara', 'How much?', 30);
    const sent = (await c.post(`/inbox/conversations/${dara}/messages`, { body: '$20' })).body;
    expect(await names()).toEqual([]);
    await markFailed(sent.id, 'Blocked');
    expect(await names()).toEqual(['Dara']);
    await c.post(`/inbox/conversations/${dara}/messages/${sent.id}/retry`);
    expect(await names()).toEqual([]);

    // A question that came in while a reply was still on its way: that reply doesn't answer it, also when it is delivered later.
    await c.post(`/inbox/conversations/${dara}/messages`, { body: 'Or $18 for two' });
    await says('Dara', 'In red too?', 2);
    await q(sql`UPDATE messages SET status = 'sent', position = 999999 WHERE conversation_id = ${dara} AND body = 'Or $18 for two'`);
    await updateWaiting(pool, dara);
    expect(await names()).toEqual(['Dara']);
    await c.post(`/inbox/conversations/${dara}/messages`, { body: 'Yes' });
    expect(await names()).toEqual([]);

    const between = place(); // the owner answered on the phone; we hear of it after the customer's next message
    await says('Sokha', 'Is it open?', 20, { position: between - 1 });
    await says('Sokha', 'And tomorrow?', 10);
    const outside = { channelId: ch.id, chatId: 'Sokha', messageId: 'phone1', body: 'Yes, until 8', senderName: 'Owner', position: between, sentAt: new Date() };
    expect(await recordOutside(outside as never)).toBe(true);
    expect(await names()).toEqual(['Sokha']); // the second question is still open
    await recordOutside({ ...outside, messageId: 'phone2', body: 'Tomorrow too', position: place() } as never);
    expect(await names()).toEqual([]);
    // A message that was held up for a while and was answered long ago asks for nothing.
    await says('Sokha', 'hi', 40, { position: between - 5 });
    expect(await names()).toEqual([]);
  });

  it('what the CRM sends by itself is no answer; groups and STOP don’t wait', async () => {
    const { c, says, names } = await shop();
    const dara = await says('Dara', 'When is it ready?', 30);
    await says('Team group', 'Lunch?', 30, { kind: 'group' });
    await says('Rithy', 'Stop.', 20);
    const b = await c.post('/broadcasts', { name: 'News', body: 'New stock today', audience: {} });
    if (b.status === 201) await c.post(`/broadcasts/${b.body.id}/send`, {});
    await q(sql`INSERT INTO messages (workspace_id, conversation_id, direction, sender_name, body, status, automatic)
      SELECT workspace_id, id, 'out', 'Shop', 'Your invoice is due', 'sent', true FROM conversations WHERE id = ${dara}`);
    await says('Dara', 'Hello?', 1);
    const row = (await c.get('/inbox/conversations?status=waiting')).body.data;
    expect(await names()).toEqual(['Dara']);
    expect(Date.now() - new Date(row[0].waitingSince).getTime()).toBeGreaterThan(25 * 60_000); // since the first question
  });

  it('“No answer needed” and closing end it, and both can be undone; the history says who did it', async () => {
    const { c, says, names } = await shop();
    const contact = (await c.post('/contacts', { firstName: 'Dara' })).body;
    const id = await says('Dara', 'Thank you!', 30);
    await c.patch(`/inbox/conversations/${id}`, { contactId: contact.id });
    const patch = (body: object) => c.patch(`/inbox/conversations/${id}`, body);
    expect((await patch({ waiting: false })).status).toBe(200);
    expect(await names()).toEqual([]);
    await patch({ waiting: true });
    expect(await names()).toEqual(['Dara']);
    await patch({ status: 'closed' });
    expect(await names()).toEqual([]);
    await patch({ status: 'open' }); // opened again to look something up: nobody waits
    expect(await names()).toEqual([]);
    await patch({ status: 'closed' });
    await patch({ status: 'open', waiting: true }); // "Undo"
    expect(await names()).toEqual(['Dara']);
    await patch({ status: 'closed' });
    await says('Dara', 'One more thing', 1); // opens it again
    const [row] = (await c.get('/inbox/conversations?status=waiting')).body.data;
    expect(Date.now() - new Date(row.waitingSince).getTime()).toBeLessThan(5 * 60_000); // not since the "Thank you" of before
    const events = (await c.get(`/timeline/contact/${contact.id}?kind=event`)).body.items.map((i: { data: { changes?: unknown } }) => i.data.changes);
    expect(events).toContainEqual({ needs_answer: [true, false] });
  });

  it('a contact made from a chat takes what was typed in the form, and nothing is made when it is wrong', async () => {
    const { c, says } = await shop();
    const id = await says('Dara', 'Hi', 30);
    const path = `/inbox/conversations/${id}/contact`;
    expect((await c.post(path, { firstName: 'Dara', methods: [{ kind: 'phone', value: 'x' }] })).status).toBe(400);
    expect((await c.get(`/inbox/conversations/${id}`)).body.contactId).toBeNull();
    const made = await c.post(path, { firstName: 'Dara', lastName: 'Sok', methods: [{ kind: 'phone', value: '+855 12 345 678' }] });
    expect(made.status).toBe(201);
    expect((await c.get(`/contacts/${made.body.id}`)).body).toMatchObject({ firstName: 'Dara', lastName: 'Sok', methods: [{ kind: 'phone', value: '+855 12 345 678' }] });
    expect((await c.get(`/inbox/conversations/${id}`)).body.contactId).toBe(made.body.id);
    const viewer = await inviteUser(c, 'Viewer', 'Vic');
    const other = await says('Sokha', 'Hi', 20);
    expect((await viewer.c.post(`/inbox/conversations/${other}/contact`, { firstName: 'Sokha' })).status).toBe(403);
  });

  it('only for people who may answer, and only their own chats', async () => {
    const { c, says, count, waiting } = await shop();
    const id = await says('Dara', 'Hi', 30);
    const viewer = await inviteUser(c, 'Viewer', 'Vic');
    expect(await count(viewer.c)).toBe(0); // reads along, can't answer: not on their menu
    expect((await viewer.c.patch(`/inbox/conversations/${id}`, { waiting: false })).status).toBe(403);
    const other = await signup();
    expect(await waiting(other.c)).toEqual([]);
    expect((await other.c.patch(`/inbox/conversations/${id}`, { waiting: false })).status).toBe(404);
  });
});
