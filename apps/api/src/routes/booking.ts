/**
 * Online booking. Admins set up booking pages (Settings → Booking pages): a title, the team member customers meet
 * (host), the length, the weekly hours, how much notice is needed and how far ahead people can book, and whether it's
 * a video call. Customers open /book/<slug>, pick a free time (the host's open meetings and calls in the CRM block
 * times), and enter their name and email. The booking then:
 * - finds the contact by email, or creates one (owned by the host);
 * - adds a meeting for the host, linked to the contact, with a 15-minute reminder (and the host is notified);
 * - for video pages, opens a video call for that meeting (the guest link is the meeting's location);
 * - emails the customer a confirmation in the customer language with a calendar file and a link to cancel.
 * Times are in the workspace's time zone. Bookings for the same host are serialised, so a time can't be taken twice.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  activityCreateSchema, bookingCreateSchema, bookingRescheduleSchema, bookingTeamCancelSchema, bookingPageSchema, bookingSlots, ct,
} from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql, tx, type Db } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { systemCtx, type Ctx } from '../lib/context.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { sealSecret } from '../lib/secrets.ts';
import { ctxOf, noContent } from '../lib/http.ts';
import { requireAdmin } from '../lib/permissions.ts';
import { assertMembers, camel, camelAll } from '../lib/records.ts';
import { parse } from '../lib/validate.ts';
import {
  assertFree, base, bookingReader, bookingWaPhones, busyOf, cancelBooking, confirmationMail, hash, manageUrl, MAX_MOVES, moveBooking, whenText, wsInfo, type BookingRow,
} from '../lib/bookings.ts';
import { createCall, guestUrlOf } from '../calls/calls.ts';
import { sendWaTemplate, templateLanguage } from '../inbox/waNotify.ts';
import type { WaTemplateSetting } from '@crm/shared';
import { createActivity } from './activities.ts';
import { createContact } from './parties.ts';

interface PageRow {
  id: number; workspace_id: number; slug: string; title: string; description: string; host_id: number; duration_minutes: number; days: number[];
  start_time: string; end_time: string; min_notice_hours: number; days_ahead: number; video: boolean; location: string; active: boolean;
  team_ids: number[];
  whatsapp: WaTemplateSetting | null;
}
type Host = { id: number; name: string };
type LivePage = PageRow & { hosts: Host[] };

const pageUrl = (slug: string) => `${base()}/book/${slug}`;

/** Free times per person, and all times when at least one of them is free. */
async function slotsByHost(db: Db, p: PageRow, tz: string, hostIds: number[], now = new Date(), exceptActivityId: number | null = null) {
  const byHost = new Map<number, Set<string>>();
  const days = new Map<string, Set<string>>();
  for (const h of hostIds) {
    const d = bookingSlots({
      hours: { days: p.days, start: p.start_time, end: p.end_time }, duration: p.duration_minutes, tz, now,
      minNoticeHours: p.min_notice_hours, daysAhead: p.days_ahead, busy: await busyOf(db, p.workspace_id, h, p.days_ahead, exceptActivityId),
    });
    byHost.set(h, new Set(d.flatMap((x) => x.slots)));
    for (const x of d) { const set = days.get(x.date) ?? new Set<string>(); x.slots.forEach((v) => set.add(v)); days.set(x.date, set); }
  }
  return { byHost, days: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, s]) => ({ date, slots: [...s].sort() })) };
}
async function slotsOf(db: Db, p: LivePage, tz: string, now = new Date(), exceptActivityId: number | null = null, hostIds = p.hosts.map((h) => h.id)) {
  return (await slotsByHost(db, p, tz, hostIds, now, exceptActivityId)).days;
}

/** The people a page books with: the team (round-robin) or the one host. */
const hostIdsOf = (p: { host_id: number; team_ids: number[] | null }) => (p.team_ids?.length ? p.team_ids.map(Number) : [Number(p.host_id)]);

