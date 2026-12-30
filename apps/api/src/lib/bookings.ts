/**
 * What a booking and its meeting have in common (routes/booking.ts makes them, routes/activities.ts edits the meeting):
 * whichever is changed, the other follows and the customer is told. Take the booking's row lock before you change its
 * meeting, as the customer's link does.
 */
import { createHash } from 'node:crypto';
import { ct, customerDate, customerWeekday, customerZone, dateIn, icsEvent, timeIn, type CustomerLanguage, type WaTemplateSetting } from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql, type Db } from '../db/index.ts';
import { guestUrlOf } from '../calls/calls.ts';
import { sendWaTemplate, templateLanguage, waNumber } from '../inbox/waNotify.ts';
import { audit } from './audit.ts';
import { systemCtx, type Ctx } from './context.ts';
import { customerLanguage } from './customerLanguage.ts';
import { AppError, badRequest } from './errors.ts';
import { bookingMail, queueMail, workspaceSender } from './mailer.ts';
import { openSecret } from './secrets.ts';

export interface BookingRow {
  id: number; workspace_id: number; page_id: number | null; host_id: number | null; activity_id: number | null; contact_id: number | null; call_id: number | null;
  title: string; starts_at: Date; ends_at: Date; name: string; email: string; status: 'booked' | 'canceled'; reschedules?: number;
  token_hash: string; token_sealed: string | null; ics_sequence: number; phone?: string;
}

export const base = () => config.appUrl.replace(/\/$/, '');
export const hash = (t: string) => createHash('sha256').update(t).digest('hex');
export const manageUrl = (token: string) => `${base()}/booking/${token}`;

/**
 * Whose language the pages behind a booking's link are in. The contact was matched by an email anyone can type, and the
 * link also goes by WhatsApp to the number typed with it: when that number isn't the contact's, nobody (= the workspace's
 * language), so the page doesn't tell a stranger that this person is a customer.
 */
export async function bookingReader(b: Pick<BookingRow, 'contact_id' | 'phone'>, db: Db = pool): Promise<number | null> {
  if (!b.contact_id || !b.phone?.trim()) return b.contact_id;
  const own = await q1(sql`SELECT 1 FROM contact_methods WHERE party_type = 'contact' AND party_id = ${b.contact_id} AND kind = 'phone'
    AND regexp_replace(value, '\\D', '', 'g') = ${b.phone.replace(/\D/g, '')}`, db);
  return own ? b.contact_id : null;
}

/** A workspace's time zone and name, and the language for customers: a contact's own when it's known who it is for. */
export async function wsInfo(workspaceId: number, db: Db = pool, contactId: number | null = null) {
  const w = await q1<{ name: string; timezone: string }>(sql`SELECT name, timezone FROM workspaces WHERE id = ${workspaceId}`, db);
  return { name: w?.name ?? '', tz: w?.timezone || 'UTC', lang: await customerLanguage(workspaceId, { contactId }, db) };
}

/** "Mon 24 Nov 2026, 10:30" / "ច័ន្ទ 24 វិច្ឆិកា 2026, 10:30" in the workspace's time zone. */
export function whenText(lang: CustomerLanguage, iso: Date | string, tz: string): string {
  const d = dateIn(iso, tz);
  return `${customerWeekday(lang, d)} ${customerDate(lang, d)}, ${timeIn(iso, tz)}`;
}

/**
 * The host's busy times: open meetings and calls in the CRM (default 30 minutes when no length is set), and whatever
 * customers have booked, also when it was already marked as done. Plus the busy times of the calendars they keep elsewhere.
 */
export async function busyOf(db: Db, workspaceId: number, hostId: number, daysAhead: number, exceptActivityId: number | null = null) {
  const rows = await q<{ s: Date; e: Date }>(sql`SELECT due_at AS s, due_at + make_interval(mins => coalesce(nullif(duration_minutes, 0), 30)) AS e
    FROM activities WHERE workspace_id = ${workspaceId} AND assignee_id = ${hostId} AND deleted_at IS NULL AND due_at IS NOT NULL
      AND ((status = 'open' AND kind IN ('meeting', 'call'))
        OR EXISTS (SELECT 1 FROM bookings b WHERE b.activity_id = activities.id AND b.status = 'booked' AND b.ends_at > now()))
      AND due_at < now() + make_interval(days => ${daysAhead + 2}) AND due_at > now() - interval '1 day'
      ${exceptActivityId ? sql`AND id <> ${exceptActivityId}` : sql``}
    UNION ALL SELECT lower(r), upper(r) FROM outside_calendars c, unnest(c.busy) r
      WHERE c.workspace_id = ${workspaceId} AND c.user_id = ${hostId} AND r && tstzrange(now() - interval '1 day', now() + make_interval(days => ${daysAhead + 2}))`, db);
  return rows.map((r) => ({ start: new Date(r.s).getTime(), end: new Date(r.e).getTime() }));
}

