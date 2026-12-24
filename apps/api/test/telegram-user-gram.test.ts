/** The real Telegram user-API driver with a stand-in for the connection: what leaves the account, and what stays private. */
import bigInt from 'big-integer';
import { Api, TelegramClient } from 'telegram';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TgUserIncoming } from '../src/inbox/telegramUser.ts';
import { gramDriver } from '../src/inbox/telegramUserGram.ts';

const user = (id: number, firstName: string, extra = {}) => new Api.User({ id: bigInt(id), firstName, accessHash: bigInt(9), ...extra });
const dara = user(7001, 'Dara');
const me = user(501, 'Sreng', { self: true });
const shop = user(7002, 'ShopBot', { bot: true });
const family = new Api.Chat({ id: bigInt(88), title: 'Family', photo: new Api.ChatPhotoEmpty(), participantsCount: 3, date: 0, version: 1 });
type Entity = Api.User | Api.Chat;
/** A message in `chat`, by the account itself when `out`. */
function msg(id: number, chat: Entity, out: boolean, text = `m${id}`): Api.Message {
  const peerId = chat instanceof Api.User ? new Api.PeerUser({ userId: chat.id }) : new Api.PeerChat({ chatId: chat.id });
  const m = new Api.Message({ id, out, peerId, message: text, date: 1_790_000_000 + id });
  return Object.assign(m, { getChat: async () => chat, getSender: async () => (out ? me : chat instanceof Api.User ? chat : dara) });
}

let handler: { filter: NewMessage; run: (m: Api.Message) => Promise<void> };
let chats: { entity: Entity; unread: number; messages: Api.Message[] }[] = [];
let asked: { minId?: number; limit?: number }[] = [];
beforeEach(() => {
  asked = [];
  vi.spyOn(TelegramClient.prototype, 'connect').mockResolvedValue(true);
  vi.spyOn(TelegramClient.prototype, 'addEventHandler').mockImplementation(((cb: (e: NewMessageEvent) => Promise<void>, filter: NewMessage) => {
    handler = { filter, run: async (m) => { if (!(filter.incoming && m.out)) await cb({ message: m } as NewMessageEvent); } };
  }) as never);
  vi.spyOn(TelegramClient.prototype, 'getDialogs').mockImplementation((async () => chats.map((c) => ({
    entity: c.entity, unreadCount: c.unread, isUser: c.entity instanceof Api.User, message: c.messages.at(-1) }))) as never);
  vi.spyOn(TelegramClient.prototype, 'getMessages').mockImplementation((async (entity: Entity, p: { minId?: number; limit: number }) => {
    asked.push(p);
    return chats.find((c) => c.entity === entity)!.messages.filter((m) => m.id > (p.minId ?? 0)).slice(-p.limit).reverse(); // newest first
  }) as never);
});
afterEach(() => { vi.restoreAllMocks(); });
const open = () => gramDriver.open(1, 'hash', '');
const brief = (list: TgUserIncoming[]) => list.map((m) => `${m.chatId} ${m.own ? 'own' : 'in'} ${m.body} (${m.senderName})`);

it('new messages: the owner’s own ones only when asked; never bots, notes to self or (unasked) groups', async () => {
  for (const [opts, want] of [
    [{ groups: false, own: false }, ['7001 in m1 (Dara)']],
    [{ groups: false, own: true }, ['7001 in m1 (Dara)', '7001 own m2 (Sreng)']],
    [{ groups: true, own: true }, ['7001 in m1 (Dara)', '7001 own m2 (Sreng)', '-88 in m5 (Dara)', '-88 own m6 (Sreng)']],
  ] as const) {
    const got: TgUserIncoming[] = [];
    (await open()).listen((m) => got.push(m), opts);
    for (const m of [msg(1, dara, false), msg(2, dara, true), msg(3, me, true), msg(4, shop, true), msg(5, family, false), msg(6, family, true)]) await handler.run(m);
    expect(brief(got)).toEqual(want);
    expect(handler.filter.incoming ?? false).toBe(!opts.own); // Telegram's library doesn't even hand them over
  }
});

it('catching up: both sides after the last known message; elsewhere only what is unread and incoming', async () => {
  chats = [
    { entity: dara, unread: 0, messages: [msg(10, dara, false), msg(11, dara, false), msg(12, dara, true)] },
    { entity: user(7003, 'New'), unread: 1, messages: [] },
    { entity: user(7004, 'Friend'), unread: 0, messages: [msg(20, dara, true)] },
    { entity: family, unread: 2, messages: [msg(30, family, false)] },
  ];
  chats[1].messages = [msg(15, chats[1].entity, true), msg(16, chats[1].entity, false)];
  const s = await open();
  expect(brief(await s.missed({ groups: false, seen: new Map([['7001', 10]]) }))).toEqual(['7001 in m11 (Dara)', '7001 own m12 (Sreng)', '7003 in m16 (New)']);
  expect(asked).toEqual([{ minId: 10, limit: 100 }, { limit: 1 }]); // the friend's chat is not even read
  asked = [];
  expect(await s.missed({ groups: false, seen: new Map([['7001', 12]]) })).toHaveLength(1); // nothing new with Dara
  expect(asked).toEqual([{ limit: 1 }]);
  // Without `seen` (own replies are off): unread messages only, as before.
  expect(brief(await s.missed({ groups: false, seen: new Map() }))).toEqual(['7003 in m16 (New)']);
});