/** An active page with the people on it who are still active members (none left: the page is closed). */
async function publicPage(slug: string, db: Db = pool): Promise<LivePage> {
  const p = await q1<PageRow>(sql`SELECT * FROM booking_pages WHERE slug = ${slug.toLowerCase()} AND active`, db);
  if (!p) throw notFound('Booking page');
  const ids = hostIdsOf(p);
  const hosts = await q<Host>(sql`SELECT u.id, u.name FROM users u
    JOIN memberships m ON m.user_id = u.id AND m.workspace_id = ${p.workspace_id} AND m.status = 'active'
    WHERE u.id = ANY(${ids}) ORDER BY array_position(${ids}::bigint[], u.id)`, db);
  if (!hosts.length) throw notFound('Booking page');
  return { ...p, hosts };
}

const PAGE_FIELDS = sql`bp.id, bp.slug, bp.title, bp.description, bp.host_id,
  coalesce((SELECT string_agg(x.name, ', ' ORDER BY array_position(bp.team_ids, x.id)) FROM users x WHERE x.id = ANY(bp.team_ids)), u.name) AS host_name,
  CASE WHEN cardinality(bp.team_ids) > 0 THEN bp.team_ids ELSE ARRAY[bp.host_id] END AS host_ids, bp.duration_minutes, bp.days, bp.start_time, bp.end_time,
  bp.min_notice_hours, bp.days_ahead, bp.video, bp.location, bp.active, bp.whatsapp, bp.whatsapp_cancel, bp.created_at,
  (SELECT count(*)::int FROM bookings b WHERE b.page_id = bp.id AND b.status = 'booked' AND b.starts_at > now()) AS upcoming`;
const pageOut = (r: Record<string, unknown>) => ({ ...camel(r), url: pageUrl(String(r.slug)) });

function dbFields(b: ReturnType<typeof bookingPageSchema.parse>) {
  return {
    slug: b.slug, title: b.title, description: b.description, host_id: b.hostIds[0], team_ids: b.hostIds.length > 1 ? b.hostIds : [],
    whatsapp: b.whatsapp?.channelId ? JSON.stringify(b.whatsapp) : null,
    whatsapp_cancel: b.whatsappCancel?.channelId ? JSON.stringify(b.whatsappCancel) : null, duration_minutes: b.durationMinutes, days: b.days,
    start_time: b.start, end_time: b.end, min_notice_hours: b.minNoticeHours, days_ahead: b.daysAhead, video: b.video, location: b.location, active: b.active,
  };
}
const slugTaken = () => new AppError(409, 'SLUG_TAKEN', 'This link is already used. Pick another one.', { slug: 'Already used' });

