/**
 * Comments between colleagues inside an Inbox conversation: customers never get them, only people who may open the
 * conversation see them, they keep their place in the thread, and the right colleagues are told.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { tx } from '../src/db/index.ts';
import { ctxForUser } from '../src/lib/auth.ts';
import { canOnConversation } from '../src/lib/permissions.ts';
import { conversationViewers } from '../src/routes/chatComments.ts';
import { subscribeVisitor, stopListening } from '../src/inbox/events.ts';
import { recordInbound, type ChannelRow } from '../src/inbox/store.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await stopListening(); await (await getApp()).close(); await pool.end(); });

type Person = Awaited<ReturnType<typeof inviteUser>>;
let owner: Client, ownerId = 0, ws = 0, n = 1;
let rita: Person, sam: Person; // Sales reps without a team: they open their own and unassigned chats
let mona: Person, vic: Person; // Manager and Viewer: every chat; Vic can't reply
beforeAll(async () => {
  const s = await signup('Olga Owner');
  owner = s.c; ownerId = s.me.user.id;
  ws = Number((await pool.query('SELECT workspace_id FROM memberships WHERE user_id = $1', [ownerId])).rows[0].workspace_id);
  rita = await inviteUser(owner, 'Sales rep', 'Rita Rep'); sam = await inviteUser(owner, 'Sales rep', 'Sam Rep');
  mona = await inviteUser(owner, 'Manager', 'Mona Manager'); vic = await inviteUser(owner, 'Viewer', 'Vic Viewer');
});

async function channel(kind: string): Promise<ChannelRow> {
  return (await pool.query(`INSERT INTO channels (workspace_id, kind, name, public_key, status) VALUES ($1, $2, $2, $3, 'active') RETURNING *`, [ws, kind, `cc${ws}-${n++}`])).rows[0];
}
const says = async (ch: ChannelRow, chatId: string, body: string, position?: number) =>
  (await tx((db) => recordInbound(db, { channel: ch, chatId, kind: 'direct', title: 'Dara', profile: { name: 'Dara' }, messageId: `m${n++}`, position, senderName: 'Dara', body })))!.conversationId;
async function chat(o: { kind?: string; assigneeId?: number | null; contactId?: number; body?: string } = {}) {
  const ch = await channel(o.kind ?? 'whatsapp'), chatId = `c${n++}`;
  const id = await says(ch, chatId, o.body ?? 'Hello', 100);
  await pool.query('UPDATE conversations SET assignee_id = $2, contact_id = $3, unread = 0 WHERE id = $1', [id, o.assigneeId ?? null, o.contactId ?? null]);
  return { id, ch, chatId };
}
const comment = async (c: Client, id: number, body: string, notify: number[] = []) => {
  const r = await c.post(`/inbox/conversations/${id}/comments`, { body, notify });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as number;
};
const thread = async (c: Client, id: number) => ((await c.get(`/inbox/conversations/${id}`)).body.messages as any[]).map((m) => `${m.comment ? '#' : ''}${m.body}`);
const told = async (p: { id: number }, id: number, unread = true) => (await pool.query(`SELECT title, body FROM notifications WHERE user_id = $1 AND entity_type = 'conversation' AND entity_id = $2 AND kind = 'comment'
  ${unread ? 'AND read_at IS NULL' : ''} ORDER BY id`, [p.id, id])).rows as { title: string; body: string }[];

describe('customers never get a comment', () => {
  it('changes nothing about the conversation and sends nothing', async () => {
    const { id } = await chat();
    const state = async () => (await pool.query(`SELECT cv.*, (SELECT count(*) FROM messages WHERE conversation_id = cv.id) AS messages, (SELECT count(*) FROM jobs) AS jobs,
      (SELECT count(*) FROM audit_events WHERE entity_type = 'conversation' AND entity_id = cv.id) AS audits FROM conversations cv WHERE cv.id = $1`, [id])).rows[0];
    await owner.patch(`/inbox/conversations/${id}`, { status: 'closed' });
    const before = await state();
    await comment(owner, id, 'He asked for a discount before', [mona.id]);
    expect(await state()).toEqual(before); // still closed, unassigned, same preview, no message, no job
  });

  it('is not in the website visitor’s chat, and their open chat is not even told', async () => {
    const ch = (await owner.post('/channels', { kind: 'webchat', name: 'Site' })).body;
    const app = await getApp();
    const say = await app.inject({ method: 'POST', url: `/api/v1/public/webchat/${ch.publicKey}/messages`, payload: { body: 'Do you deliver?', name: 'Grace' } });
    const token = say.json().token as string;
    const id = Number((await pool.query('SELECT max(id) AS id FROM conversations WHERE channel_id = $1', [ch.id])).rows[0].id);
    const heard: string[] = [];
    const stop = await subscribeVisitor(id, (e) => { heard.push(e); });
    await comment(owner, id, 'Secret: give 10%');
    await new Promise((r) => setTimeout(r, 200));
    expect(heard).toEqual([]);
    await owner.post(`/inbox/conversations/${id}/messages`, { body: 'Yes, every day' });
    await expect.poll(() => heard).toEqual(['messages']);
    stop!();
    const seen = await app.inject({ method: 'GET', url: `/api/v1/public/webchat/${ch.publicKey}/messages`, headers: { 'x-chat-token': token }, query: { token } });
    expect(seen.statusCode).toBe(200);
    expect(seen.body).toContain('Yes, every day');
    expect(seen.body).not.toContain('Secret');
  });
});

describe('who may read, write and delete', () => {
  it('everyone who may open the conversation reads and writes; nobody else learns of it', async () => {
    const { id } = await chat({ assigneeId: rita.id });
    await comment(rita.c, id, 'He wants the large one');
    await comment(vic.c, id, 'Seen'); // may read chats but not reply to them
    expect((await vic.c.post(`/inbox/conversations/${id}/messages`, { body: 'Hi' })).status).toBe(403);
    expect(await thread(mona.c, id)).toEqual(['Hello', '#He wants the large one', '#Seen']);
    // Sam may not open Rita's chats.
    for (const r of [await sam.c.get(`/inbox/conversations/${id}`), await sam.c.get(`/inbox/conversations/${id}/messages?beforeComment=99999999`), await sam.c.post(`/inbox/conversations/${id}/comments`, { body: 'x' }),
      await sam.c.get(`/inbox/conversations/${id}/colleagues`)]) expect(r.status).toBe(404);
    expect((await sam.c.get('/inbox/conversations?q=large one')).body.data).toEqual([]);
    expect((await rita.c.get('/inbox/conversations?q=large one')).body.data.map((x: any) => x.id)).toEqual([id]); // the search finds comments
  });

  it('is deleted by its author or an admin only, with the notifications that quote it', async () => {
    const { id } = await chat({ assigneeId: rita.id });
    const mine = await comment(rita.c, id, 'Wrong chat, sorry', [mona.id]), other = await comment(mona.c, id, 'Fine');
    const canDelete = async (c: Client) => ((await c.get(`/inbox/conversations/${id}`)).body.messages as any[]).filter((m) => m.comment).map((m) => m.canDelete);
    expect([await canDelete(rita.c), await canDelete(mona.c), await canDelete(owner), await canDelete(vic.c)]).toEqual([[true, false], [false, true], [true, true], [false, false]]);
    expect((await mona.c.del(`/inbox/conversations/${id}/comments/${mine}`)).status).toBe(403);
    expect((await sam.c.del(`/inbox/conversations/${id}/comments/${mine}`)).status).toBe(404);
    const elsewhere = await chat();
    expect((await rita.c.del(`/inbox/conversations/${elsewhere.id}/comments/${mine}`)).status).toBe(404);
    expect(await told(mona, id)).toHaveLength(1);
    expect((await rita.c.del(`/inbox/conversations/${id}/comments/${mine}`)).status).toBe(204);
    expect(await told(mona, id)).toEqual([]);
    expect((await owner.del(`/inbox/conversations/${id}/comments/${other}`)).status).toBe(204);
    expect(await thread(rita.c, id)).toEqual(['Hello']);
    expect((await owner.del(`/inbox/conversations/${id}/comments/${other}`)).status).toBe(404);
    expect((await owner.get('/inbox/conversations?q=Wrong chat')).body.data).toEqual([]);
  });

  it('another workspace sees and touches nothing', async () => {
    const { id } = await chat();
    const c = await comment(owner, id, 'Ours');
    const other = (await signup('Else')).c;
    expect((await other.get(`/inbox/conversations/${id}`)).status).toBe(404);
    expect((await other.post(`/inbox/conversations/${id}/comments`, { body: 'x' })).status).toBe(404);
    expect((await other.del(`/inbox/conversations/${id}/comments/${c}`)).status).toBe(404);
    expect((await owner.post(`/inbox/conversations/${id}/comments`, { body: 'x', notify: [(await signup('Third')).me.user.id] })).status).toBe(422);
  });

  it('refuses an empty or endless comment', async () => {
    const { id } = await chat();
    for (const body of ['', '   ', 'x'.repeat(4001)]) expect((await owner.post(`/inbox/conversations/${id}/comments`, { body })).status).toBe(400);
  });
});

describe('who is told', () => {
  it('offers exactly the colleagues who may open the conversation', async () => {
    // The list is one query; it must agree with the rule every request is checked with, for all roles and teams.
    const team = await pool.query(`INSERT INTO teams (workspace_id, name) VALUES ($1, 'North') RETURNING id`, [ws]);
    const ann = await inviteUser(owner, 'Sales rep', 'Ann North'), bob = await inviteUser(owner, 'Sales rep', 'Bob North');
    for (const p of [ann, bob]) await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [team.rows[0].id, p.id]);
    const own = await inviteUser(owner, 'Sales rep', 'Own Only'), none = await inviteUser(owner, 'Sales rep', 'No Inbox'), gone = await inviteUser(owner, 'Manager', 'Gone');
    for (const [p, scope] of [[own, 'own'], [none, 'none']] as const) {
      const role = (await pool.query(`INSERT INTO roles (workspace_id, name) VALUES ($1, $2) RETURNING id`, [ws, `chats ${scope}`])).rows[0].id;
      await pool.query(`INSERT INTO role_grants (role_id, entity, action, scope) VALUES ($1, 'conversation', 'view', $2)`, [role, scope]);
      await pool.query('UPDATE memberships SET role_id = $1 WHERE user_id = $2 AND workspace_id = $3', [role, p.id, ws]);
    }
    await pool.query(`UPDATE memberships SET status = 'disabled' WHERE user_id = $1`, [gone.id]).catch(() => pool.query('UPDATE users SET is_active = false WHERE id = $1', [gone.id]));
    const everyone = [ownerId, ...[rita, sam, mona, vic, ann, bob, own, none, gone].map((p) => p.id)];
    for (const assignee of [null, ownerId, rita.id, ann.id, own.id, none.id]) {
      const expected = [];
      for (const u of everyone) { const ctx = await ctxForUser(ws, u); if (ctx && canOnConversation(ctx, 'view', { assignee_id: assignee })) expected.push(u); }
      expect((await conversationViewers(ws, assignee)).map((u) => u.id).sort((a, b) => a - b), `assignee ${assignee}`).toEqual(expected.sort((a, b) => a - b));
      expect(expected).not.toContain(gone.id);
    }
    const { id } = await chat({ assigneeId: ann.id });
    const names = ((await ann.c.get(`/inbox/conversations/${id}/colleagues`)).body.data as any[]).map((u) => u.name);
    expect(names).toEqual(['Bob North', 'Mona Manager', 'Olga Owner', 'Vic Viewer']); // not Ann herself, not other reps
  });

  it('tells who was picked every time, the assignee once until read, and the one who asked about the answer', async () => {
    const { id } = await chat({ assigneeId: rita.id });
    await comment(mona.c, id, 'Can he pay later?', [vic.id, vic.id, mona.id]);
    expect(await told(vic, id)).toEqual([{ title: 'Mona Manager asks you to look at the chat with Dara', body: 'Can he pay later?' }]);
    expect(await told(rita, id)).toEqual([{ title: 'Mona Manager commented on the chat with Dara', body: 'Can he pay later?' }]);
    expect(await told(mona, id)).toEqual([]);
    await comment(mona.c, id, 'It is urgent', [vic.id]);
    expect([(await told(vic, id)).length, (await told(rita, id)).length]).toEqual([2, 1]);
    expect(await told({ id: ownerId }, id)).toEqual([]); // may open it, but it doesn't concern them
    await comment(vic.c, id, 'Yes, 30 days');
    expect(await told(mona, id)).toEqual([{ title: 'Vic Viewer commented on the chat with Dara', body: 'Yes, 30 days' }]);
    // Opening the conversation marks them read.
    expect((await mona.c.get(`/inbox/conversations/${id}`)).body.hasNotice).toBe(true);
    await mona.c.post(`/inbox/conversations/${id}/read`, {});
    expect((await mona.c.get(`/inbox/conversations/${id}`)).body.hasNotice).toBe(false);
    expect(await told(mona, id)).toEqual([]);
  });

  it('does not tell someone who may no longer open the conversation, and refuses to pick them', async () => {
    const { id } = await chat();
    await comment(sam.c, id, 'I know him'); // unassigned: Sam may open it
    await owner.patch(`/inbox/conversations/${id}`, { assigneeId: rita.id });
    await comment(rita.c, id, 'Thanks');
    expect(await told(sam, id)).toEqual([]);
    const r = await rita.c.post(`/inbox/conversations/${id}/comments`, { body: 'Sam?', notify: [mona.id, sam.id] });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toContain('can’t open this conversation');
    expect(await told(mona, id)).toEqual([]);
    expect(await thread(rita.c, id)).toEqual(['Hello', '#I know him', '#Thanks']);
  });

  it('an unread comment does not swallow the notification of the customer’s next message', async () => {
    const { id, ch, chatId } = await chat({ assigneeId: rita.id });
    await pool.query('DELETE FROM notifications WHERE user_id = $1', [rita.id]);
    await comment(mona.c, id, 'Please answer today');
    await says(ch, chatId, 'Are you there?', 101);
    const kinds = (await pool.query('SELECT kind FROM notifications WHERE user_id = $1 AND entity_id = $2 ORDER BY id', [rita.id, id])).rows.map((r) => r.kind);
    expect(kinds).toEqual(['comment', 'message']);
  });
});

describe('its place in the thread', () => {
  it('stays after the message it was written after, also when an older message arrives late', async () => {
    const { id, ch, chatId } = await chat();
    await comment(owner, id, 'first'); await comment(owner, id, 'second');
    await says(ch, chatId, 'late', 99); await says(ch, chatId, 'next', 101);
    await comment(owner, id, 'third');
    expect(await thread(owner, id)).toEqual(['late', 'Hello', '#first', '#second', 'next', '#third']);
  });

  it('comes first in a conversation without messages', async () => {
    const { id, ch, chatId } = await chat();
    await pool.query('DELETE FROM messages WHERE conversation_id = $1', [id]);
    await comment(owner, id, 'Call before writing');
    await says(ch, chatId, 'Hi', 0);
    expect(await thread(owner, id)).toEqual(['#Call before writing', 'Hi']);
  });

  it('pages through messages and comments together: nothing twice, nothing missing', async () => {
    const { id, ch, chatId } = await chat({ body: 'x0' });
    await pool.query('UPDATE messages SET position = 0 WHERE conversation_id = $1', [id]);
    const all = ['x0'];
    for (let i = 1; i <= 130; i++) {
      if (i % 3 === 0) { await comment(owner, id, `x${i}`); all.push(`#x${i}`); } else { await says(ch, chatId, `x${i}`, 100 + i - (i % 2)); all.push(`x${i}`); }
    }
    const expected = await (async () => { // the order the thread has when read in one go
      const r = await pool.query(`SELECT body, p1, p2, p3 FROM (SELECT body, position AS p1, id AS p2, 0 AS p3 FROM messages WHERE conversation_id = $1
        UNION ALL SELECT '#' || body, after_position, after_id, id FROM conversation_comments WHERE conversation_id = $1) t ORDER BY p1, p2, p3`, [id]);
      return r.rows.map((x) => x.body as string);
    })();
    expect([...expected].sort()).toEqual([...all].sort());
    const got: string[] = [];
    let r = (await owner.get(`/inbox/conversations/${id}`)).body as { messages: any[]; hasOlder: boolean };
    const sizes = [];
    for (;;) {
      sizes.push(r.messages.length);
      got.unshift(...r.messages.map((m) => `${m.comment ? '#' : ''}${m.body}`));
      if (!r.hasOlder) break;
      const first = r.messages[0];
      r = (await owner.get(`/inbox/conversations/${id}/messages?${first.comment ? 'beforeComment' : 'beforeId'}=${first.id}`)).body;
    }
    expect(sizes).toEqual([50, 50, 31]);
    expect(got).toEqual(expected);
    for (const q of ['', '?beforeComment=0', '?beforeComment=x', '?beforeId=-1']) expect((await owner.get(`/inbox/conversations/${id}/messages${q}`)).status, q).toBe(400);
  }, 30000);
});

describe('in the customer’s history', () => {
  it('shows comments under All, Chats and Notes, to those who may open the chat', async () => {
    const co = (await owner.post('/companies', { name: 'Blue Lotus' })).body.id;
    const contact = (await owner.post('/contacts', { firstName: 'Dara', primaryCompanyId: co })).body.id;
    const { id } = await chat({ contactId: contact, assigneeId: rita.id });
    const gone = await comment(rita.c, id, 'oops');
    await comment(rita.c, id, 'Offer 5%', [mona.id]);
    await owner.del(`/inbox/conversations/${id}/comments/${gone}`);
    const seen = async (c: Client, path: string, kind: string) => ((await c.get(`/timeline/${path}?kind=${kind}`)).body.items as any[]).filter((i) => i.type === 'comment').map((i) => i.data);
    for (const path of [`contact/${contact}`, `company/${co}`]) for (const kind of ['all', 'chat', 'note']) {
      const [d, ...more] = await seen(owner, path, kind);
      expect(more).toEqual([]);
      expect(d).toMatchObject({ body: 'Offer 5%', authorName: 'Rita Rep', notifiedNames: ['Mona Manager'], conversationId: id, channelKind: 'whatsapp', title: 'Dara' });
      expect(await seen(sam.c, path, kind)).toEqual([]); // may open the customer, not the chat
    }
    expect(await seen(owner, `contact/${contact}`, 'event')).toEqual([]);
    // Paging one by one crosses from comments to the other entries and back.
    let before = ''; const types: string[] = [];
    do {
      const r = (await owner.get(`/timeline/contact/${contact}?limit=1${before}`)).body;
      types.push(...r.items.map((i: any) => i.type)); before = r.nextCursor ? `&before=${r.nextCursor}` : '';
    } while (before);
    expect(types.filter((t) => t === 'comment')).toHaveLength(1);
    expect(types.filter((t) => t === 'chat')).toHaveLength(1);
    // A chat day opens to its messages only: its comments are entries of their own.
    const day = ((await owner.get(`/timeline/contact/${contact}?kind=chat`)).body.items as any[]).find((i) => i.type === 'chat').data.day;
    expect((await owner.get(`/inbox/conversations/${id}/messages?day=${day}`)).body.messages.map((m: any) => m.body)).toEqual(['Hello']);
  });
});
