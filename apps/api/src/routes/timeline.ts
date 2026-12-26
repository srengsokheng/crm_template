import type { FastifyInstance } from 'fastify';
import type { RecordType } from '@crm/shared';
import { pool, q, raw, sql, type Fragment } from '../db/index.ts';
import { callMinutes } from '../calls/calls.ts';
import type { Ctx } from '../lib/context.ts';
import { badRequest } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { conversationScopeWhere, pipelineAllowed, scopeWhere } from '../lib/permissions.ts';
import { camelAll } from '../lib/records.ts';
import { notifiedNames } from './chatComments.ts';
import { activitySelect, activityViewWhere, loadRecordForView, redactEvents, TABLE } from './activities.ts';

type Row = Record<string, unknown> & { id: number; feed_us: number };
/** What the history is made of. The number orders entries of the same instant and is part of the paging cursor. */
const SOURCES = { note: 1, activity: 2, event: 3, chat: 4, call: 5, comment: 6 } as const;
type Source = keyof typeof SOURCES;
/** The filters above the history, and the sources each one shows. */
const FILTERS: Record<string, readonly Source[]> = {
  all: ['note', 'activity', 'event', 'chat', 'call', 'comment'], chat: ['chat', 'comment'], note: ['note', 'comment'], activity: ['activity', 'call'], event: ['event'],
};

/** All that people who may not open a related deal or lead learn about it (without any detail). */
const NEUTRAL = ['created', 'won', 'lost', 'converted', 'disqualified'];
/** What happened on a related deal or lead that tells the customer's story; the rest stays on that record's own page. */
const RELATED = [...NEUTRAL, 'stage_changed', 'reopened', 'owner_changed',
  'quote_sent', 'quote_emailed', 'quote_viewed', 'quote_accepted', 'quote_declined',
  'invoice_sent', 'invoice_emailed', 'invoice_viewed', 'invoice_paid', 'invoice_void', 'invoice_payment', 'invoice_payment_removed', 'receipt_emailed',
  'invoice_recurring', 'invoice_reminder', 'feedback_requested', 'feedback_received', 'feedback_changed'];

/** SQL: the reader's time zone (their own, else the workspace's), which decides where a day of chat starts and ends. */
export const readerTimeZone = (ctx: Ctx) => sql`(SELECT coalesce((SELECT timezone FROM users WHERE id = ${ctx.userId}), timezone) FROM workspaces WHERE id = ${ctx.workspaceId})`;

type Related = { type: string; id: number; open: boolean };
/**
 * The record and the deals/leads whose history also shows on it (customer 360°). What was written on one (notes,
 * activities, the details of its changes) is only for people who may open it (`open`); the others see a neutral line
 * that it was created, won or lost. Deals and leads in blocked pipelines, and deleted ones, don't show at all.
 */
async function relatedRecords(ctx: Ctx, type: RecordType, id: number): Promise<Related[]> {
  const related: Related[] = [{ type, id, open: true }];
  const add = async (relType: 'deal' | 'lead', where: Fragment) => {
    const rows = await q<{ id: number; open: boolean }>(sql`SELECT r.id, coalesce(${scopeWhere(ctx, relType, 'view', 'r')}, false) AS open FROM ${raw(TABLE[relType])} r
      WHERE r.workspace_id = ${ctx.workspaceId} AND r.deleted_at IS NULL AND ${pipelineAllowed(ctx, 'r')} AND ${where}`);
    for (const r of rows) related.push({ type: relType, id: r.id, open: r.open });
  };
  if (type === 'contact') {
    await add('deal', sql`r.id IN (SELECT deal_id FROM deal_contacts WHERE contact_id = ${id})`);
    await add('lead', sql`r.converted_contact_id = ${id}`);
  } else if (type === 'company') {
    await add('deal', sql`r.company_id = ${id}`);
    await add('lead', sql`r.converted_company_id = ${id}`);
  } else if (type === 'deal') {
    await add('lead', sql`r.id = (SELECT lead_id FROM deals WHERE id = ${id})`);
  }
  return related;
}

/**
 * The customer's Inbox conversations the reader may open: a contact's own and those of the leads they came from (unless
 * linked to someone else since), a lead's own, and for a company those of its people. A deal shows none: the same
 * person may write about several deals.
 */
