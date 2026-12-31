import { z } from 'zod';

/** Messaging channels the Inbox can receive from. */
export const CHANNEL_KINDS = ['webchat', 'telegram_bot', 'messenger', 'instagram', 'whatsapp', 'telegram_user'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export const CHANNEL_LABELS: Record<ChannelKind, string> = {
  webchat: 'Website chat', telegram_bot: 'Telegram bot', messenger: 'Facebook Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp',
  telegram_user: 'Telegram account',
};
/** Channels connected through Meta's official APIs (one webhook design, a 24-hour reply window). */
export const META_KINDS = ['messenger', 'instagram', 'whatsapp'] as const;
export type MetaKind = (typeof META_KINDS)[number];
export const isMetaKind = (k: string): k is MetaKind => (META_KINDS as readonly string[]).includes(k);
/** What the account id is called in Meta's dashboards. */
export const META_ACCOUNT_LABELS: Record<MetaKind, string> = {
  messenger: 'Facebook Page ID', instagram: 'Instagram account ID', whatsapp: 'Phone number ID',
};

/** Meta credentials: a long-lived access token and the app secret (checks that webhooks really come from Meta). */
const metaCredentials = {
  accessToken: z.string().trim().min(20, 'Paste the whole access token').max(1000).regex(/^[A-Za-z0-9_|.-]+$/, 'The access token has unexpected characters — copy it again'),
  appSecret: z.string().trim().regex(/^[0-9a-f]{32}$/i, 'The app secret is 32 letters and digits (App settings → Basic)'),
};
const metaAccountId = z.string().trim().regex(/^\d{5,25}$/, 'Use the number shown in Meta’s dashboard');
/** WhatsApp Business Account ID (lists the approved templates); empty = not set. */
const wabaId = z.string().trim().regex(/^(\d{5,25})?$/, 'Use the WhatsApp Business Account ID (a number)');

const id = z.coerce.number().int().positive();
const text = (max: number) => z.string().trim().max(max);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #4f46e5');
/** A website as browsers name it: https://www.example.com. People paste "www.example.com" or the address of a page, which is just as clear. */
export function toOrigin(site: string): string {
  const s = site.trim();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?(\/.*)?$/i.test(s) ? toOrigin(`https://${s}`) : s.replace(/^(https?:\/\/[^/?#]+)[/?#].*$/i, '$1');
}
const origin = z.string().transform(toOrigin).pipe(z.string().max(200).regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i,
  { error: (i) => `Not a website: ${String(i.input).slice(0, 60)}. Use an address like https://www.example.com` }));

export const webchatConfigSchema = z.object({
  greeting: text(300).default('Hi! How can we help?'),
  color: hexColor.default('#4f46e5'),
  /** Websites allowed to embed the chat. Empty = any website. */
  allowedOrigins: z.array(origin).max(20).default([]),
});

export const channelCreateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('webchat'), name: text(80).min(1, 'Required') }).extend(webchatConfigSchema.shape),
  z.object({
    kind: z.literal('telegram_bot'),
    name: text(80).optional(),
    /** From @BotFather, e.g. 123456789:AA… */
    token: z.string().trim().regex(/^\d{3,15}:[A-Za-z0-9_-]{20,}$/, 'Paste the token @BotFather gave you (it looks like 123456789:AA…)'),
  }),
  z.object({ kind: z.literal('messenger'), name: text(80).optional(), accountId: metaAccountId, ...metaCredentials }),
  z.object({ kind: z.literal('instagram'), name: text(80).optional(), accountId: metaAccountId, ...metaCredentials }),
  z.object({ kind: z.literal('whatsapp'), name: text(80).optional(), accountId: metaAccountId, ...metaCredentials, businessAccountId: wabaId.optional() }),
  z.object({
    kind: z.literal('telegram_user'),
    name: text(80).optional(),
    /** From my.telegram.org → API development tools. */
    apiId: z.coerce.number().int().positive('Use the number shown as App api_id').max(2_147_483_647),
    apiHash: z.string().trim().regex(/^[0-9a-f]{32}$/i, 'The api_hash is 32 letters and digits'),
    phone: z.string().trim().regex(/^\+?[\d\s().-]{7,20}$/, 'Use the full number with the country code, like +855 12 345 678'),
    /** Group chats are only taken in when asked (personal accounts are in many groups). */
    includeGroups: z.boolean().default(false),
    /** Also show what the owner replies in the Telegram app, in the chats the Inbox has. */
    ownReplies: z.boolean().default(false),
    /** Whose account it is: new conversations are assigned to them. */
    ownerId: id.optional(),
  }),
]);

