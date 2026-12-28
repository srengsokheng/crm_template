/**
 * Calendars people keep elsewhere (Google, Outlook, Apple): their secret address is read every 10 minutes and only the
 * busy times are kept, so nobody can book them then. The address is encrypted and never shown again; reading follows
 * the rules of outgoing webhooks (HTTPS, public addresses only, see webhooks.ts) and allows a few redirects.
 */
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { config } from '../config.ts';
import { pool, q, q1, sql, tx, type Db } from '../db/index.ts';
import { NotACalendar, readBusy, type BusyCalendar } from './icsBusy.ts';
import { openSecret } from './secrets.ts';
import { policy, publicLookup } from './webhooks.ts';

const EVERY_MINUTES = 10;
/** Calendars read at the same time, so a few slow ones don't keep the worker busy for long. */
const AT_ONCE = 5;
/** After this many tries in a row that failed (about five hours) its owner is told. */
const TELL_AFTER = 6;
/** How far ahead busy times are kept: meetings can be moved up to 400 days ahead. */
const DAYS_AHEAD = 401;
export const limits = { bytes: 10 * 1024 * 1024, totalMs: 20_000 };

/** A problem its owner can read and act on. */
export class CalendarProblem extends Error {}

/** The address to read, from what people paste: webcal:// (Apple) is https://. Explains the usual mix-ups. */
export function calendarUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw.trim().replace(/^webcals?:/i, 'https:')); } catch { throw new CalendarProblem('Paste the whole address, starting with https:// or webcal://'); }
  if (url.protocol !== 'https:' && !(policy.allowHttp && url.protocol === 'http:')) throw new CalendarProblem('The address must start with https:// or webcal://');
  if (url.username || url.password) throw new CalendarProblem('The address can’t contain a user name or password');
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw new CalendarProblem('The address needs a name, not an IP address');
  if (url.hostname === 'calendar.google.com' && !url.pathname.startsWith('/calendar/ical/')) {
    throw new CalendarProblem('This is a Google Calendar page. Copy the “Secret address in iCal format” from the calendar’s settings instead.');
  }
  if (url.host === new URL(config.appUrl).host && url.pathname.startsWith('/api/v1/public/calendar/')) {
    throw new CalendarProblem('This is your own CRM calendar. Your CRM meetings already block booking times.');
  }
  url.hash = '';
  return url;
}