/** Most booking WhatsApp messages one number gets a day, and one workspace sends a day (each one costs money). */
export const BOOKING_WA_PER_NUMBER = 3;
export const BOOKING_WA_PER_WORKSPACE = 100;

/**
 * The number to send a booking's WhatsApp message to: the one typed on the booking form, and only while it and the
 * workspace are under the daily limits. Anyone can book, so without them a page could be used to send paid messages to
 * any number. Never the saved numbers of a contact matched by email (anyone can type someone else's email).
 */
export async function bookingWaPhones(db: Db, workspaceId: number, phone: string | null | undefined): Promise<string[]> {
  const n = phone ? waNumber(phone) : null;
  if (!n) return [];
  const sent = await q1<{ to_number: number; workspace: number }>(sql`SELECT
      (SELECT count(*)::int FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN channels ch ON ch.id = c.channel_id
        WHERE m.workspace_id = ${workspaceId} AND ch.kind = 'whatsapp' AND c.external_id = ${n} AND m.direction = 'out' AND m.template IS NOT NULL
          AND m.author_id IS NULL AND m.created_at > now() - interval '1 day') AS to_number,
      (SELECT count(*)::int FROM bookings WHERE workspace_id = ${workspaceId} AND phone IS NOT NULL AND created_at > now() - interval '1 day') AS workspace`, db);
  if ((sent?.to_number ?? 0) >= BOOKING_WA_PER_NUMBER || (sent?.workspace ?? 0) > BOOKING_WA_PER_WORKSPACE) return [];
  return [phone!];
}

/** The customer's confirmation (or what is new about their booking) with the calendar file; `sequence` > 0 updates the calendar entry. */
export async function confirmationMail(db: Db, o: {
  workspaceId: number; contactId: number | null; to: string; title: string; start: Date; end: Date; durationMinutes: number; tokenHash: string; manage: string | null;
  videoUrl: string | null; place: string; note: string; host: { name: string; email: string } | null; sequence: number;
  /** Moved by the customer, or changed by someone of the team. */
  news?: 'moved' | { by: string; moved: boolean };
}) {
  const w = await wsInfo(o.workspaceId, db, o.contactId);
  const when = whenText(w.lang, o.start, w.tz);
  const place = o.videoUrl ? null : o.place;
  const team = typeof o.news === 'object' ? o.news : null, moved = team ? team.moved : o.news === 'moved';
  await queueMail({
    ...bookingMail({
      to: o.to, replyTo: o.host?.email, subject: ct(w.lang, !o.news ? 'bookEmailSubject' : moved ? 'bookMovedSubject' : 'bookChangedSubject', { title: o.title, when }),
      lines: [
        ...(team ? [ct(w.lang, moved ? 'bookMovedByTeam' : 'bookChangedByTeam', { name: team.by })] : moved ? [ct(w.lang, 'bookMovedLine')] : []),
        ct(w.lang, 'bookEmailWhen', { when, tz: customerZone(w.lang, w.tz), n: o.durationMinutes }), ct(w.lang, 'bookEmailWith', { host: o.host?.name ?? '', company: w.name }),
        ...(place ? [ct(w.lang, 'bookEmailWhere', { place })] : []), ...(o.note ? [o.note] : []),
        ct(w.lang, 'bookEmailCalendar'), ...(o.manage ? [ct(w.lang, 'bookCancelLink', { url: o.manage })] : []),
      ],
      ...(o.videoUrl ? { button: { label: ct(w.lang, 'bookEmailJoin'), url: o.videoUrl } } : {}),
      footer: w.name,
      ics: icsEvent({ uid: icsUid(o.tokenHash), start: o.start, end: o.end, title: `${o.title} — ${w.name}`,
        description: [o.videoUrl, o.manage].filter(Boolean).join('\n'), location: o.videoUrl ?? o.place, sequence: o.sequence }),
    }),
    fromName: await workspaceSender(o.workspaceId, db),
  }, db, { workspaceId: o.workspaceId });
}