export async function bookingRoutes(app: FastifyInstance) {
  // ── Team: booking pages ──
  app.get('/booking-pages', async (req) => {
    const ctx = ctxOf(req);
    const rows = await q(sql`SELECT ${PAGE_FIELDS} FROM booking_pages bp JOIN users u ON u.id = bp.host_id
      WHERE bp.workspace_id = ${ctx.workspaceId} ORDER BY bp.active DESC, bp.title, bp.id LIMIT 100`);
    return { data: rows.map(pageOut), canEdit: ctx.isAdmin };
  });

  app.post('/booking-pages', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const b = parse(bookingPageSchema, req.body);
    await assertMembers(ctx, b.hostIds);
    const f = dbFields(b);
    const r = await q1<{ id: number }>(sql`INSERT INTO booking_pages (workspace_id, slug, title, description, host_id, team_ids, whatsapp, whatsapp_cancel, duration_minutes, days, start_time, end_time,
        min_notice_hours, days_ahead, video, location, active, created_by)
      VALUES (${ctx.workspaceId}, ${f.slug}, ${f.title}, ${f.description}, ${f.host_id}, ${f.team_ids}::bigint[], ${f.whatsapp}::jsonb, ${f.whatsapp_cancel}::jsonb, ${f.duration_minutes}, ${f.days}, ${f.start_time}, ${f.end_time},
        ${f.min_notice_hours}, ${f.days_ahead}, ${f.video}, ${f.location}, ${f.active}, ${ctx.userId})
      ON CONFLICT (slug) DO NOTHING RETURNING id`);
    if (!r) throw slugTaken();
    await audit(pool, ctx, 'booking_page', r.id, 'created', { title: f.title, slug: f.slug });
    const row = await q1(sql`SELECT ${PAGE_FIELDS} FROM booking_pages bp JOIN users u ON u.id = bp.host_id WHERE bp.id = ${r.id}`);
    return reply.code(201).send(pageOut(row!));
  });

  app.put<{ Params: { id: string } }>('/booking-pages/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const b = parse(bookingPageSchema, req.body);
    await assertMembers(ctx, b.hostIds);
    const f = dbFields(b);
    const id = Number(req.params.id);
    if (await q1(sql`SELECT 1 FROM booking_pages WHERE slug = ${f.slug} AND id <> ${id}`)) throw slugTaken();
    const r = await q1(sql`UPDATE booking_pages SET slug = ${f.slug}, title = ${f.title}, description = ${f.description}, host_id = ${f.host_id}, team_ids = ${f.team_ids}::bigint[], whatsapp = ${f.whatsapp}::jsonb,
        whatsapp_cancel = ${f.whatsapp_cancel}::jsonb,
        duration_minutes = ${f.duration_minutes}, days = ${f.days}, start_time = ${f.start_time}, end_time = ${f.end_time}, min_notice_hours = ${f.min_notice_hours},
        days_ahead = ${f.days_ahead}, video = ${f.video}, location = ${f.location}, active = ${f.active}
      WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} RETURNING id`);
    if (!r) throw notFound('Booking page');
    await audit(pool, ctx, 'booking_page', id, 'updated', { title: f.title, slug: f.slug, active: f.active });
    const row = await q1(sql`SELECT ${PAGE_FIELDS} FROM booking_pages bp JOIN users u ON u.id = bp.host_id WHERE bp.id = ${id}`);
    return pageOut(row!);
  });

  /** Deleting a page keeps its bookings and their meetings; only the link stops working. */
  app.delete<{ Params: { id: string } }>('/booking-pages/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const r = await q1<{ title: string }>(sql`DELETE FROM booking_pages WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} RETURNING title`);
    if (!r) throw notFound('Booking page');
    await audit(pool, ctx, 'booking_page', Number(req.params.id), 'deleted', { title: r.title });
    return noContent(reply);
  });

  /** Upcoming bookings of a page (admins and the people on it), with who each one is with. */
  app.get<{ Params: { id: string } }>('/booking-pages/:id/bookings', async (req) => {
    const ctx = ctxOf(req);
    const p = await q1<{ host_id: number; team_ids: number[] }>(sql`SELECT host_id, team_ids FROM booking_pages WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`);
    if (!p || (!ctx.isAdmin && !hostIdsOf(p).includes(ctx.userId))) throw notFound('Booking page');
    const rows = await q(sql`SELECT b.id, b.name, b.email, b.phone, b.note, b.starts_at, b.ends_at, b.status, b.canceled_by, b.activity_id, b.contact_id, b.created_at,
        b.host_id, u.name AS host_name
      FROM bookings b LEFT JOIN users u ON u.id = b.host_id
      WHERE b.page_id = ${Number(req.params.id)} AND b.starts_at > now() - interval '1 day' ORDER BY b.starts_at LIMIT 50`);
    return { data: camelAll(rows) };
  });

  /** A booking the team member may change: admins, and the host of that booking. */
  async function teamBooking(db: Db, ctx: Ctx, id: number) {
    const b = await q1<BookingRow>(sql`SELECT * FROM bookings WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} FOR UPDATE`, db);
    if (!b || (!ctx.isAdmin && b.host_id !== ctx.userId)) throw notFound('Booking');
    if (b.status !== 'booked') throw conflict('This booking was canceled');
    if (new Date(b.ends_at).getTime() <= Date.now()) throw conflict('This booking is over');
    return b;
  }

  /**
   * The team moves a booking (e.g. agreed with the customer by phone): any future time, also outside the page's hours,
   * as long as the host is free then. The customer is emailed the new time and calendar file.
   */
  app.post<{ Params: { id: string } }>('/bookings/:id/reschedule', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(bookingRescheduleSchema, req.body);
    const start = new Date(body.start);
    if (start.getTime() <= Date.now()) throw badRequest('Pick a time in the future', { start: 'Pick a time in the future' });
    return tx(async (db) => {
      const b = await teamBooking(db, ctx, Number(req.params.id));
      if (start.getTime() === new Date(b.starts_at).getTime()) throw badRequest('That’s the time it already has', { start: 'Pick a different time' });
      const minutes = Math.round((new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime()) / 60_000);
      if (b.host_id) await assertFree(db, b, b.host_id, start, minutes);
      return moveBooking(db, b, start, minutes, { kind: 'team', ctx });
    });
  });

  /** The team cancels a booking; the reason (optional) goes to the customer. */
  app.post<{ Params: { id: string } }>('/bookings/:id/cancel', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(bookingTeamCancelSchema, req.body ?? {});
    await tx(async (db) => {
      const b = await teamBooking(db, ctx, Number(req.params.id));
      await cancelBooking(db, b, { kind: 'team', ctx }, body.reason);
    });
    return { ok: true };
  });
}

