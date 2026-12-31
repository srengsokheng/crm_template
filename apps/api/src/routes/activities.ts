import type { FastifyInstance } from 'fastify';
import { activityCreateSchema, activityUpdateSchema, listQuerySchema, noteCreateSchema, noteUpdateSchema, type RecordType } from '@crm/shared';
import { and, join, pool, q, q1, raw, sql, tx, type Db, type Fragment } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { cancelBooking, changeBooking, changeByEdit, liveBooking } from '../lib/bookings.ts';
import type { Ctx } from '../lib/context.ts';
import { badRequest, forbidden, notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { exportCsv } from '../lib/exportList.ts';
import { feedCursorColumn, feedQuery, feedResult, feedWhere, likeTerm, qs, runList, type ListSpec } from '../lib/list.ts';
import { assertOnRecord, pipelineAllowed, requireAny, scopeOf, scopeWhere } from '../lib/permissions.ts';
import { recordFilters } from '../lib/recordFilters.ts';
import { assertMembers, camel, camelAll } from '../lib/records.ts';
import { withNames } from '../lib/changeNames.ts';
import { redactChanges } from '../lib/fieldAccess.ts';
import { parse } from '../lib/validate.ts';
import { readersDay } from '../lib/day.ts';

type IdParams = { Params: { id: string } };
export const TABLE: Record<RecordType, string> = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies' };

/** Load a linked record and check the caller may view it. */
export async function loadRecordForView(db: Db, ctx: Ctx, type: RecordType, id: number) {
  const row = await q1<{ id: number; owner_id: number; visibility: string }>(
    sql`SELECT id, owner_id, visibility${type === 'deal' || type === 'lead' ? sql`, pipeline_id` : sql``} FROM ${raw(TABLE[type])}
      WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`, db);
  if (!row) throw notFound(type[0].toUpperCase() + type.slice(1));
  assertOnRecord(ctx, type, 'view', row);
  return row;
}

/** SQL: whether an activity's link may name the record (alias): always outside blocked pipelines, or only if the user may open it. */
const linkNamed = (ctx: Ctx, type: RecordType, alias: string, onlyIfVisible: boolean) => onlyIfVisible ? scopeWhere(ctx, type, 'view', alias)
  : type === 'deal' || type === 'lead' ? pipelineAllowed(ctx, alias) : sql`TRUE`;

/**
 * Activity columns plus its links; titles of deals/leads in pipelines the user can't access are hidden. A record's
 * history also shows activities the reader has no part in, so there (`namesOnlyIfVisible`) a link names only a record
 * the reader may open.
 */
export const activitySelect = (ctx: Ctx, namesOnlyIfVisible = false) => sql`a.id, a.kind, a.subject, a.description, a.due_at, a.duration_minutes, a.priority, a.assignee_id, a.status,
  a.completed_at, a.reminder_at, a.direction, a.outcome, a.location, a.created_by, a.created_at, a.updated_at, u.name AS assignee_name,
  (SELECT json_build_object('name', b.name) FROM bookings b WHERE b.activity_id = a.id AND b.status = 'booked' AND b.ends_at > now() LIMIT 1) AS booking,
  coalesce((SELECT json_agg(json_build_object('entityType', al.entity_type, 'entityId', al.entity_id,
    'title', CASE al.entity_type
      WHEN 'deal' THEN (SELECT CASE WHEN ${linkNamed(ctx, 'deal', 'r', namesOnlyIfVisible)} THEN r.title ELSE 'Restricted deal' END FROM deals r WHERE r.id = al.entity_id)
      WHEN 'lead' THEN (SELECT CASE WHEN ${linkNamed(ctx, 'lead', 'r', namesOnlyIfVisible)} THEN r.title ELSE 'Restricted lead' END FROM leads r WHERE r.id = al.entity_id)
      WHEN 'company' THEN (SELECT CASE WHEN ${linkNamed(ctx, 'company', 'r', namesOnlyIfVisible)} THEN r.name ELSE 'Restricted company' END FROM companies r WHERE r.id = al.entity_id)
      ELSE (SELECT CASE WHEN ${linkNamed(ctx, 'contact', 'r', namesOnlyIfVisible)} THEN trim(coalesce(r.first_name,'') || ' ' || coalesce(r.last_name,''))
        ELSE 'Restricted contact' END FROM contacts r WHERE r.id = al.entity_id) END))
    FROM activity_links al WHERE al.activity_id = a.id), '[]') AS links`;

export async function createActivity(db: Db, ctx: Ctx, body: ReturnType<typeof activityCreateSchema.parse>, actorType: 'user' | 'automation' = 'user') {
  for (const l of body.links ?? []) await loadRecordForView(db, ctx, l.entityType, l.entityId);
  await assertMembers(ctx, [body.assigneeId], db);
  const due = body.dueAt ? new Date(body.dueAt) : null;
  const reminder = due && body.reminderMinutesBefore != null ? new Date(due.getTime() - body.reminderMinutesBefore * 60_000) : null;
  const done = body.status === 'done';
  const a = await q1<{ id: number }>(sql`INSERT INTO activities (workspace_id, kind, subject, description, due_at, duration_minutes, priority, assignee_id,
      status, completed_at, completed_by, reminder_at, direction, outcome, location, created_by)
    VALUES (${ctx.workspaceId}, ${body.kind}, ${body.subject}, ${body.description ?? null}, ${due}, ${body.durationMinutes ?? null},
      ${body.priority ?? 'normal'}, ${body.assigneeId ?? ctx.userId}, ${done ? 'done' : 'open'}, ${done ? new Date() : null}, ${done ? ctx.userId : null},
      ${reminder}, ${body.direction ?? null}, ${body.outcome ?? null}, ${body.location ?? null}, ${actorType === 'user' ? ctx.userId : null})
    RETURNING id`, db);
  for (const l of body.links ?? []) {
    await q(sql`INSERT INTO activity_links (activity_id, entity_type, entity_id) VALUES (${a!.id}, ${l.entityType}, ${l.entityId}) ON CONFLICT DO NOTHING`, db);
  }
  const assignee = body.assigneeId ?? ctx.userId;
  if (assignee !== ctx.userId || actorType === 'automation') {
    await q(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, entity_id)
      VALUES (${ctx.workspaceId}, ${assignee}, 'activity_assigned', ${'New ' + body.kind + ' assigned to you'}, ${body.subject}, 'activity', ${a!.id})`, db);
  }
  return a!.id;
}

export async function getActivity(db: Db, ctx: Ctx, id: number) {
  const row = await q1(sql`SELECT ${activitySelect(ctx)} FROM activities a LEFT JOIN users u ON u.id = a.assignee_id
    WHERE a.id = ${id} AND a.workspace_id = ${ctx.workspaceId} AND a.deleted_at IS NULL`, db);
  if (!row) throw notFound('Activity');
  return camel(row);
}

export function canTouchActivity(ctx: Ctx, action: 'view' | 'edit' | 'delete', row: { assignee_id: number | null; created_by: number | null }) {
  if (ctx.isAdmin) return true;
  const s = scopeOf(ctx, 'activity', action);
  const people = [row.assignee_id, row.created_by].filter((x): x is number => x !== null);
  if (s === 'all') return true;
  if (s === 'team') return people.some((p) => ctx.teamUserIds.includes(p));
  if (s === 'own') return people.includes(ctx.userId);
  return false;
}

/** The same rule for viewing, as SQL over activities (alias). */
export function activityViewWhere(ctx: Ctx, alias: string) {
  const s = scopeOf(ctx, 'activity', 'view');
  if (s === 'all') return sql`TRUE`;
  if (s === 'none') return sql`FALSE`;
  const people = s === 'team' ? ctx.teamUserIds : [ctx.userId];
  return sql`(${raw(`${alias}.assignee_id`)} = ANY(${people}) OR ${raw(`${alias}.created_by`)} = ANY(${people}))`;
}

/** Hidden custom field values never appear in history; an update that only touched hidden fields is left out. */
export function redactEvents<T extends Record<string, unknown>>(ctx: Ctx, events: T[]): T[] {
  return events.flatMap((e) => {
    let before = e.changes;
    // Webhook addresses can work like a key. Entries from before keep them in full: only say where it went.
    if (e.action === 'webhook_sent' && (before as { url?: string })?.url) {
      const { url, ...rest } = before as { url: string };
      before = { ...rest, host: URL.canParse(url) ? new URL(url).host : '' };
    }
    const changes = redactChanges(ctx, String(e.entityType), before);
    if (changes !== before && e.action === 'updated' && changes && !Object.keys(changes as object).length) return [];
    return [{ ...e, changes }];
  });
}

/** Most activities and most deals one calendar range returns (the totals tell the page when there are more). */
export const CALENDAR_CAP = 500;

const inWords = (t: string) => sql`(a.subject ILIKE ${likeTerm(t)} OR a.description ILIKE ${likeTerm(t)})`;
/** Whose activities and which ones, whatever the tab: the list and the numbers on its tabs go by the same. */
async function narrowed(ctx: Ctx, query: Record<string, unknown>): Promise<(Fragment | null)[]> {
  const assignee = query.assigneeId === 'me' || query.assigneeId === undefined ? ctx.userId : qs.id(query.assigneeId);
  return [
    sql`a.workspace_id = ${ctx.workspaceId}`, sql`a.deleted_at IS NULL`, scopeWhere(ctx, 'activity', 'view', 'a', 'assignee_id'),
    query.assigneeId === 'all' ? null : assignee ? sql`a.assignee_id = ${assignee}` : null,
    qs.str(query.kind) ? sql`a.kind = ${qs.str(query.kind)}` : null,
    await recordFilters(ctx, 'activity', 'a', qs.str(query.filter)),
  ];
}

export async function activityRoutes(app: FastifyInstance) {
  // ─────────────── Activities ───────────────
  app.get('/activities', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'activity', 'view');
    const query = parse(listQuerySchema, req.query);
    const bucket = qs.str(query.bucket); // overdue | today | upcoming | nodate | done
    const spec: ListSpec = {
      select: activitySelect(ctx),
      from: sql`activities a LEFT JOIN users u ON u.id = a.assignee_id`,
      where: [
        ...await narrowed(ctx, query),
        bucket === 'done' ? sql`a.status = 'done'` : sql`a.status = 'open'`,
        bucket === 'overdue' ? sql`a.due_at < now()` : null,
        bucket === 'today' ? sql`a.due_at >= ${readersDay(ctx)} AND a.due_at < ${readersDay(ctx, 1)}` : null,
        bucket === 'upcoming' ? sql`a.due_at >= ${readersDay(ctx, 1)}` : null,
        bucket === 'nodate' ? sql`a.due_at IS NULL` : null,
      ],
      search: inWords,
      sorts: { dueAt: 'a.due_at', createdAt: 'a.created_at', completedAt: 'a.completed_at', subject: 'lower(a.subject)', priority: "array_position(ARRAY['high','normal','low'], a.priority)" },
      defaultSort: bucket === 'done' ? '-completedAt' : 'dueAt',
    };
    if (query.format === 'csv') {
      const records = (row: Record<string, unknown>) => (row.links as { entityType: string; title: string }[]).map((l) => `${l.entityType[0].toUpperCase()}${l.entityType.slice(1)}: ${l.title}`).join('; ');
      return exportCsv(reply, ctx, 'activity', spec, query, 'a', [['ID', 'id'], ['Type', 'kind'], ['Subject', 'subject'], ['Status', 'status'], ['Due', 'due_at'],
        ['Minutes', 'duration_minutes'], ['Priority', 'priority'], ['Assigned to', 'assignee_name'], ['Records', records], ['Description', 'description'], ['Location', 'location'],
        ['Direction', 'direction'], ['Outcome', 'outcome'], ['Completed', 'completed_at'], ['Created', 'created_at']], 'activities');
    }
    const r = await runList(spec, query);
    return { ...r, data: camelAll(r.data as Record<string, unknown>[]) };
  });

  /**
   * Calendar: activities due between two instants (open and done) and open deals expected to close between two dates,
   * each limited to what the user may see. At most CALENDAR_CAP of each come back, with the totals, so the page can say
   * when it shows fewer than there are. `from`/`to` are the browser's local day boundaries as ISO instants; the deal
   * dates are the same days as YYYY-MM-DD. Ranges up to 42 days (a month grid).
   */
  app.get('/calendar', async (req) => {
    const ctx = ctxOf(req);
    const query = req.query as Record<string, unknown>;
    const from = new Date(String(query.from ?? '')), to = new Date(String(query.to ?? ''));
    const fromDate = qs.date(query.fromDate), toDate = qs.date(query.toDate);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || !fromDate || !toDate || from >= to || fromDate > toDate) throw badRequest('Give from/to (instants) and fromDate/toDate (dates)');
    if (to.getTime() - from.getTime() > 43 * 864e5) throw badRequest('At most 6 weeks at a time');
    const who = query.assigneeId === 'all' ? null : query.assigneeId === undefined || query.assigneeId === 'me' ? ctx.userId : qs.id(query.assigneeId) ?? ctx.userId;
    const show = new Set(String(query.show ?? 'activities,deals').split(','));
    const canActs = show.has('activities') && scopeOf(ctx, 'activity', 'view') !== 'none';
    const canDeals = show.has('deals') && scopeOf(ctx, 'deal', 'view') !== 'none';
    const actWhere = sql`a.workspace_id = ${ctx.workspaceId} AND a.deleted_at IS NULL AND ${scopeWhere(ctx, 'activity', 'view', 'a', 'assignee_id')}
      AND a.due_at >= ${from} AND a.due_at < ${to} ${who ? sql`AND a.assignee_id = ${who}` : sql``}`;
    const dealWhere = sql`d.workspace_id = ${ctx.workspaceId} AND d.deleted_at IS NULL AND d.status = 'open' AND ${scopeWhere(ctx, 'deal', 'view', 'd')}
      AND d.expected_close_date BETWEEN ${fromDate}::date AND ${toDate}::date ${who ? sql`AND d.owner_id = ${who}` : sql``}`;
    const [acts, actTotal, deals, dealTotal] = await Promise.all([
      canActs ? q(sql`SELECT ${activitySelect(ctx)} FROM activities a LEFT JOIN users u ON u.id = a.assignee_id WHERE ${actWhere} ORDER BY a.due_at, a.id LIMIT ${CALENDAR_CAP}`) : Promise.resolve([]),
      canActs ? q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM activities a WHERE ${actWhere}`) : Promise.resolve({ n: 0 }),
      canDeals ? q(sql`SELECT d.id, d.title, d.amount, d.currency, d.expected_close_date::text AS expected_close_date, d.owner_id, u.name AS owner_name, d.version, s.name AS stage_name, s.color AS stage_color
        FROM deals d JOIN stages s ON s.id = d.stage_id LEFT JOIN users u ON u.id = d.owner_id WHERE ${dealWhere} ORDER BY d.expected_close_date, d.id LIMIT ${CALENDAR_CAP}`) : Promise.resolve([]),
      canDeals ? q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM deals d WHERE ${dealWhere}`) : Promise.resolve({ n: 0 }),
    ]);
    return { activities: camelAll(acts), activitiesTotal: actTotal?.n ?? 0, deals: camelAll(deals), dealsTotal: dealTotal?.n ?? 0, cap: CALENDAR_CAP };
  });

  /** How many open ones each tab has, for the same person, type, search and filters as the list (nothing given: my own). */
  app.get('/activities/counts', async (req) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'activity', 'view');
    const query = parse(listQuerySchema, req.query);
    const term = qs.str(query.q);
    const row = await q1(sql`SELECT
      count(*) FILTER (WHERE due_at < now())::int AS overdue,
      count(*) FILTER (WHERE due_at >= ${readersDay(ctx)} AND due_at < ${readersDay(ctx, 1)})::int AS today,
      count(*) FILTER (WHERE due_at >= ${readersDay(ctx, 1)})::int AS upcoming,
      count(*) FILTER (WHERE due_at IS NULL)::int AS nodate
      FROM activities a WHERE ${and([...await narrowed(ctx, query), term ? inWords(term) : null])} AND a.status = 'open'`);
    return row;
  });

  app.post('/activities', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'activity', 'create');
    const body = parse(activityCreateSchema, req.body);
    const id = await tx(async (db) => {
      const aid = await createActivity(db, ctx, body);
      for (const l of body.links ?? []) await audit(db, ctx, l.entityType, l.entityId, 'activity_added', { activity: [null, body.subject] });
      return aid;
    });
    return reply.code(201).send(await getActivity(pool, ctx, id));
  });

  /** A meeting a customer booked online: their booking follows, and they get an email about a new time, person or place. */
  app.patch<IdParams>('/activities/:id', async (req) => {
    const ctx = ctxOf(req);
    const id = Number(req.params.id);
    const body = parse(activityUpdateSchema, req.body);
    return tx(async (db) => {
      const before = await q1<{ assignee_id: number | null; created_by: number | null; status: string; due_at: Date | null; reminder_at: Date | null; location: string | null }>(
        sql`SELECT assignee_id, created_by, status, due_at, reminder_at, location FROM activities WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`, db);
      if (!before) throw notFound('Activity');
      if (!canTouchActivity(ctx, 'edit', before)) throw forbidden();
      await assertMembers(ctx, [body.assigneeId], db);
      const booking = await liveBooking(db, id);
      const change = booking && body.status !== 'canceled' ? await changeByEdit(db, booking, before.location, body) : null;
      const sets: ReturnType<typeof sql>[] = [];
      const set = (col: string, v: unknown) => sets.push(sql`${raw(col)} = ${v}`);
      if (body.kind !== undefined) set('kind', body.kind);
      if (body.subject !== undefined) set('subject', body.subject);
      if (body.description !== undefined) set('description', body.description);
      if (body.dueAt !== undefined) { set('due_at', body.dueAt ? new Date(body.dueAt) : null); set('reminded_at', null); }
      if (body.durationMinutes !== undefined) set('duration_minutes', body.durationMinutes);
      if (body.priority !== undefined) set('priority', body.priority);
      if (body.assigneeId !== undefined) set('assignee_id', body.assigneeId);
      if (body.direction !== undefined) set('direction', body.direction);
      if (body.outcome !== undefined) set('outcome', body.outcome);
      if (body.location !== undefined) set('location', body.location);
      if (body.reminderMinutesBefore !== undefined) {
        const due = body.dueAt !== undefined ? (body.dueAt ? new Date(body.dueAt) : null) : before.due_at;
        set('reminder_at', due && body.reminderMinutesBefore != null ? new Date(due.getTime() - body.reminderMinutesBefore * 60_000) : null);
      } else if (body.dueAt !== undefined && before.reminder_at && before.due_at) {
        // Moved: the reminder stays as long before it as it was.
        set('reminder_at', body.dueAt ? new Date(Date.parse(body.dueAt) - (before.due_at.getTime() - before.reminder_at.getTime())) : null);
      }
      if (body.status !== undefined && body.status !== before.status) {
        set('status', body.status);
        set('completed_at', body.status === 'done' ? new Date() : null);
        set('completed_by', body.status === 'done' ? ctx.userId : null);
      }
      if (sets.length) {
        sets.push(sql`updated_at = now()`, sql`version = version + 1`);
        await q(sql`UPDATE activities SET ${join(sets)} WHERE id = ${id}`, db);
      }
      if (booking && body.status === 'canceled') await cancelBooking(db, booking, { kind: 'team', ctx });
      else if (booking && change) await changeBooking(db, booking, change, { kind: 'team', ctx });
      if (body.status && body.status !== before.status) {
        const links = await q<{ entity_type: string; entity_id: number }>(sql`SELECT entity_type, entity_id FROM activity_links WHERE activity_id = ${id}`, db);
        const subject = (await q1<{ subject: string }>(sql`SELECT subject FROM activities WHERE id = ${id}`, db))!.subject;
        for (const l of links) await audit(db, ctx, l.entity_type, l.entity_id, body.status === 'done' ? 'activity_completed' : 'activity_reopened', { activity: [null, subject] });
      }
      return getActivity(db, ctx, id);
    });
  });

  /** Deleting a meeting a customer booked cancels their booking (and tells them). */
  app.delete<IdParams>('/activities/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    const id = Number(req.params.id);
    const row = await q1<{ assignee_id: number | null; created_by: number | null }>(sql`SELECT assignee_id, created_by FROM activities WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`);
    if (!row) throw notFound('Activity');
    if (!canTouchActivity(ctx, 'delete', row)) throw forbidden();
    await tx(async (db) => {
      const booking = await liveBooking(db, id);
      if (booking) await cancelBooking(db, booking, { kind: 'team', ctx });
      await q(sql`UPDATE activities SET deleted_at = now() WHERE id = ${id}`, db);
    });
    return reply.code(204).send();
  });

  // ─────────────── Notes ───────────────
  app.post('/notes', async (req, reply) => {
    const ctx = ctxOf(req);
    const body = parse(noteCreateSchema, req.body);
    await loadRecordForView(pool, ctx, body.entityType, body.entityId);
    const row = await q1(sql`INSERT INTO notes (workspace_id, entity_type, entity_id, body, is_pinned, author_id)
      VALUES (${ctx.workspaceId}, ${body.entityType}, ${body.entityId}, ${body.body}, ${body.isPinned ?? false}, ${ctx.userId}) RETURNING *`);
    return reply.code(201).send(camel(row));
  });

  app.patch<IdParams>('/notes/:id', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(noteUpdateSchema, req.body);
    const note = await q1<{ author_id: number | null; entity_type: RecordType; entity_id: number }>(sql`SELECT author_id, entity_type, entity_id FROM notes
      WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`);
    if (!note) throw notFound('Note');
    await loadRecordForView(pool, ctx, note.entity_type, note.entity_id);
    if (body.body !== undefined && note.author_id !== ctx.userId && !ctx.isAdmin) throw forbidden('Only the author can edit this note');
    const row = await q1(sql`UPDATE notes SET body = coalesce(${body.body ?? null}, body), is_pinned = coalesce(${body.isPinned ?? null}, is_pinned), updated_at = now()
      WHERE id = ${Number(req.params.id)} RETURNING *`);
    return camel(row);
  });

  app.delete<IdParams>('/notes/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    const note = await q1<{ author_id: number | null }>(sql`SELECT author_id FROM notes WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`);
    if (!note) throw notFound('Note');
    if (note.author_id !== ctx.userId && !ctx.isAdmin) throw forbidden('Only the author can delete this note');
    await q(sql`UPDATE notes SET deleted_at = now() WHERE id = ${Number(req.params.id)}`);
    return reply.code(204).send();
  });

  // ─────────────── History (audit) ───────────────
  app.get<{ Params: { type: string; id: string } }>('/history/:type/:id', async (req) => {
    const ctx = ctxOf(req);
    const type = req.params.type as RecordType;
    if (!TABLE[type]) throw badRequest('Unknown record type');
    const id = Number(req.params.id);
    await loadRecordForView(pool, ctx, type, id);
    const rows = await q(sql`SELECT e.id, e.action, e.changes, e.actor_type, e.created_at, u.name AS actor_name FROM audit_events e
      LEFT JOIN users u ON u.id = e.actor_id WHERE e.workspace_id = ${ctx.workspaceId} AND e.entity_type = ${type} AND e.entity_id = ${id}
      ORDER BY e.created_at DESC, e.id DESC LIMIT 500`);
    return { data: await withNames(ctx, redactEvents(ctx, camelAll(rows).map((r) => ({ ...r, entityType: type })))) };
  });

  // ─────────────── Notifications ───────────────
  /** Newest first, paged with "Load more" (limit, before); `unread` counts all unread ones. */
  app.get('/notifications', async (req) => {
    const ctx = ctxOf(req);
    const feed = feedQuery(req.query as Record<string, unknown>);
    const rows = await q<{ id: number; feed_us: number }>(sql`SELECT id, ${feedCursorColumn('created_at')}, kind, title, body, entity_type, entity_id, read_at, created_at FROM notifications
      WHERE user_id = ${ctx.userId} AND workspace_id = ${ctx.workspaceId} AND ${feedWhere(feed, 'created_at', 'id')}
      ORDER BY created_at DESC, id DESC LIMIT ${feed.limit + 1}`);
    const unread = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${ctx.userId} AND workspace_id = ${ctx.workspaceId} AND read_at IS NULL`);
    const page = feedResult(rows, feed);
    return { data: camelAll(page.data as Record<string, unknown>[]), nextCursor: page.nextCursor, unread: unread?.n ?? 0 };
  });
  app.post('/notifications/read', async (req) => {
    const ctx = ctxOf(req);
    const body = (req.body ?? {}) as { ids?: number[] };
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isInteger) : null;
    await q(sql`UPDATE notifications SET read_at = now() WHERE user_id = ${ctx.userId} AND read_at IS NULL ${ids ? sql`AND id = ANY(${ids})` : sql``}`);
    return { ok: true };
  });

}