async function download(first: URL): Promise<string> {
  const signal = AbortSignal.timeout(limits.totalMs);
  let url = first;
  for (let hop = 0; hop < 4; hop++) {
    const lookup = await publicLookup(url.hostname).catch(() => { throw new CalendarProblem(`Can’t find ${url.hostname} on the internet`); });
    const got = await new Promise<{ status: number; location?: string; text: string }>((resolve, reject) => {
      const req = (url.protocol === 'https:' ? https : http).request({
        protocol: url.protocol, hostname: url.hostname, port: url.port || undefined, path: `${url.pathname}${url.search}`, servername: url.hostname, lookup, signal,
        headers: { accept: 'text/calendar, text/plain;q=0.5', 'accept-encoding': 'identity', 'user-agent': 'AcmeCRM-Calendar/1' }, timeout: policy.timeoutMs,
      }, (res) => {
        const status = res.statusCode ?? 0, parts: Buffer[] = [];
        let size = 0;
        if (status !== 200) { res.destroy(); resolve({ status, location: res.headers.location, text: '' }); return; }
        res.on('data', (b: Buffer) => {
          size += b.length; parts.push(b);
          if (size > limits.bytes) { reject(new CalendarProblem(`This calendar is too big to read (over ${Math.round(limits.bytes / 1048576)} MB)`)); req.destroy(); }
        });
        res.on('end', () => resolve({ status, text: Buffer.concat(parts).toString('utf8') }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
      req.on('error', reject);
      req.end();
    }).catch((e: Error) => {
      if (e instanceof CalendarProblem) throw e;
      throw new CalendarProblem(signal.aborted || e.name === 'TimeoutError' ? `${url.hostname} took too long to answer` : `Could not reach ${url.hostname}`);
    });
    if (got.status === 200) return got.text;
    if (got.status >= 300 && got.status < 400 && got.location) { url = calendarUrl(new URL(got.location, url).href); continue; }
    if ([401, 403, 404, 410].includes(got.status)) throw new CalendarProblem('The calendar isn’t there, or this address may no longer read it. Copy the secret address again.');
    throw new CalendarProblem(`${url.hostname} answered with an error (${got.status})`);
  }
  throw new CalendarProblem('The address leads from one page to the next without a calendar');
}

/** Reads a calendar and returns when this person is busy, from yesterday on. Throws a CalendarProblem. */
export async function readCalendar(url: URL, workspaceId: number, userId: number, db: Db = pool): Promise<BusyCalendar> {
  const text = await download(url);
  const u = (await q1<{ email: string; tz: string }>(sql`SELECT u.email, coalesce(u.timezone, w.timezone) AS tz FROM users u, workspaces w WHERE u.id = ${userId} AND w.id = ${workspaceId}`, db))!;
  const host = new URL(config.appUrl).host, now = Date.now();
  try {
    return readBusy(text, {
      from: now - 864e5, until: now + DAYS_AHEAD * 864e5, tz: u.tz, me: [u.email],
      // CRM meetings someone copied to that calendar: they already count here, also after they are moved.
      own: (uid) => /^booking-\w+@acme-crm$/.test(uid) || (/^activity-\d+@/.test(uid) && uid.endsWith(`@${host}`)),
    });
  } catch (e) {
    if (e instanceof NotACalendar) throw new CalendarProblem('There is no calendar at this address. Copy the address that ends in .ics.');
    throw e;
  }
}

/** Busy times as PostgreSQL ranges. */
export const ranges = (c: BusyCalendar) => `{${c.busy.map((b) => `[${new Date(b.start).toISOString()},${new Date(b.end).toISOString()})`).join(',')}}`;

interface Due { id: number; workspace_id: number; user_id: number; name: string; url_sealed: string }

/** Reads one calendar again and keeps the result, or why it failed (the busy times known so far stay). */
export async function refreshCalendar(c: Due): Promise<boolean> {
  try {
    let url: URL;
    try { url = calendarUrl(openSecret(c.url_sealed)); } catch { throw new CalendarProblem('The address can’t be read any more. Remove this calendar and add it again.'); }
    const cal = await readCalendar(url, c.workspace_id, c.user_id);
    await q(sql`UPDATE outside_calendars SET busy = ${ranges(cal)}::tstzmultirange, skipped = ${cal.skipped}, error = NULL, failures = 0, checked_at = now(), read_at = now(),
      next_check_at = now() + make_interval(mins => ${EVERY_MINUTES}) WHERE id = ${c.id}`);
    return true;
  } catch (e) {
    const problem = e instanceof CalendarProblem ? e.message : 'Something in this calendar can’t be read';
    await tx(async (db) => {
      const r = await q1<{ failures: number }>(sql`UPDATE outside_calendars SET error = ${problem}, failures = failures + 1, checked_at = now(),
        next_check_at = now() + make_interval(mins => least(360, ${EVERY_MINUTES} * power(2, least(failures, 10))::int)) WHERE id = ${c.id} RETURNING failures`, db);
      if (r?.failures === TELL_AFTER) {
        await q(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type)
          VALUES (${c.workspace_id}, ${c.user_id}, 'calendar', ${`We can’t read your calendar “${c.name}”`}, ${`${problem.replace(/\.$/, '')}. New appointments there don’t block booking times.`}, 'account')`, db);
      }
    });
    if (!(e instanceof CalendarProblem)) throw e;
    return false;
  }
}

/** Reads the calendars that are due, a few at a time. Those of people without access are left alone. */
export async function refreshOutsideCalendars(): Promise<number> {
  const due = await q<Due>(sql`UPDATE outside_calendars SET next_check_at = now() + make_interval(mins => ${EVERY_MINUTES}) WHERE id IN (
      SELECT c.id FROM outside_calendars c JOIN memberships m ON m.workspace_id = c.workspace_id AND m.user_id = c.user_id AND m.status = 'active'
      WHERE c.next_check_at <= now() ORDER BY c.next_check_at LIMIT ${AT_ONCE} FOR UPDATE OF c SKIP LOCKED)
    RETURNING id, workspace_id, user_id, name, url_sealed`);
  const done = await Promise.allSettled(due.map(refreshCalendar));
  const bug = done.find((r) => r.status === 'rejected');
  if (bug) throw bug.reason;
  return done.filter((r) => r.status === 'fulfilled' && r.value).length;
}