// ───────────────────────── Public ─────────────────────────

export async function publicBookingRoutes(app: FastifyInstance) {
  const read = { config: { rateLimit: { max: config.isTest ? 1000 : 60, timeWindow: '1 minute' } } };
  const write = { config: { rateLimit: { max: config.isTest ? 1000 : 10, timeWindow: '1 minute' } } };

  /** The page and its free times. */
  app.get<{ Params: { slug: string } }>('/public/book/:slug', read, async (req) => {
    const p = await publicPage(req.params.slug);
    const w = await wsInfo(p.workspace_id);
    return {
      title: p.title, description: p.description, durationMinutes: p.duration_minutes, host: p.hosts.length > 1 ? w.name : p.hosts[0].name, team: p.hosts.length > 1,
      company: w.name, video: p.video,
      location: p.location, tz: w.tz, lang: w.lang, daysAhead: p.days_ahead, days: await slotsOf(pool, p, w.tz),
    };
  });

  /** Book a time. 409 TAKEN when the time is no longer free. */
  app.post<{ Params: { slug: string } }>('/public/book/:slug', write, async (req, reply) => {
    const body = parse(bookingCreateSchema, req.body);
    const start = new Date(body.start);
    const out = await tx(async (db) => {
      const p = await publicPage(req.params.slug, db);
      // One booking at a time per person (locked in id order: no deadlocks), so nobody gets the same time twice.
      await q(sql`SELECT 1 FROM users WHERE id = ANY(${p.hosts.map((h) => h.id)}) ORDER BY id FOR UPDATE`, db);
      const w = await wsInfo(p.workspace_id, db);
      const { byHost } = await slotsByHost(db, p, w.tz, p.hosts.map((h) => h.id));
      const free = p.hosts.filter((h) => byHost.get(h.id)?.has(start.toISOString()));
      if (!free.length) throw new AppError(409, 'TAKEN', ct(w.lang, 'bookTaken'));
      // Taking turns: whoever went longest without a booking from this page (never = first), then the page's order.
      const last = new Map((await q<{ host_id: number; at: Date }>(sql`SELECT host_id, max(created_at) AS at FROM bookings
        WHERE page_id = ${p.id} AND host_id = ANY(${free.map((h) => h.id)}) GROUP BY host_id`, db)).map((r) => [Number(r.host_id), new Date(r.at).getTime()]));
      const hostId = [...free].sort((a, b) => (last.get(a.id) ?? -Infinity) - (last.get(b.id) ?? -Infinity))[0].id;
      const email = body.email.trim().toLowerCase();
      const mine = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM bookings WHERE page_id = ${p.id} AND lower(email) = ${email} AND status = 'booked' AND starts_at > now()`, db);
      if (mine!.n >= 3) throw new AppError(429, 'TOO_MANY', 'You already have several bookings here. Cancel one first, or contact us.');
      const end = new Date(start.getTime() + p.duration_minutes * 60_000);
      const host = await q1<{ name: string; email: string }>(sql`SELECT name, email FROM users WHERE id = ${hostId}`, db);
      const ctx: Ctx = { ...systemCtx(p.workspace_id, hostId), userName: 'Online booking' };

      // The contact: the one with this email, or a new one owned by the host.
      let contactId = (await q1<{ id: number }>(sql`SELECT c.id FROM contact_methods m JOIN contacts c ON c.id = m.party_id
        WHERE m.workspace_id = ${p.workspace_id} AND m.party_type = 'contact' AND m.kind = 'email' AND m.normalized = ${email} AND c.deleted_at IS NULL
        ORDER BY c.id LIMIT 1`, db))?.id ?? null;
      if (!contactId) {
        const [first, ...rest] = body.name.split(/\s+/);
        const methods = [{ kind: 'email' as const, label: 'work', value: body.email.trim() }, ...(body.phone ? [{ kind: 'phone' as const, label: 'mobile', value: body.phone }] : [])];
        try {
          contactId = (await createContact(db, ctx, { firstName: first, lastName: rest.join(' ') || undefined, ownerId: hostId, methods } as never)).id as number;
        } catch {
          // e.g. a phone number in an odd format: keep the email only.
          contactId = (await createContact(db, ctx, { firstName: first, lastName: rest.join(' ') || undefined, ownerId: hostId, methods: methods.slice(0, 1) } as never)).id as number;
        }
      }
      const subject = `${p.title} — ${body.name}`.slice(0, 200);
      const details = [body.phone && `Phone: ${body.phone}`, `Email: ${body.email}`, body.note && `Note: ${body.note}`, `Booked online (${pageUrl(p.slug)})`].filter(Boolean).join('\n');
      const activityId = await createActivity(db, ctx, activityCreateSchema.parse({
        kind: 'meeting', subject, description: details, dueAt: start.toISOString(), durationMinutes: p.duration_minutes, assigneeId: hostId,
        reminderMinutesBefore: 15, location: p.location || null, links: [{ entityType: 'contact', entityId: contactId }],
      }), 'automation');
      let videoUrl: string | null = null;
      let callId: number | null = null;
      if (p.video) {
        const call = await createCall(db, p.workspace_id, hostId, subject, { activityId });
        await q(sql`UPDATE calls SET scheduled_for = ${end} WHERE id = ${call.id}`, db);
        videoUrl = guestUrlOf(call);
        callId = call.id;
        await q(sql`UPDATE activities SET location = ${videoUrl} WHERE id = ${activityId}`, db);
      }
      const token = randomBytes(24).toString('base64url');
      await q(sql`INSERT INTO bookings (workspace_id, page_id, host_id, activity_id, contact_id, call_id, title, starts_at, ends_at, name, email, phone, note, token_hash, token_sealed)
        VALUES (${p.workspace_id}, ${p.id}, ${hostId}, ${activityId}, ${contactId}, ${callId}, ${p.title}, ${start}, ${end}, ${body.name}, ${body.email.trim()},
          ${body.phone}, ${body.note}, ${hash(token)}, ${sealSecret(token)})`, db);
      await audit(db, ctx, 'contact', contactId, 'booked', { page: p.title, start: start.toISOString(), activityId }, 'automation');

      await confirmationMail(db, { workspaceId: p.workspace_id, contactId, to: body.email.trim(), title: p.title, start, end, durationMinutes: p.duration_minutes,
        tokenHash: hash(token), manage: manageUrl(token), videoUrl, place: p.location, note: body.note, host: host ?? null, sequence: 0 });
      await sendWaTemplate(db, { workspaceId: p.workspace_id, setting: p.whatsapp, contactIds: [contactId], onlyPhones: true, extraPhones: await bookingWaPhones(db, p.workspace_id, body.phone),
        values: { name: body.name, title: p.title, when: whenText(templateLanguage(p.whatsapp), start, w.tz), link: manageUrl(token), company: w.name }, senderName: w.name, title: body.name });
      return { start: start.toISOString(), end: end.toISOString(), email: body.email.trim() };
    });
    return reply.code(201).send(out);
  });

  async function byToken(token: string, db: Db = pool, lock = false) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    return q1<BookingRow>(sql`SELECT * FROM bookings WHERE token_hash = ${hash(token)} ${lock ? sql`FOR UPDATE` : sql``}`, db);
  }

  /** The customer's booking (from the link in their email). */
  app.get<{ Params: { token: string } }>('/public/bookings/:token', read, async (req) => {
    const b = await byToken(req.params.token);
    if (!b) throw notFound('Booking');
    const w = await wsInfo(b.workspace_id, pool, await bookingReader(b));
    const host = b.host_id ? await q1<{ name: string }>(sql`SELECT name FROM users WHERE id = ${b.host_id}`) : null;
    const call = b.call_id ? await q1<{ guest_token_sealed: string; status: string }>(sql`SELECT guest_token_sealed, status FROM calls WHERE id = ${b.call_id}`) : null;
    const future = new Date(b.ends_at).getTime() > Date.now();
    const page = b.page_id ? await movablePage(b) : null;
    return {
      canReschedule: !!page && b.status === 'booked' && new Date(b.starts_at).getTime() > Date.now() && (b.reschedules ?? 0) < MAX_MOVES,
      title: b.title, start: b.starts_at, end: b.ends_at, status: b.status, host: host?.name ?? '', company: w.name, tz: w.tz, lang: w.lang, name: b.name,
      past: !future, videoUrl: b.status === 'booked' && future && call?.status === 'open' ? guestUrlOf(call) : null,
    };
  });

  /** The booking's page, when moving is still possible there (page on, and its person still on the page and a member). */
  async function movablePage(b: BookingRow, db: Db = pool) {
    const p = await q1<{ slug: string }>(sql`SELECT slug FROM booking_pages WHERE id = ${b.page_id}`, db);
    if (!p) return null;
    const live = await publicPage(p.slug, db).catch(() => null);
    return live && b.host_id && live.hosts.some((h) => h.id === Number(b.host_id)) ? live : null;
  }

  /** Free times to move to (the booking's own time doesn't block nearby ones). */
  app.get<{ Params: { token: string } }>('/public/bookings/:token/slots', read, async (req) => {
    const b = await byToken(req.params.token);
    if (!b) throw notFound('Booking');
    const p = await movablePage(b);
    if (!p || b.status !== 'booked') throw conflict('This booking can’t be moved. Cancel it and book again, or contact us.');
    const w = await wsInfo(b.workspace_id, pool, await bookingReader(b));
    const days = (await slotsOf(pool, p, w.tz, new Date(), b.activity_id, [Number(b.host_id)])).map((d) => ({ ...d, slots: d.slots.filter((s) => s !== new Date(b.starts_at).toISOString()) })).filter((d) => d.slots.length);
    return { tz: w.tz, lang: w.lang, durationMinutes: p.duration_minutes, daysAhead: p.days_ahead, days };
  });

  /** Move the booking: meeting, its reminder and video call follow; the host is told; a new calendar file is sent. */
  app.post<{ Params: { token: string } }>('/public/bookings/:token/reschedule', write, async (req) => {
    const body = parse(bookingRescheduleSchema, req.body);
    const start = new Date(body.start);
    return tx(async (db) => {
      const b = await byToken(req.params.token, db, true);
      if (!b) throw notFound('Booking');
      if (b.status !== 'booked') throw conflict('This booking was canceled');
      if (new Date(b.starts_at).getTime() <= Date.now()) throw conflict('This booking has already started');
      if ((b.reschedules ?? 0) >= MAX_MOVES) throw new AppError(409, 'TOO_MANY_MOVES', 'This booking was moved several times already. Please contact us to change it.');
      const p = await movablePage(b, db);
      if (!p) throw conflict('This booking can’t be moved. Cancel it and book again, or contact us.');
      await q(sql`SELECT 1 FROM users WHERE id = ${b.host_id} FOR UPDATE`, db);
      const w = await wsInfo(b.workspace_id, db, await bookingReader(b, db));
      const free = start.toISOString() !== new Date(b.starts_at).toISOString()
        && (await slotsOf(db, p, w.tz, new Date(), b.activity_id, [Number(b.host_id)])).some((d) => d.slots.includes(start.toISOString()));
      if (!free) throw new AppError(409, 'TAKEN', ct(w.lang, 'bookTaken'));
      return moveBooking(db, b, start, p.duration_minutes, { kind: 'customer', token: req.params.token });
    });
  });

  /** The customer cancels (before it starts). The host is told; the meeting and its call are canceled. */
  app.post<{ Params: { token: string } }>('/public/bookings/:token/cancel', write, async (req) => {
    await tx(async (db) => {
      const b = await byToken(req.params.token, db, true);
      if (!b) throw notFound('Booking');
      if (b.status === 'canceled') return;
      if (new Date(b.starts_at).getTime() <= Date.now()) throw conflict('This booking has already started');
      await cancelBooking(db, b, { kind: 'customer', token: req.params.token });
    });
    return { ok: true };
  });
}
