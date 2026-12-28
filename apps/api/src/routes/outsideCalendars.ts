/**
 * Your account → Calendars that block bookings: a person adds the secret address of their Google, Outlook or Apple
 * calendar, and can't be booked while they are busy there. Everyone manages only their own; the address isn't shown again.
 */
import type { FastifyInstance } from 'fastify';
import { outsideCalendarSchema } from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql, tx } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { sha256 } from '../lib/auth.ts';
import type { Ctx } from '../lib/context.ts';
import { AppError, badRequest, notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { CalendarProblem, calendarUrl, ranges, readCalendar, refreshCalendar } from '../lib/outsideCalendars.ts';
import { camelAll } from '../lib/records.ts';
import { sealSecret } from '../lib/secrets.ts';
import { parse } from '../lib/validate.ts';

const MOST = 5;

export async function outsideCalendarRoutes(app: FastifyInstance) {
  const mine = (ctx: Ctx) => sql`workspace_id = ${ctx.workspaceId} AND user_id = ${ctx.userId}`;
  /** `busyWeek`: how many times the person is busy in the next 7 days, to see that it works. */
  const list = async (ctx: Ctx) => ({ most: MOST, data: camelAll(await q(sql`SELECT id, name, host, created_at, checked_at, read_at, error, skipped,
      (SELECT count(*)::int FROM unnest(busy) b WHERE b && tstzrange(now(), now() + interval '7 days')) AS busy_week
    FROM outside_calendars WHERE ${mine(ctx)} ORDER BY id`)) });
  const slow = { config: { rateLimit: { max: config.isTest ? 1000 : 10, timeWindow: '1 minute' } } };
  /** What is wrong with the address, next to its field. */
  const explained = async <T>(fn: () => T | Promise<T>) => {
    try { return await fn(); } catch (e) { throw e instanceof CalendarProblem ? badRequest(e.message, { url: e.message }) : e; }
  };

  app.get('/account/outside-calendars', async (req) => list(ctxOf(req)));

  /** Reads it first: only an address that works is kept. */
  app.post('/account/outside-calendars', slow, async (req, reply) => {
    const ctx = ctxOf(req);
    const body = parse(outsideCalendarSchema, req.body);
    const url = await explained(() => calendarUrl(body.url));
    const cal = await explained(() => readCalendar(url, ctx.workspaceId, ctx.userId));
    await tx(async (db) => {
      await q(sql`SELECT 1 FROM memberships WHERE ${mine(ctx)} FOR UPDATE`, db); // one at a time, for the limit
      const n = (await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM outside_calendars WHERE ${mine(ctx)}`, db))!.n;
      if (n >= MOST) throw badRequest(`You can add up to ${MOST} calendars`, { url: `You can add up to ${MOST} calendars` });
      const row = await q1(sql`INSERT INTO outside_calendars (workspace_id, user_id, name, host, url_hash, url_sealed, busy, skipped, checked_at, read_at, next_check_at)
        VALUES (${ctx.workspaceId}, ${ctx.userId}, ${cal.name ?? url.hostname}, ${url.hostname}, ${sha256(url.href)}, ${sealSecret(url.href)}, ${ranges(cal)}::tstzmultirange,
          ${cal.skipped}, now(), now(), now() + interval '10 minutes') ON CONFLICT DO NOTHING RETURNING id`, db);
      if (!row) throw new AppError(409, 'ALREADY_ADDED', 'You already added this calendar', { url: 'You already added this calendar' });
      await audit(db, ctx, 'user', ctx.userId, 'outside_calendar_added', { host: url.hostname });
    });
    return reply.code(201).send(await list(ctx));
  });

  /** Reads it again now. */
  app.post<{ Params: { id: string } }>('/account/outside-calendars/:id/check', slow, async (req) => {
    const ctx = ctxOf(req);
    const c = await q1<{ id: number; workspace_id: number; user_id: number; name: string; url_sealed: string }>(sql`SELECT id, workspace_id, user_id, name, url_sealed
      FROM outside_calendars WHERE id = ${Number(req.params.id) || 0} AND ${mine(ctx)}`);
    if (!c) throw notFound('Calendar');
    await refreshCalendar(c);
    return list(ctx);
  });

  app.delete<{ Params: { id: string } }>('/account/outside-calendars/:id', async (req) => {
    const ctx = ctxOf(req);
    const c = await q1<{ host: string }>(sql`DELETE FROM outside_calendars WHERE id = ${Number(req.params.id) || 0} AND ${mine(ctx)} RETURNING host`);
    if (!c) throw notFound('Calendar');
    await audit(pool, ctx, 'user', ctx.userId, 'outside_calendar_removed', { host: c.host });
    return list(ctx);
  });
}