/** How many times a customer may move one booking. */
export const MAX_MOVES = 3;
/** One calendar entry per booking: the same UID in every file sent about it. */
const icsUid = (tokenHash: string) => `booking-${tokenHash.slice(0, 16)}@acme-crm`;
/** The customer's link to their booking (null for bookings made before links were kept). */
const manageLinkOf = (b: BookingRow, token?: string) => (token ? manageUrl(token) : b.token_sealed ? manageUrl(openSecret(b.token_sealed)) : null);

export type Actor = { kind: 'customer'; token: string } | { kind: 'team'; ctx: Ctx };

/** What changes about a booking; left out = stays. `place`: the meeting's place was edited. */
export interface BookingChange { start?: Date; minutes?: number; hostId?: number; place?: true }

const lengthOf = (b: BookingRow) => Math.round((new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime()) / 60_000);

/** The booking behind a meeting as long as it isn't over or canceled, locked. */
export const liveBooking = (db: Db, activityId: number) => q1<BookingRow>(sql`SELECT * FROM bookings
  WHERE activity_id = ${activityId} AND status = 'booked' AND ends_at > now() FOR UPDATE`, db);

/** Refuses a time when the person has another meeting or call. Locks the person, so two bookings can't take the same time. */
export async function assertFree(db: Db, b: BookingRow, hostId: number, start: Date, minutes: number) {
  await q(sql`SELECT 1 FROM users WHERE id = ${hostId} FOR UPDATE`, db);
  const end = start.getTime() + minutes * 60_000;
  if ((await busyOf(db, b.workspace_id, hostId, 400, b.activity_id)).some((x) => start.getTime() < x.end && end > x.start)) {
    throw new AppError(409, 'BUSY', 'The person is already busy at that time. Pick another time.', { start: 'Busy then', dueAt: 'Busy then' });
  }
}

/** What an edit of a booked meeting changes for the customer (null: nothing). Refuses what a booking can't have. */
export async function changeByEdit(db: Db, b: BookingRow, placeBefore: string | null,
  edit: { dueAt?: string | null; durationMinutes?: number | null; assigneeId?: number | null; location?: string | null }): Promise<BookingChange | null> {
  if (edit.dueAt === null) throw badRequest('A booked meeting needs a time. To call it off, delete it.', { dueAt: 'Pick a time' });
  if (edit.assigneeId === null) throw badRequest('A booked meeting needs someone the customer meets', { assigneeId: 'Pick a person' });
  const start = edit.dueAt ? new Date(edit.dueAt) : new Date(b.starts_at);
  const minutes = edit.durationMinutes || lengthOf(b);
  const change: BookingChange = {
    ...(start.getTime() !== new Date(b.starts_at).getTime() ? { start } : {}), ...(minutes !== lengthOf(b) ? { minutes } : {}),
    ...(edit.assigneeId && edit.assigneeId !== b.host_id ? { hostId: edit.assigneeId } : {}),
    ...(!b.call_id && edit.location !== undefined && (edit.location ?? '') !== (placeBefore ?? '') ? { place: true } : {}),
  };
  if (change.start && start.getTime() <= Date.now()) throw badRequest('Pick a time in the future', { dueAt: 'Pick a time in the future' });
  const hostId = change.hostId ?? b.host_id;
  if (hostId && (change.start || change.minutes || change.hostId)) await assertFree(db, b, hostId, start, minutes);
  return Object.keys(change).length ? change : null;
}

/**
 * After its meeting was changed: the booking and the video call follow; the people it is with are told (unless they did
 * it themselves), the contact's timeline notes it, and the customer gets the new details and calendar file.
 */