export const channelUpdateSchema = z.object({
  name: text(80).min(1).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  greeting: text(300).optional(),
  color: hexColor.optional(),
  allowedOrigins: z.array(origin).max(20).optional(),
  /** Meta channels: replace the credentials (e.g. after the token expired); both together. */
  accessToken: metaCredentials.accessToken.optional(),
  appSecret: metaCredentials.appSecret.optional(),
  /** Telegram account: take in group chats too, and the owner's replies from the Telegram app; whose account it is. */
  includeGroups: z.boolean().optional(),
  ownReplies: z.boolean().optional(),
  ownerId: id.optional(),
  /** WhatsApp: the business account whose templates can be sent; '' clears it. */
  businessAccountId: wabaId.optional(),
}).refine((v) => (v.accessToken === undefined) === (v.appSecret === undefined), { message: 'Enter the access token and the app secret', path: ['appSecret'] });

/** Signing in a Telegram account: the code Telegram sent, then the 2FA password if asked; or ask for a new code. */
export const telegramLoginSchema = z.union([
  z.object({ code: z.string().trim().regex(/^\d{4,8}$/, 'Enter the code from Telegram (digits only)') }),
  z.object({ password: z.string().min(1, 'Enter the password').max(256) }),
  z.object({ resend: z.literal(true) }),
]);

export const conversationListSchema = z.object({
  /** waiting = open, and the customer's last message has no answer yet (who waits longest first). */
  status: z.enum(['open', 'waiting', 'closed', 'all']).default('open'),
  /** me = assigned to me, unassigned, all = everything I may see. */
  assignee: z.enum(['me', 'unassigned', 'all']).default('all'),
  channelId: id.optional(),
  contactId: id.optional(),
  leadId: id.optional(),
  q: text(200).optional(),
  /** Paging (feed cursor from the previous page's nextCursor) — "Load more". */
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const conversationUpdateSchema = z.object({
  status: z.enum(['open', 'closed']).optional(),
  assigneeId: id.nullable().optional(),
  contactId: id.nullable().optional(),
  leadId: id.nullable().optional(),
  /** false: what the customer wrote needs no answer; true: it does after all. */
  waiting: z.boolean().optional(),
});

export const messageCreateSchema = z.object({ body: text(4000).min(1, 'Write a message') });
/** A comment for colleagues inside a conversation, and who should look at it. */
export const conversationCommentSchema = z.object({
  body: text(4000).min(1, 'Write a comment'),
  notify: z.array(z.number().int().positive()).max(20, 'Pick up to 20 people').default([]),
});
/** A WhatsApp template message: an approved template and the values for its {{1}}, {{2}}… blanks. */
export const templateMessageSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/, 'Pick a template'),
  language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2,4})?$/, 'Pick a template'),
  params: z.array(z.string().trim().min(1, 'Fill in every blank').max(1024)).max(20).default([]),
});
/** Saved replies. Placeholders filled in when inserted: {{first_name}}, {{name}}, {{agent}}. */
export const savedReplySchema = z.object({
  title: text(80).min(1, 'Required'),
  body: text(4000).min(1, 'Required'),
  shared: z.boolean().default(false),
});
// No defaults here: a field left out of an update must stay as it is.
export const savedReplyUpdateSchema = z.object({ title: text(80).min(1).optional(), body: text(4000).min(1).optional(), shared: z.boolean().optional() });

/** Fills a saved reply's placeholders. Unknown placeholders are left as they are. */
export function fillPlaceholders(body: string, v: { name?: string | null; agent?: string | null }): string {
  const name = (v.name ?? '').trim();
  const values: Record<string, string> = { name, first_name: name.split(/\s+/)[0] ?? '', agent: (v.agent ?? '').trim() };
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (k in values ? values[k] : m));
}

/** Text sent with a file (optional). */
export const messageCaptionSchema = z.object({ caption: text(4000) });

/** Website chat widget → API. */
export const webchatMessageSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/).optional(),
  body: text(4000).min(1),
  name: text(100).optional(),
  email: z.email().max(200).optional().or(z.literal('').transform(() => undefined)),
});
