/**
 * The audit log for settings. A setting is read in words before and after a change, and what is different is written
 * down: { _name: 'Proposal', _in: 'Sales pipeline', Probability: ['50 %', '60 %'] }. Names are kept as they were at that
 * moment, so an entry can still be read when the stage, person or role is gone. Never put a key or a password in words.
 */
import { AUTOMATION_ACTIONS, DICTIONARY_LABELS, FIELD_ENTITIES, LOCKABLE_FIELDS, PERMISSION_ACTIONS, PERMISSION_ENTITIES,
  documentSettingsSchema, feedbackSettingsSchema, type SettingType } from '@crm/shared';
import { q, q1, sql, tx, type Db } from '../db/index.ts';
import { audit } from './audit.ts';
import { sha256 } from './auth.ts';
import type { Ctx } from './context.ts';

type Value = string | number | boolean | null | undefined | (string | null | undefined)[];
export type Words = Record<string, Value>;
interface Setting { name: string; inside?: string | null; words: Words }
type Row = Record<string, any>;

const ENTITY: Record<string, string> = { lead: 'Leads', deal: 'Deals', contact: 'Contacts', company: 'Companies', product: 'Products', activity: 'Activities', conversation: 'Inbox' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const CHANNELS: Record<string, string> = { telegram_bot: 'Telegram bot', telegram_user: 'Telegram account', messenger: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', webchat: 'Website chat' };
const ACTIONS: Record<(typeof AUTOMATION_ACTIONS)[number], string> = { create_activity: 'Create an activity', notify: 'Send a notification', add_note: 'Add a note', update_field: 'Update a field',
  assign_owner: 'Assign an owner', move_stage: 'Move to another stage', webhook: 'Call a webhook' };
const IS: Record<string, string> = { eq: 'is', neq: 'is not', gt: 'is more than', lt: 'is less than', empty: 'is empty', not_empty: 'is filled in' };
const percent = (v: unknown) => (v == null ? null : `${v}%`);
const days = (v: unknown) => (v == null ? null : `${v} ${Number(v) === 1 ? 'day' : 'days'}`);
const tidy = (key: string) => key.replace(/^custom\./, '').replace(/Id$|_id$/, '').replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim().toLowerCase().replace(/^./, (c) => c.toUpperCase());

/** How each kind of setting reads. Returns nothing when it isn't there (not yet, or not any more). */
const READ: Record<SettingType, (db: Db, ctx: Ctx, id: number) => Promise<Setting | null | undefined>> = {
  async workspace(db, ctx) {
    const w = (await q1<Row>(sql`SELECT name, base_currency, timezone, settings FROM workspaces WHERE id = ${ctx.workspaceId}`, db))!;
    const s: Row = w.settings, h = s.workingHours as Row | undefined;
    // With the defaults filled in: the first save must not look as if all of them had been chosen.
    const d = documentSettingsSchema.safeParse(s.documents ?? {}).data ?? documentSettingsSchema.parse({}), k = d.khqr, r = d.reminders;
    const f = feedbackSettingsSchema.safeParse(s.feedback ?? {}).data ?? feedbackSettingsSchema.parse({});
    return { name: w.name, words: {
      Name: w.name, 'Base currency': w.base_currency, 'Time zone': w.timezone, Leads: s.useLeads ?? true,
      'Working hours': h && `${(h.days as number[]).map((x) => DAYS[x - 1]).join(', ')} ${h.start}–${h.end}`,
      'Sender name of emails': s.emailSenderName, 'Addresses webhooks may go to': s.webhooks?.allowedHosts,
      Logo: s.logo?.name, 'Company details': d.companyDetails, Footer: d.footer, 'Quote numbers start with': d.quotePrefix, 'Invoice numbers start with': d.invoicePrefix, 'Receipt numbers start with': d.receiptPrefix,
      'Quotes are valid for': days(d.quoteValidDays), 'Invoices are due after': days(d.paymentTermsDays), 'Language of customers': { en: 'English', km: 'Khmer', both: 'English and Khmer' }[d.customerLanguage],
      'Signature to accept a quote': d.requireSignature,
      KHQR: k.enabled, 'KHQR account': k.accountId, 'KHQR name': k.merchantName, 'KHQR city': k.city, 'KHQR account type': k.accountType, 'KHQR merchant ID': k.merchantId, 'KHQR bank': k.acquiringBank, 'KHQR is valid for': days(k.validDays),
      'Payment reminders': r.enabled,
      'Reminder days': r.enabled ? [r.beforeDays && `${days(r.beforeDays)} before`, r.onDue && 'on the due date', ...r.afterDays.map((n) => `${days(n)} after`)].filter((x) => typeof x === 'string') : null,
      'Reminders by Telegram': r.enabled ? r.telegram : null, 'WhatsApp template for reminders': r.whatsapp.channelId ? r.whatsapp.name : null,
      'Ask customers for feedback': f.enabled, 'Ask for feedback after': f.enabled ? days(f.delayDays) : null,
    } };
  },

  async pipeline(db, ctx, id) {
    const p = await q1<Row>(sql`SELECT p.name, p.entity_type, p.is_default, p.allowed_role_ids IS NOT NULL AS limited,
        ARRAY(SELECT name FROM roles WHERE id = ANY(p.allowed_role_ids) ORDER BY id) AS roles, ARRAY(SELECT name FROM stages WHERE pipeline_id = p.id ORDER BY sort, id) AS stages
      FROM pipelines p WHERE p.id = ${id} AND p.workspace_id = ${ctx.workspaceId}`, db);
    return p && { name: p.name, inside: ENTITY[p.entity_type], words: { Name: p.name, Default: p.is_default, 'Who can see it': p.limited ? (p.roles.length ? p.roles : 'only admins') : 'everyone', Stages: p.stages } };
  },

  async stage(db, ctx, id) {
    const s = await q1<Row>(sql`SELECT s.*, p.name AS pipeline FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.id = ${id} AND p.workspace_id = ${ctx.workspaceId}`, db);
    return s && { name: s.name, inside: s.pipeline, words: { Name: s.name, Type: s.kind, Color: s.color, Probability: percent(s.probability), 'Marked as waiting too long after': days(s.rot_days) } };
  },

  async field(db, ctx, id) {
    const f = await q1<Row>(sql`SELECT f.*, ARRAY(SELECT name FROM stages WHERE id = ANY(f.required_stage_ids) ORDER BY pipeline_id, sort) AS stages
      FROM field_definitions f WHERE f.id = ${id} AND f.workspace_id = ${ctx.workspaceId}`, db);
    return f && { name: f.label, inside: ENTITY[f.entity_type], words: { Name: f.label, Type: f.type, Choices: (f.options as { label: string }[]).map((o) => o.label), 'Help text': f.help_text, 'In use': f.is_active,
      Required: f.required === 'from_stage' ? `from ${f.stages.join(', ')}` : f.required } };
  },

  async list_choice(db, ctx, id) {
    const d = await q1<Row>(sql`SELECT kind, label, is_active FROM dictionary_items WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
    return d && { name: d.label, inside: DICTIONARY_LABELS[d.kind as keyof typeof DICTIONARY_LABELS], words: { Name: d.label, 'In use': d.is_active } };
  },

  async product_category(db, ctx, id) {
    const c = await q1<Row>(sql`SELECT name FROM product_categories WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
    return c && { name: c.name, words: { Name: c.name } };
  },

  async user(db, ctx, id) {
    const u = await q1<Row>(sql`SELECT u.name, u.email, r.name AS role, m.status FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
      WHERE m.user_id = ${id} AND m.workspace_id = ${ctx.workspaceId}`, db);
    return u && { name: u.name, words: { Email: u.email, Role: u.role, Status: u.status } };
  },

  async role(db, ctx, id) {
    const r = await q1<Row>(sql`SELECT name, field_rules FROM roles WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
    if (!r) return null;
    const grants = await q<{ entity: string; action: string; scope: string }>(sql`SELECT entity, action, scope FROM role_grants WHERE role_id = ${id} AND scope <> 'none'`, db);
    const words: Words = { Name: r.name };
    for (const e of PERMISSION_ENTITIES) {
      words[ENTITY[e]] = PERMISSION_ACTIONS.flatMap((a) => { const g = grants.find((x) => x.entity === e && x.action === a); return g ? [['create', 'import'].includes(a) ? a : `${a} ${g.scope}`] : []; });
    }
    const labels = await fieldLabels(db, ctx);
    for (const e of FIELD_ENTITIES) for (const [f, rule] of Object.entries((r.field_rules ?? {})[e] ?? {})) words[`${ENTITY[e]}: ${labels(e, f)}`] = rule === 'readonly' ? 'read-only' : String(rule);
    return { name: r.name, words };
  },

  async team(db, ctx, id) {
    const t = await q1<Row>(sql`SELECT t.name, ARRAY(SELECT u.name FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = t.id ORDER BY u.name, u.id) AS members
      FROM teams t WHERE t.id = ${id} AND t.workspace_id = ${ctx.workspaceId}`, db);
    return t && { name: t.name, words: { Name: t.name, Members: t.members } };
  },

  async automation_rule(db, ctx, id) {
    const r = await q1<Row>(sql`SELECT r.*, p.name AS pipeline, s.name AS stage FROM automation_rules r JOIN pipelines p ON p.id = r.pipeline_id LEFT JOIN stages s ON s.id = r.stage_id
      WHERE r.id = ${id} AND r.workspace_id = ${ctx.workspaceId}`, db);
    if (!r) return null;
    const labels = await fieldLabels(db, ctx);
    const field = (f: unknown) => labels(r.entity_type, String(f));
    const one = async (query: ReturnType<typeof sql>) => (await q1<{ name: string }>(query, db))?.name;
    /** Ids in a rule, as names. */
    const value = async (key: string, v: unknown): Promise<string | null> => {
      if (v == null || v === '') return null;
      const n = Number(v), k = key.replace(/([A-Z])/g, '_$1').toLowerCase();
      if (['user_id', 'owner_id', 'assign_to'].includes(k)) return v === 'owner' ? 'the owner' : (await one(sql`SELECT u.name FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.id = ${n} AND m.workspace_id = ${ctx.workspaceId}`)) ?? 'someone who left';
      if (k === 'team_id') return (await one(sql`SELECT name FROM teams WHERE id = ${n} AND workspace_id = ${ctx.workspaceId}`)) ?? 'a deleted team';
      if (k === 'stage_id') return (await one(sql`SELECT s.name FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.id = ${n} AND p.workspace_id = ${ctx.workspaceId}`)) ?? 'a deleted stage';
      if (k === 'source_id' || k === 'deal_type_id') return (await one(sql`SELECT label AS name FROM dictionary_items WHERE id = ${n} AND workspace_id = ${ctx.workspaceId}`)) ?? 'a deleted choice';
      if (k === 'company_id') return (await one(sql`SELECT name FROM companies WHERE id = ${n} AND workspace_id = ${ctx.workspaceId}`)) ?? 'a deleted company';
      if (k === 'url') { // the address can be a key in itself: enough to see where it goes and that it changed
        try { return `${new URL(String(v)).host}/… (${sha256(String(v)).slice(0, 6)})`; } catch { return 'an address'; }
      }
      if (k.startsWith('custom.')) {
        const f = await q1<{ options: { id: string; label: string }[] }>(sql`SELECT options FROM field_definitions WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${r.entity_type as string} AND key = ${key.slice(7)}`, db);
        return [v].flat().map((x) => f?.options?.find((o) => o.id === x)?.label ?? String(x)).join(', ');
      }
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    };
    const c = r.config as Row, thing = r.entity_type as string;
    const when = r.trigger === 'created' ? `a ${thing} is created` : r.trigger === 'stage_entered' ? `a ${thing} enters ${r.stage ?? 'a deleted stage'}` : `${field(r.trigger_field)} of a ${thing} changes${r.stage ? ` in ${r.stage}` : ''}`;
    const does = ACTIONS[r.action as keyof typeof ACTIONS] ?? r.action, m = r.delay_minutes as number;
    const conditions = await Promise.all((r.conditions as { field: string; op: string; value?: unknown }[]).map(async (x) =>
      [field(x.field), IS[x.op] ?? x.op, ...(x.op.endsWith('empty') ? [] : [await value(x.field, x.value) ?? 'empty'])].join(' ')));
    const words: Words = { When: when, Waits: m === 0 ? 'not at all' : `${m % 1440 === 0 ? days(m / 1440) : m % 60 === 0 ? `${m / 60} h` : `${m} min`}${r.business_hours ? ' (working hours)' : ''}`, 'Only if': conditions, Does: does };
    for (const [key, v] of Object.entries(c)) words[key === 'value' ? 'New value' : key === 'url' ? 'Address' : key === 'assignTo' ? 'For' : key === 'dueInDays' ? 'Due after' : tidy(key)] = key === 'field' ? field(v) : key === 'value' ? await value(String(c.field ?? ''), v) : key === 'dueInDays' ? days(v) : await value(key, v);
    words['Switched on'] = r.is_enabled;
    return { name: `When ${when}: ${does.toLowerCase()}`, inside: r.pipeline, words };
  },

  async exchange_rate(db, ctx, id) {
    const r = await q1<Row>(sql`SELECT currency, rate_to_base::text AS rate, valid_from::text AS day FROM exchange_rates WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
    return r && { name: r.currency, words: { [`1 ${r.currency} in ${ctx.baseCurrency}`]: r.rate.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), From: r.day } };
  },

  /** All targets of a month; its id is the month as a number: 202612. */
  async sales_target(db, ctx, id) {
    const month = `${Math.floor(id / 100)}-${String(id % 100).padStart(2, '0')}`;
    const rows = await q<Row>(sql`SELECT u.name, t.amount::text AS amount FROM sales_targets t LEFT JOIN users u ON u.id = t.user_id
      WHERE t.workspace_id = ${ctx.workspaceId} AND t.month = ${`${month}-01`}::date ORDER BY t.user_id NULLS FIRST`, db);
    return { name: month, words: Object.fromEntries(rows.map((t) => [t.name ?? 'Whole team', `${t.amount} ${ctx.baseCurrency}`])) };
  },

  async booking_page(db, ctx, id) {
    const p = await q1<Row>(sql`SELECT b.*, ARRAY(SELECT name FROM users WHERE id = ANY(CASE WHEN cardinality(b.team_ids) > 0 THEN b.team_ids ELSE ARRAY[b.host_id] END) ORDER BY name) AS people
      FROM booking_pages b WHERE b.id = ${id} AND b.workspace_id = ${ctx.workspaceId}`, db);
    return p && { name: p.title, words: { Title: p.title, Link: `/book/${p.slug}`, Description: p.description, With: p.people, Length: `${p.duration_minutes} min`, Days: (p.days as number[]).map((x) => DAYS[x - 1]),
      Hours: `${p.start_time}–${p.end_time}`, 'Booked at least': `${p.min_notice_hours} h ahead`, 'Booked at most': `${days(p.days_ahead)} ahead`, 'Video call': p.video, Place: p.location,
      'WhatsApp confirmation': p.whatsapp?.name, 'WhatsApp when canceled': p.whatsapp_cancel?.name, 'Switched on': p.active } };
  },

  async channel(db, ctx, id) {
    const c = await q1<Row>(sql`SELECT ch.kind, ch.name, ch.status, ch.config, (SELECT u.name FROM users u WHERE u.id::text = ch.config->>'ownerId') AS owner
      FROM channels ch WHERE ch.id = ${id} AND ch.workspace_id = ${ctx.workspaceId}`, db);
    if (!c) return null;
    const own = c.kind === 'telegram_user', web = c.kind === 'webchat', g = c.config as Row;
    return { name: c.name, inside: CHANNELS[c.kind] ?? c.kind, words: { Name: c.name, Status: c.status, 'Belongs to': own ? c.owner : null, 'Group chats': own ? !!g.includeGroups : null, 'Replies written in Telegram': own ? !!g.ownRepliesFrom : null,
      'Business account': g.businessAccountId, Greeting: web ? g.greeting : null, Color: web ? g.color : null, Websites: web ? g.allowedOrigins : null } };
  },

  /** Only those of the whole team: a personal one is nobody else's business. */
  async saved_reply(db, ctx, id) {
    const r = await q1<Row>(sql`SELECT title, body FROM saved_replies WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} AND shared`, db);
    return r && { name: r.title, words: { Title: r.title, Text: r.body } };
  },
};

/** The label of a field: "amount", "ownerId", "owner_id" or "custom.<key>". */
async function fieldLabels(db: Db, ctx: Ctx) {
  const own = await q<{ entity_type: string; key: string; label: string }>(sql`SELECT entity_type, key, label FROM field_definitions WHERE workspace_id = ${ctx.workspaceId}`, db);
  return (entity: string, key: string) => (key.startsWith('custom.') ? own.find((f) => f.entity_type === entity && f.key === key.slice(7))?.label ?? key.slice(7)
    : LOCKABLE_FIELDS[entity as 'deal']?.find((f) => f.key === key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()))?.label ?? tidy(key));
}

const text = (v: Value): string | null => {
  const s = Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : v == null ? '' : String(v);
  return s === '' ? null : s.length > 500 ? `${s.slice(0, 499)}…` : s;
};

/** Compares two readings and writes what is different. Nothing different: nothing is written. */
async function writeDown(db: Db, ctx: Ctx, type: SettingType, id: number, before: Setting | null | undefined, after: Setting | null | undefined, extra: Words) {
  const now = after ?? before;
  if (!now) return;
  const changes: Record<string, [string | null, string | null]> = {};
  for (const k of new Set([...Object.keys(before?.words ?? {}), ...Object.keys(after?.words ?? {})])) {
    const a = text(before?.words[k]), b = text(after?.words[k]);
    if (a !== b && !(k === 'Name' && (!before || !after))) changes[k] = [a, b]; // the name of what comes or goes is said anyway
  }
  for (const [k, v] of Object.entries(extra)) if (text(v)) changes[k] = [null, text(v)];
  if (before && after && !Object.keys(changes).length) return;
  const order = Object.keys(changes); // the database sorts keys its own way
  await audit(db, ctx, type, id, !before ? 'created' : after ? 'updated' : 'deleted', { _name: now.name, ...(now.inside && { _in: now.inside }), ...(order.length > 1 && { _order: order }), ...changes });
}

/**
 * Makes a change to a setting and records it, both or neither. `id` is the setting's, or how to get it from the result
 * when it is new. `say` takes what the reading can't tell ("3 records moved to": "Proposal").
 */
export async function recorded<T>(ctx: Ctx, type: SettingType, id: number | ((made: T) => number), change: (db: Db, say: Words) => Promise<T>): Promise<T> {
  return tx(async (db) => {
    const before = typeof id === 'number' ? await READ[type](db, ctx, id) : null;
    const extra: Words = {};
    const result = await change(db, extra);
    const key = typeof id === 'number' ? id : id(result);
    await writeDown(db, ctx, type, key, before, await READ[type](db, ctx, key), extra);
    return result;
  });
}

/** Something a person did with their own account (password, email, two-step sign-in), in every workspace they work in, or in one. */
export async function auditAccount(db: Db, userId: number, action: string, changes: Record<string, unknown> = {}, workspaceId?: number) {
  await q(sql`INSERT INTO audit_events (workspace_id, entity_type, entity_id, action, changes, actor_type, actor_id)
    SELECT workspace_id, 'user', user_id, ${action}, ${JSON.stringify(changes)}::jsonb, 'user', user_id FROM memberships WHERE user_id = ${userId} AND status = 'active' ${workspaceId ? sql`AND workspace_id = ${workspaceId}` : sql``}`, db);
}