export async function changeBooking(db: Db, b: BookingRow, change: BookingChange, by: Actor) {
  const w = await wsInfo(b.workspace_id, db, b.contact_id);
  const from = new Date(b.starts_at), start = change.start ?? from, minutes = change.minutes ?? lengthOf(b);
  const end = new Date(start.getTime() + minutes * 60_000);
  const hostId = change.hostId ?? b.host_id, moved = !!change.start;
  const seq = (b.ics_sequence ?? 0) + 1;
  await q(sql`UPDATE bookings SET starts_at = ${start}, ends_at = ${end}, host_id = ${hostId}, ics_sequence = ${seq},
    reschedules = reschedules + ${by.kind === 'customer' ? 1 : 0} WHERE id = ${b.id}`, db);
  const call = b.call_id ? await q1<{ guest_token_sealed: string; status: string }>(sql`UPDATE calls SET scheduled_for = ${end} WHERE id = ${b.call_id} RETURNING guest_token_sealed, status`, db) : null;
  const host = hostId ? await q1<{ name: string; email: string }>(sql`SELECT name, email FROM users WHERE id = ${hostId}`, db) : null;
  const place = (b.activity_id && !b.call_id ? (await q1<{ location: string | null }>(sql`SELECT location FROM activities WHERE id = ${b.activity_id}`, db))?.location
    : (await q1<{ location: string }>(sql`SELECT location FROM booking_pages WHERE id = ${b.page_id}`, db))?.location) ?? '';
  if (b.contact_id) {
    const what = {
      title: b.title, ...(moved ? { from: from.toISOString(), to: start.toISOString() } : { start: start.toISOString() }), ...(change.hostId ? { host: change.hostId } : {}),
      ...(change.minutes && !moved ? { minutes } : {}), ...(change.place ? { place } : {}),
    };
    if (by.kind === 'team') await audit(db, by.ctx, 'contact', b.contact_id, moved ? 'booking_moved' : 'booking_changed', { ...what, by: 'team' });
    else await audit(db, systemCtx(b.workspace_id, b.host_id ?? 0), 'contact', b.contact_id, 'booking_moved', what, 'system');
  }
  const tell = async (userId: number | null, title: string) => {
    if (!userId || (by.kind === 'team' && by.ctx.userId === userId)) return;
    await q(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, entity_id)
      VALUES (${b.workspace_id}, ${userId}, 'booking', ${title}, ${`${b.title} · ${moved ? `${whenText('en', from, w.tz)} → ` : ''}${whenText('en', start, w.tz)}`},
        ${b.contact_id ? 'contact' : null}, ${b.contact_id})`, db);
  };
  const who = by.kind === 'team' ? by.ctx.userName : b.name;
  if (change.hostId) {
    await tell(change.hostId, `${who} gave you ${b.name}’s booking`);
    await tell(b.host_id, by.kind === 'team' && by.ctx.userId === change.hostId ? `${who} took over ${b.name}’s booking` : `${who} gave ${b.name}’s booking to ${host?.name ?? 'someone else'}`);
  } else await tell(b.host_id, by.kind === 'team' ? `${who} ${moved ? 'moved' : 'changed'} ${b.name}’s booking` : `${who} moved their booking`);
  const manage = manageLinkOf(b, by.kind === 'customer' ? by.token : undefined);
  // The WhatsApp template says when, not with whom or where.
  if (moved) {
    const pg = b.page_id ? await q1<{ whatsapp: WaTemplateSetting | null }>(sql`SELECT whatsapp FROM booking_pages WHERE id = ${b.page_id}`, db) : null;
    await sendWaTemplate(db, { workspaceId: b.workspace_id, setting: pg?.whatsapp, contactIds: b.contact_id ? [Number(b.contact_id)] : [], onlyPhones: true,
      extraPhones: by.kind === 'team' ? (b.phone ? [b.phone] : []) : await bookingWaPhones(db, b.workspace_id, b.phone),
      values: { name: b.name, title: b.title, when: whenText(templateLanguage(pg?.whatsapp), start, w.tz), link: manage ?? '', company: w.name },
      senderName: by.kind === 'team' ? by.ctx.userName : w.name, authorId: by.kind === 'team' ? by.ctx.userId : null, title: b.name });
  }
  await confirmationMail(db, { workspaceId: b.workspace_id, contactId: b.contact_id, to: b.email, title: b.title, start, end, durationMinutes: minutes, tokenHash: b.token_hash,
    manage, videoUrl: call?.status === 'open' ? guestUrlOf(call) : null, place, note: '', host: host ?? null, sequence: seq,
    news: by.kind === 'customer' ? 'moved' : { by: by.ctx.userName, moved } });
  return { start: start.toISOString(), end: end.toISOString() };
}

/** Moves a booking and its meeting (with its reminder). */
export async function moveBooking(db: Db, b: BookingRow, start: Date, minutes: number, by: Actor) {
  if (b.activity_id) {
    await q(sql`UPDATE activities SET due_at = ${start}, duration_minutes = ${minutes}, reminder_at = ${new Date(start.getTime() - 15 * 60_000)},
      reminded_at = NULL, status = 'open', updated_at = now(), version = version + 1 WHERE id = ${b.activity_id}`, db);
  }
  return changeBooking(db, b, { start, minutes }, by);
}

/**
 * Cancels a booking: its meeting and call too; the host is told (unless they did it), the customer gets a cancellation
 * file by email, and a WhatsApp message if the page has a template for it and it wasn't them who canceled.
 */
export async function cancelBooking(db: Db, b: BookingRow, by: Actor, reason = '') {
  const seq = (b.ics_sequence ?? 0) + 1;
  await q(sql`UPDATE bookings SET status = 'canceled', canceled_by = ${by.kind}, ics_sequence = ${seq} WHERE id = ${b.id}`, db);
  if (b.activity_id) await q(sql`UPDATE activities SET status = 'canceled', updated_at = now() WHERE id = ${b.activity_id} AND status = 'open'`, db);
  if (b.call_id) await q(sql`UPDATE calls SET status = 'ended', ended_at = now() WHERE id = ${b.call_id} AND status = 'open' AND started_at IS NULL`, db);
  const w = await wsInfo(b.workspace_id, db, b.contact_id);
  const what = { title: b.title, start: new Date(b.starts_at).toISOString() };
  if (b.contact_id) {
    if (by.kind === 'team') await audit(db, by.ctx, 'contact', b.contact_id, 'booking_canceled', { ...what, by: 'team', reason: reason || null });
    else await audit(db, systemCtx(b.workspace_id, b.host_id ?? 0), 'contact', b.contact_id, 'booking_canceled', what, 'system');
  }
  if (b.host_id && !(by.kind === 'team' && by.ctx.userId === b.host_id)) {
    const who = by.kind === 'team' ? `${by.ctx.userName} canceled ${b.name}’s booking` : `${b.name} canceled their booking`;
    await q(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, entity_id)
      VALUES (${b.workspace_id}, ${b.host_id}, 'booking', ${who}, ${`${b.title} · ${whenText('en', b.starts_at, w.tz)}`},
        ${b.contact_id ? 'contact' : null}, ${b.contact_id})`, db);
  }
  const when = whenText(w.lang, b.starts_at, w.tz);
  if (by.kind === 'team' && b.page_id && b.phone) {
    const pg = await q1<{ slug: string; whatsapp_cancel: WaTemplateSetting | null }>(sql`SELECT slug, whatsapp_cancel FROM booking_pages WHERE id = ${b.page_id}`, db);
    if (pg) {
      await sendWaTemplate(db, { workspaceId: b.workspace_id, setting: pg.whatsapp_cancel, contactIds: b.contact_id ? [Number(b.contact_id)] : [], onlyPhones: true, extraPhones: [b.phone],
        values: { name: b.name, title: b.title, when: whenText(templateLanguage(pg.whatsapp_cancel), b.starts_at, w.tz), again: `${base()}/book/${pg.slug}`, company: w.name },
        senderName: by.ctx.userName, authorId: by.ctx.userId, title: b.name });
    }
  }
  const host = b.host_id ? await q1<{ email: string }>(sql`SELECT email FROM users WHERE id = ${b.host_id}`, db) : null;
  await queueMail({
    ...bookingMail({
      to: b.email, replyTo: host?.email, subject: ct(w.lang, 'bookCanceledSubject', { title: b.title, when }),
      lines: [by.kind === 'team' ? ct(w.lang, 'bookCanceledByTeam', { name: by.ctx.userName }) : ct(w.lang, 'bookCanceled'), ...(reason ? [reason] : [])],
      footer: w.name,
      ics: icsEvent({ uid: icsUid(b.token_hash), start: new Date(b.starts_at), end: new Date(b.ends_at), title: `${b.title} — ${w.name}`, description: '', location: '', status: 'CANCELLED', sequence: seq }),
    }),
    fromName: await workspaceSender(b.workspace_id, db),
  }, db, { workspaceId: b.workspace_id });
}

