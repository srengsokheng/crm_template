/**
 * Your account → Calendar link: the meetings and calls assigned to a person, for Google Calendar, Outlook or Apple
 * Calendar to read (they can't change anything). The address is the secret: whoever has it can read it. It shows what
 * the person may see at that moment, and nothing once they have no access to the workspace.
 */
import type { FastifyInstance } from 'fastify';
import { calendarLinkSchema, icsCalendar, type IcsEvent } from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { ctxForUser, newToken, sha256 } from '../lib/auth.ts';
import type { Ctx } from '../lib/context.ts';
import { notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { scopeWhere } from '../lib/permissions.ts';
import { openSecret, sealSecret } from '../lib/secrets.ts';
import { parse } from '../lib/validate.ts';
import { activitySelect } from './activities.ts';

const base = () => config.appUrl.replace(/\/$/, '');
const PATH = { deal: 'deals', lead: 'leads', contact: 'contacts', company: 'companies' } as const;
/** The most entries in one calendar; what comes next goes first. */
const MOST = 1000;

interface Entry {
  id: number; kind: string; subject: string; description: string | null; due_at: Date; duration_minutes: number | null; location: string | null; updated_at: Date;
  links: { entityType: keyof typeof PATH; entityId: number; title: string }[];
}

/** From a month ago to a year ahead. */
async function entries(ctx: Ctx, tasks: boolean): Promise<IcsEvent[]> {
  const rows = await q<Entry>(sql`SELECT ${activitySelect(ctx, true)} FROM activities a LEFT JOIN users u ON u.id = a.assignee_id
    WHERE a.workspace_id = ${ctx.workspaceId} AND a.assignee_id = ${ctx.userId} AND a.deleted_at IS NULL AND a.status <> 'canceled'
      AND ${scopeWhere(ctx, 'activity', 'view', 'a', 'assignee_id')} ${tasks ? sql`` : sql`AND a.kind IN ('meeting', 'call')`}
      AND a.due_at > now() - interval '31 days' AND a.due_at < now() + interval '366 days'
    ORDER BY a.due_at < now(), a.due_at, a.id LIMIT ${MOST}`);
  const host = new URL(base()).host;
  return rows.map((a) => {
    const timed = a.kind === 'meeting' || a.kind === 'call';
    const start = new Date(a.due_at);
    return {
      uid: `activity-${a.id}@${host}`, start, end: new Date(start.getTime() + (a.duration_minutes || (timed ? 30 : 15)) * 60_000), changed: new Date(a.updated_at),
      title: a.subject, location: a.location ?? '', free: !timed,
      description: [a.description, ...a.links.filter((l) => !/^Restricted (deal|lead|company|contact)$/.test(l.title)).map((l) => `${l.title}: ${base()}/${PATH[l.entityType]}/${l.entityId}`)].filter(Boolean).join('\n'),
    };
  });
}

export async function calendarLinkRoutes(app: FastifyInstance) {
  const mine = (ctx: Ctx) => sql`workspace_id = ${ctx.workspaceId} AND user_id = ${ctx.userId}`;
  const state = async (ctx: Ctx) => {
    const l = await q1<{ token_sealed: string; tasks: boolean; created_at: Date; read_at: Date | null }>(sql`SELECT token_sealed, tasks, created_at, read_at FROM calendar_links WHERE ${mine(ctx)}`);
    if (!l) return { link: null };
    let url: string | null = null;
    try { url = `${base()}/api/v1/public/calendar/${openSecret(l.token_sealed)}.ics`; } catch { /* SECRETS_KEY changed: the address still works, but only a new one can be shown */ }
    return { link: { url, tasks: l.tasks, createdAt: l.created_at, readAt: l.read_at } };
  };

  app.get('/account/calendar', async (req) => state(ctxOf(req)));

  /** A new address; the old one stops working. */
  app.post('/account/calendar', { config: { rateLimit: { max: config.isTest ? 1000 : 10, timeWindow: '1 minute' } } }, async (req) => {
    const ctx = ctxOf(req);
    const token = newToken();
    await q(sql`INSERT INTO calendar_links (workspace_id, user_id, token_hash, token_sealed) VALUES (${ctx.workspaceId}, ${ctx.userId}, ${sha256(token)}, ${sealSecret(token)})
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET token_hash = excluded.token_hash, token_sealed = excluded.token_sealed, created_at = now(), read_at = NULL`);
    await audit(pool, ctx, 'user', ctx.userId, 'calendar_link_made');
    return state(ctx);
  });

  app.patch('/account/calendar', async (req) => {
    const ctx = ctxOf(req);
    const { tasks } = parse(calendarLinkSchema, req.body);
    if (!(await q1(sql`UPDATE calendar_links SET tasks = ${tasks} WHERE ${mine(ctx)} RETURNING 1`))) throw notFound('Calendar link');
    return state(ctx);
  });

  app.delete('/account/calendar', async (req, reply) => {
    const ctx = ctxOf(req);
    if (await q1(sql`DELETE FROM calendar_links WHERE ${mine(ctx)} RETURNING 1`)) await audit(pool, ctx, 'user', ctx.userId, 'calendar_link_removed');
    return reply.code(204).send();
  });
}

export async function publicCalendarRoutes(app: FastifyInstance) {
  app.get<{ Params: { file: string } }>('/public/calendar/:file', { config: { rateLimit: { max: config.isTest ? 1000 : 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = /^([A-Za-z0-9_-]{43})\.ics$/.exec(req.params.file)?.[1];
    const l = token && await q1<{ workspace_id: number; user_id: number; tasks: boolean; name: string }>(sql`SELECT l.workspace_id, l.user_id, l.tasks, w.name
      FROM calendar_links l JOIN workspaces w ON w.id = l.workspace_id WHERE l.token_hash = ${sha256(token)}`);
    const ctx = l && await ctxForUser(l.workspace_id, l.user_id);
    if (!ctx) throw notFound('Calendar');
    await q(sql`UPDATE calendar_links SET read_at = now() WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${ctx.userId} AND (read_at IS NULL OR read_at < now() - interval '5 minutes')`);
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('content-disposition', 'inline; filename="acme-crm.ics"').header('cache-control', 'private, no-cache')
      .send(icsCalendar(`${l.name} — Acme CRM`, await entries(ctx, l.tasks)));
  });
}