async function customerConversations(ctx: Ctx, type: RecordType, id: number, related: Related[]): Promise<number[]> {
  if (type === 'deal') return [];
  const leads = related.filter((r) => r.type === 'lead' && r.open).map((r) => r.id);
  const linked = type === 'lead' ? sql`cv.lead_id = ${id}` : sql`(cv.contact_id IS NULL AND cv.lead_id = ANY(${leads}) OR ${type === 'contact' ? sql`cv.contact_id = ${id}`
    : sql`cv.contact_id IN (SELECT c.id FROM contact_companies cc JOIN contacts c ON c.id = cc.contact_id
        WHERE cc.company_id = ${id} AND c.deleted_at IS NULL AND ${scopeWhere(ctx, 'contact', 'view', 'c')})`})`;
  const rows = await q<{ id: number }>(sql`SELECT cv.id FROM conversations cv WHERE cv.workspace_id = ${ctx.workspaceId} AND ${linked} AND ${conversationScopeWhere(ctx, 'view', 'cv')}`);
  return rows.map((r) => r.id);
}

export async function timelineRoutes(app: FastifyInstance) {
  /**
   * The record's history, newest first, paged with "Load more": notes, finished activities, changes, Inbox chats (one
   * entry per conversation and day), the team's comments in them and video calls, merged into one stream. Query: kind=all|chat|note|activity|event,
   * limit (default 30, max 100), before (cursor from nextCursor). The cursor is (microseconds, source, id) so the
   * sources interleave exactly; a chat day's id is its conversation. "upcoming" (open activities) comes with the first
   * page only. The messages of a chat day: GET /inbox/conversations/:id/messages?day=.
   */
  app.get<{ Params: { type: string; id: string }; Querystring: { kind?: string; limit?: string; before?: string } }>('/timeline/:type/:id', async (req) => {
    const ctx = ctxOf(req);
    const show = FILTERS[Object.hasOwn(FILTERS, String(req.query.kind)) ? String(req.query.kind) : 'all'];
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    let cursor: { us: number; src: number; id: number } | null = null;
    if (req.query.before) {
      const m = /^(-?\d{1,17})\|([1-6])\|(\d{1,15})$/.exec(Buffer.from(String(req.query.before), 'base64url').toString('utf8'));
      if (!m) throw badRequest('Invalid cursor');
      cursor = { us: Number(m[1]), src: Number(m[2]), id: Number(m[3]) };
    }
    const type = req.params.type as RecordType;
    if (!Object.hasOwn(TABLE, type)) throw badRequest('Unknown record type');
    const id = Number(req.params.id);
    await loadRecordForView(pool, ctx, type, id);
    const related = await relatedRecords(ctx, type, id);
    const chats = await customerConversations(ctx, type, id, related);
    const matchAny = (records: Related[]) => (alias: string) => sql`(${raw(alias)}.entity_type, ${raw(alias)}.entity_id)
      IN (SELECT * FROM unnest(${records.map((r) => r.type)}::text[], ${records.map((r) => r.id)}::bigint[]))`;
    const relMatch = matchAny(related), openMatch = matchAny(related.filter((r) => r.open));
    const closed = new Set(related.filter((r) => !r.open).map((r) => `${r.type}:${r.id}`));

    // One query per source: rows after the cursor, newest first, limit + 1 each; merged below.
    const us = (expr: string) => raw(`(extract(epoch from ${expr}) * 1000000)::bigint`);
    const after = (expr: Fragment | ReturnType<typeof raw>, src: Source, idCol: string) => cursor
      ? sql`AND (${expr}, ${SOURCES[src]}::int, ${raw(idCol)}) < (${cursor.us}::bigint, ${cursor.src}::int, ${cursor.id}::bigint)` : sql``;
    const queries: Record<Source, () => Promise<Record<string, unknown>[]>> = {
      note: () => q(sql`SELECT n.id, ${us('n.created_at')} AS feed_us, n.entity_type, n.entity_id, n.body, n.is_pinned, n.author_type, n.author_id, n.created_at, n.updated_at, u.name AS author_name,
          CASE n.entity_type WHEN 'deal' THEN (SELECT title FROM deals WHERE id = n.entity_id) WHEN 'lead' THEN (SELECT title FROM leads WHERE id = n.entity_id) END AS entity_title
        FROM notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.workspace_id = ${ctx.workspaceId} AND ${openMatch('n')} AND n.deleted_at IS NULL ${after(us('n.created_at'), 'note', 'n.id')}
        ORDER BY n.created_at DESC, n.id DESC LIMIT ${limit + 1}`),
      activity: () => q(sql`SELECT ${activitySelect(ctx, true)}, cu.name AS completed_by_name, ${us('coalesce(a.completed_at, a.updated_at)')} AS feed_us
        FROM activities a LEFT JOIN users u ON u.id = a.assignee_id LEFT JOIN users cu ON cu.id = a.completed_by
        WHERE a.workspace_id = ${ctx.workspaceId} AND a.deleted_at IS NULL AND a.status <> 'open' AND EXISTS (SELECT 1 FROM activity_links al WHERE al.activity_id = a.id
          -- On a record they may not open: only what they may see among the activities anyway (their own, their team's).
          AND (${openMatch('al')} OR ${relMatch('al')} AND ${activityViewWhere(ctx, 'a')}))
          ${after(us('coalesce(a.completed_at, a.updated_at)'), 'activity', 'a.id')}
        ORDER BY coalesce(a.completed_at, a.updated_at) DESC, a.id DESC LIMIT ${limit + 1}`),
      event: () => q(sql`SELECT e.id, ${us('e.created_at')} AS feed_us, e.entity_type, e.entity_id, e.action, e.changes, e.actor_type, e.actor_id, e.created_at, u.name AS actor_name, ch.kind AS channel_kind,
          -- Events from related records name that record, but only when the user may see it.
          CASE WHEN rd.id IS NOT NULL AND ${scopeWhere(ctx, 'deal', 'view', 'rd')} THEN rd.title
               WHEN rl.id IS NOT NULL AND ${scopeWhere(ctx, 'lead', 'view', 'rl')} THEN rl.title ELSE cv.title END AS entity_title
        FROM audit_events e LEFT JOIN users u ON u.id = e.actor_id
          LEFT JOIN deals rd ON e.entity_type = 'deal' AND rd.id = e.entity_id AND rd.workspace_id = e.workspace_id
          LEFT JOIN leads rl ON e.entity_type = 'lead' AND rl.id = e.entity_id AND rl.workspace_id = e.workspace_id
          LEFT JOIN conversations cv ON e.entity_type = 'conversation' AND cv.id = e.entity_id AND cv.workspace_id = e.workspace_id LEFT JOIN channels ch ON ch.id = cv.channel_id
        -- The records first, as one list: an index finds their events among all of the workspace's.
        WHERE e.workspace_id = ${ctx.workspaceId} AND ${matchAny([...related, ...chats.map((c) => ({ type: 'conversation', id: c, open: true }))])('e')} AND (
            e.entity_type = ${type} AND e.entity_id = ${id} AND e.action NOT LIKE 'activity\\_%'
            OR ${openMatch('e')} AND (e.action = ANY(${RELATED}) OR e.action = 'updated' AND e.changes ? 'owner_id')
            OR e.action = ANY(${NEUTRAL}) OR e.entity_type = 'conversation')
          ${after(us('e.created_at'), 'event', 'e.id')}
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${limit + 1}`),
      // By when messages were sent; the last one is the last in the conversation's own order (see migration 0046).
      chat: async () => !chats.length ? [] : q(sql`SELECT d.*, cv.title, cv.kind AS conversation_kind, ch.kind AS channel_kind, ch.name AS channel_name,
          m.direction AS last_direction, m.body AS last_body, m.sender_name AS last_sender_name,
          coalesce((SELECT json_agg(u.name ORDER BY u.name) FROM users u WHERE u.id = ANY(d.author_ids)), '[]') AS author_names
        FROM (SELECT m.conversation_id AS id, (m.sent_at AT TIME ZONE ${readerTimeZone(ctx)})::date::text AS day, ${us('max(m.sent_at)')} AS feed_us, max(m.sent_at) AS last_at,
            count(*)::int AS messages, (count(*) FILTER (WHERE m.direction = 'in'))::int AS received, (array_agg(m.id ORDER BY m.position DESC, m.id DESC))[1] AS last_id,
            array_agg(DISTINCT m.author_id) FILTER (WHERE m.direction = 'out' AND m.author_id IS NOT NULL) AS author_ids,
            coalesce(bool_or(m.outside AND m.author_id IS NULL), false) AS outside
          FROM messages m WHERE m.workspace_id = ${ctx.workspaceId} AND m.conversation_id = ANY(${chats}) GROUP BY 1, 2) d
          JOIN messages m ON m.id = d.last_id JOIN conversations cv ON cv.id = d.id JOIN channels ch ON ch.id = cv.channel_id
        WHERE TRUE ${after(sql`d.feed_us`, 'chat', 'd.id')} ORDER BY d.feed_us DESC, d.id DESC LIMIT ${limit + 1}`),
      // A call for a planned meeting shows as that finished meeting (with its length and who took part) instead.
      call: async () => !chats.length ? [] : q(sql`SELECT c.id, ${us('c.started_at')} AS feed_us, c.title, c.conversation_id, c.started_at, c.ended_at, u.name AS created_by_name, ch.kind AS channel_kind,
          coalesce((SELECT json_agg(DISTINCT p.name) FROM call_peers p WHERE p.call_id = c.id), '[]') AS people
        FROM calls c JOIN conversations cv ON cv.id = c.conversation_id JOIN channels ch ON ch.id = cv.channel_id LEFT JOIN users u ON u.id = c.created_by
        WHERE c.workspace_id = ${ctx.workspaceId} AND c.conversation_id = ANY(${chats}) AND c.activity_id IS NULL AND c.status = 'ended' AND c.started_at IS NOT NULL
          ${after(us('c.started_at'), 'call', 'c.id')}
        ORDER BY c.started_at DESC, c.id DESC LIMIT ${limit + 1}`),
      // What colleagues wrote to each other inside those chats.
      comment: async () => !chats.length ? [] : q(sql`SELECT cc.id, ${us('cc.created_at')} AS feed_us, cc.conversation_id, cc.body, cc.created_at, u.name AS author_name, ${notifiedNames}, cv.title, ch.kind AS channel_kind
        FROM conversation_comments cc JOIN conversations cv ON cv.id = cc.conversation_id JOIN channels ch ON ch.id = cv.channel_id LEFT JOIN users u ON u.id = cc.author_id
        WHERE cc.workspace_id = ${ctx.workspaceId} AND cc.conversation_id = ANY(${chats}) AND cc.deleted_at IS NULL ${after(us('cc.created_at'), 'comment', 'cc.id')}
        ORDER BY cc.created_at DESC, cc.id DESC LIMIT ${limit + 1}`),
    };
    const [upcoming, ...found] = await Promise.all([
      cursor ? [] : q(sql`SELECT ${activitySelect(ctx, true)} FROM activities a LEFT JOIN users u ON u.id = a.assignee_id
        WHERE a.workspace_id = ${ctx.workspaceId} AND a.deleted_at IS NULL AND a.status = 'open' AND EXISTS (SELECT 1 FROM activity_links al WHERE al.activity_id = a.id AND al.entity_type = ${type} AND al.entity_id = ${id})
        ORDER BY a.due_at NULLS LAST, a.id LIMIT 100`),
      ...show.map(async (t) => (await queries[t]() as Row[]).map((r) => ({ t, r }))),
    ]);
    const merged = found.flat().sort((a, b) => Number(b.r.feed_us) - Number(a.r.feed_us) || SOURCES[b.t] - SOURCES[a.t] || b.r.id - a.r.id);
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor = merged.length > limit && last ? Buffer.from(`${last.r.feed_us}|${SOURCES[last.t]}|${last.r.id}`).toString('base64url') : null;
    const items = page.flatMap(({ t, r }): { type: Source; at: unknown; data: Record<string, unknown> }[] => {
      const { feed_us: _f, author_ids: _a, last_id: _l, ...rest } = r; void _f; void _a; void _l;
      const data = camelAll([rest])[0] as Record<string, unknown>;
      if (t === 'event') {
        if (closed.has(`${data.entityType}:${data.entityId}`)) data.changes = {}; // no title, amount, stage or reason
        const shown = redactEvents(ctx, [data]); // may hide a change the role can't see (field permissions)
        return shown.length ? [{ type: t, at: data.createdAt, data: shown[0] }] : [];
      }
      if (t === 'chat') return [{ type: t, at: data.lastAt, data: { ...data, conversationId: data.id, lastBody: [...String(data.lastBody)].slice(0, 300).join('') } }];
      if (t === 'call') return [{ type: t, at: data.startedAt, data: { ...data, minutes: callMinutes(r as unknown as Parameters<typeof callMinutes>[0]) } }];
      return [{ type: t, at: t === 'note' || t === 'comment' ? data.createdAt : data.completedAt ?? data.updatedAt, data }];
    });
    return { ...(cursor ? {} : { upcoming: camelAll(upcoming as Record<string, unknown>[]) }), items, nextCursor };
  });
}
