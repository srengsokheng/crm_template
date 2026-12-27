/**
 * Reads a calendar file (iCalendar, RFC 5545) for one thing: when its owner is busy. Handles what Google, Outlook and
 * Apple write: repeating events with changed or canceled dates, all-day events, time zones by name or described in the
 * file (Outlook), and events that don't count: free, canceled, declined. What an event is about isn't returned.
 */
import { isValidTimeZone, local } from '@crm/shared';

export interface Busy { start: number; end: number }
export interface BusyOptions {
  from: number; until: number;
  /** For events without a time zone, when the calendar doesn't say its own. */
  tz: string;
  /** The owner's email addresses: invitations they declined don't count. */
  me: string[];
  /** Events that are ours (a CRM meeting copied to the outside calendar). */
  own?: (uid: string) => boolean;
}
export interface BusyCalendar { name: string | null; busy: Busy[]; /** Events whose way of repeating isn't understood. */ skipped: number }
export class NotACalendar extends Error {}

/** The most busy times kept (after joining those that touch); the soonest win. */
const MOST = 5000;
/** The most steps spent on repeating events, so that no file keeps the server busy. */
const STEPS = 500_000;
const DAY = 864e5, CENTURY = 36_525 * DAY;

// ── Time zones. "Wall" is what the clock there shows, as if it were UTC. ──
interface Zone { toUtc(wall: number): number }
const UTC: Zone = { toUtc: (w) => w };

/** A zone the system knows. The offset is looked up once a day, except on the days it changes. */
function namedZone(tz: string): Zone {
  const seen = new Map<number, number>();
  const exact = (t: number) => { const l = local(t, tz); return Date.UTC(l.y, l.m - 1, l.d, l.h, l.mi, l.s) - Math.floor(t / 1000) * 1000; };
  const midnight = (day: number) => { let o = seen.get(day); if (o === undefined) seen.set(day, o = exact(day * DAY)); return o; };
  const offset = (t: number) => { const day = Math.floor(t / DAY), o = midnight(day); return o === midnight(day + 1) ? o : exact(t); };
  // A time that comes twice (the clock goes back) means the first; one that is skipped counts as before the change.
  return { toUtc: (w) => {
    const before = offset(w - DAY), after = offset(w + DAY);
    return before === after || offset(w - before) === before || offset(w - after) !== after ? w - before : w - after;
  } };
}

interface Observance { start: number; from: number; to: number; rule: Rule | null }
/** A zone described in the file: summer and winter time, each with the rule for when it begins. */
function describedZone(parts: Observance[]): Zone {
  const byStart = [...parts].sort((a, b) => a.start - b.start), yearOf = (wall: number) => new Date(wall).getUTCFullYear();
  const years = new Map<number, { at: number; to: number }[]>();
  /** The clock changes of a year (no real zone has more than a few; the limit is for strange files). */
  const changes = (y: number) => {
    let c = years.get(y);
    if (!c) {
      c = parts.flatMap((o) => {
        const day = dayOf(o.start), time = o.start - day * DAY;
        const ruled = o.rule?.freq === 'YEARLY' && y >= yearOf(o.start) ? yearDays(o.rule, y, dateOf(day)).map((d) => d * DAY + time).filter((t) => t > o.start && !ended(o.rule!, t, (x) => x - o.from)) : [];
        return [...(yearOf(o.start) === y ? [o.start] : []), ...ruled].slice(0, 10).map((at) => ({ at, to: o.to }));
      }).sort((a, b) => a.at - b.at).slice(0, 20);
      years.set(y, c);
    }
    return c;
  };
  return { toUtc: (w) => {
    const y = yearOf(w), last = changes(y).findLast((c) => c.at <= w) ?? changes(y - 1).at(-1);
    return w - (last?.to ?? byStart.findLast((o) => o.start <= w)?.to ?? byStart[0].from);
  } };
}

// ── Repeating ──
interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'; interval: number; count: number; until: string;
  /** Weekdays (0 = Monday), with which one of the month or year (0: every, -1: the last). */
  byDay: { n: number; wd: number }[]; byMonthDay: number[]; byMonth: number[]; byYearDay: number[]; bySetPos: number[]; weekStart: number;
}
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const KNOWN = ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYYEARDAY', 'BYSETPOS', 'WKST'];

/** Null when the rule has something we don't know: better no guess. */
function parseRule(text: string): Rule | null {
  const p = Object.fromEntries(text.toUpperCase().split(';').filter(Boolean).map((x) => x.split('=', 2) as [string, string]));
  if (Object.keys(p).some((k) => !KNOWN.includes(k)) || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(p.FREQ)) return null;
  const nums = (v?: string) => (v ? v.split(',').map(Number) : []);
  const byDay = (p.BYDAY ? p.BYDAY.split(',') : []).map((d) => { const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(d); return m ? { n: Number(m[1] ?? 0), wd: WEEKDAYS.indexOf(m[2]) } : null; });
  const r = { freq: p.FREQ as Rule['freq'], interval: Number(p.INTERVAL ?? 1), count: Number(p.COUNT ?? 0), until: p.UNTIL ?? '', byDay: byDay as Rule['byDay'],
    byMonthDay: nums(p.BYMONTHDAY), byMonth: nums(p.BYMONTH), byYearDay: nums(p.BYYEARDAY), bySetPos: nums(p.BYSETPOS), weekStart: Math.max(0, WEEKDAYS.indexOf(p.WKST ?? 'MO')) };
  const whole = [r.interval, r.count, ...r.byMonthDay, ...r.byMonth, ...r.byYearDay, ...r.bySetPos];
  return byDay.includes(null) || r.interval < 1 || r.count < 0 || !whole.every((n) => Number.isSafeInteger(n) && Math.abs(n) < 1e6) || (r.until && !dateParts(r.until))
    || (r.freq === 'DAILY' && r.byMonthDay.some((d) => d < 0)) ? null : r;
}

interface Ymd { y: number; m: number; d: number }
const dayOf = (wall: number) => Math.floor(wall / DAY);
const dayNo = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY;
const dateOf = (day: number): Ymd => { const x = new Date(day * DAY); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
const weekday = (day: number) => (((day + 3) % 7) + 7) % 7;

/** The days a rule names in a month: by date, by weekday, or the day it started on. */
function monthDays(r: Rule, y: number, m: number, startDay: number): number[] {
  const first = dayNo(y, m, 1), n = dayNo(y, m + 1, 1) - first;
  if (r.byMonthDay.length) {
    const days = r.byMonthDay.map((d) => (d > 0 ? d : n + 1 + d)).filter((d) => d >= 1 && d <= n).map((d) => first + d - 1);
    return r.byDay.length ? days.filter((d) => r.byDay.some((b) => b.wd === weekday(d))) : days;
  }
  return r.byDay.length ? nth(r.byDay, first, n) : startDay <= n ? [first + startDay - 1] : [];
}
/** "Every Tuesday", "the second Tuesday", "the last Friday" among `n` days from `first`. */
const nth = (byDay: Rule['byDay'], first: number, n: number) => byDay.flatMap((b) => {
  const all: number[] = [];
  for (let d = first + ((b.wd - weekday(first) + 7) % 7); d < first + n; d += 7) all.push(d);
  return b.n === 0 ? all : all.slice(b.n > 0 ? b.n - 1 : b.n, b.n > 0 ? b.n : b.n + 1 || undefined);
});
function yearDays(r: Rule, y: number, start: Ymd): number[] {
  const first = dayNo(y, 1, 1), n = dayNo(y + 1, 1, 1) - first;
  if (r.byYearDay.length) return r.byYearDay.map((d) => (d > 0 ? first + d - 1 : first + n + d)).filter((d) => d >= first && d < first + n);
  if (r.byDay.length && !r.byMonth.length && !r.byMonthDay.length) return nth(r.byDay, first, n);
  const months = r.byMonth.length ? r.byMonth : r.byMonthDay.length ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [start.m];
  return months.flatMap((m) => monthDays(r, y, m, start.d));
}

/** The days of the rule's `i`th day, week, month or year, and its first day. */
function period(r: Rule, startDay: number, start: Ymd, i: number): { first: number; days: number[] } {
  let first: number, days: number[];
  if (r.freq === 'DAILY') {
    first = startDay + i * r.interval;
    const { d } = dateOf(first);
    days = [first].filter((x) => (!r.byDay.length || r.byDay.some((b) => b.wd === weekday(x))) && (!r.byMonthDay.length || r.byMonthDay.includes(d)));
  } else if (r.freq === 'WEEKLY') {
    first = startDay - ((weekday(startDay) - r.weekStart + 7) % 7) + i * r.interval * 7;
    days = (r.byDay.length ? r.byDay.map((b) => b.wd) : [weekday(startDay)]).map((wd) => first + ((wd - r.weekStart + 7) % 7));
  } else if (r.freq === 'MONTHLY') {
    const at = start.y * 12 + start.m - 1 + i * r.interval;
    first = dayNo(Math.floor(at / 12), (at % 12) + 1, 1);
    days = monthDays(r, Math.floor(at / 12), (at % 12) + 1, start.d);
  } else {
    first = dayNo(start.y + i * r.interval, 1, 1);
    days = yearDays(r, start.y + i * r.interval, start);
  }
  if (r.byMonth.length) days = days.filter((d) => r.byMonth.includes(dateOf(d).m));
  days = [...new Set(days)].sort((a, b) => a - b);
  if (r.bySetPos.length) days = days.filter((_, k) => r.bySetPos.includes(k + 1) || r.bySetPos.includes(k - days.length));
  return { first, days };
}
/** Whether the rule's UNTIL lies before this one. */
function ended(r: Rule, wall: number, toUtc: (wall: number) => number): boolean {
  if (!r.until) return false;
  const u = dateParts(r.until)!;
  return !u.time ? dayOf(wall) > dayOf(u.wall) : (u.utc ? toUtc(wall) : wall) > u.wall;
}
/** Every time (wall) the rule gives from `from` on, until `until`. Null when it takes too many steps. */
function repeat(r: Rule, start: number, from: number, until: number, zone: Zone, budget: { left: number }): number[] | null {
  const startDay = dayOf(start), time = start - startDay * DAY, date = dateOf(startDay), out: number[] = [];
  const longest = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[r.freq] * r.interval;
  // Counting has to begin at the beginning; otherwise skip what is long past.
  let n = 0;
  for (let i = r.count ? 0 : Math.max(0, Math.floor((dayOf(from) - startDay) / longest) - 1); ; i++) {
    const p = period(r, startDay, date, i);
    budget.left -= 1 + p.days.length;
    if (budget.left < 0) return null;
    if (p.first > dayOf(until)) return out;
    for (const d of p.days) {
      if (d < startDay) continue;
      const wall = d * DAY + time;
      if ((r.count && ++n > r.count) || ended(r, wall, zone.toUtc)) return out;
      if (wall >= from && wall <= until) out.push(wall);
    }
  }
}

// ── The file ──
interface Prop { name: string; params: Record<string, string>; value: string }
const LINE = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):([^]*)$/;
function parseLine(line: string): Prop | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[2].matchAll(/;([A-Za-z0-9-]+)=("[^"]*"|[^";:,]*)/g)) params[p[1].toUpperCase()] = p[2].replace(/^"|"$/g, '');
  return { name: m[1].toUpperCase(), params, value: m[3] };
}
function dateParts(v: string): { wall: number; time: boolean; utc: boolean } | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/i.exec(v.trim());
  return m ? { wall: Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)), time: m[4] !== undefined, utc: !!m[7] } : null;
}
/** "P1DT2H30M" in milliseconds. */
function duration(v: string): number | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v.trim());
  return m ? (+(m[1] ?? 0) * 7 + +(m[2] ?? 0)) * DAY + +(m[3] ?? 0) * 36e5 + +(m[4] ?? 0) * 6e4 + +(m[5] ?? 0) * 1000 : null;
}
/** "+0700" in milliseconds. */
function utcOffset(v?: string): number | null {
  const m = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(v?.trim() ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 36e5 + +m[3] * 6e4 + +(m[4] ?? 0) * 1000) : null;
}
const KEEP = ['UID', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID', 'STATUS', 'TRANSP', 'X-MICROSOFT-CDO-BUSYSTATUS', 'ATTENDEE', 'TZID', 'TZOFFSETFROM', 'TZOFFSETTO'];

export function readBusy(text: string, o: BusyOptions): BusyCalendar {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) throw new NotACalendar('Not a calendar file');
  const events: Prop[][] = [], described = new Map<string, Zone>();
  let name: string | null = null, calendarZone = '';
  // One pass: events and time zones, without what is nested in them (alarms have a DURATION of their own).
  const open: { kind: string; props: Prop[]; parts: Observance[] }[] = [];
  for (const line of text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    const at = line.search(/[;:]/);
    if (at < 0) continue;
    const key = line.slice(0, at).toUpperCase(), top = open.at(-1);
    if (key === 'BEGIN') { open.push({ kind: line.slice(at + 1).trim().toUpperCase(), props: [], parts: [] }); continue; }
    if (key === 'END') {
      const done = open.pop();
      const get = (k: string) => done?.props.find((p) => p.name === k);
      if (done?.kind === 'VEVENT') events.push(done.props);
      else if (done?.kind === 'STANDARD' || done?.kind === 'DAYLIGHT') {
        const start = dateParts(get('DTSTART')?.value ?? ''), from = utcOffset(get('TZOFFSETFROM')?.value), to = utcOffset(get('TZOFFSETTO')?.value);
        if (start && from !== null && to !== null) open.at(-1)?.parts.push({ start: start.wall, from, to, rule: get('RRULE') ? parseRule(get('RRULE')!.value) : null });
      } else if (done?.kind === 'VTIMEZONE' && done.parts.length && get('TZID')) described.set(get('TZID')!.value.trim(), describedZone(done.parts));
      continue;
    }
    if (top?.kind === 'VCALENDAR') {
      if (key === 'X-WR-CALNAME') name = line.slice(at + 1).replace(/\\n/gi, ' ').replace(/\\(.)/g, '$1').trim().slice(0, 100) || null;
      if (key === 'X-WR-TIMEZONE') calendarZone = line.slice(at + 1).trim();
    } else if (KEEP.includes(key)) { const p = parseLine(line); if (p) top?.props.push(p); }
  }

  const zones = new Map<string, Zone>();
  const home = isValidTimeZone(calendarZone) && calendarZone ? calendarZone : o.tz;
  const zoneOf = (tzid?: string): Zone => {
    const id = tzid?.trim() || home;
    let z = zones.get(id);
    if (!z) {
      const known = [id, id.split('/').slice(-2).join('/')].find((x) => x.includes('/') && isValidTimeZone(x)); // also "/mozilla.org/20050126_1/Europe/Paris"
      zones.set(id, z = known ? namedZone(known) : described.get(id) ?? (isValidTimeZone(id) ? namedZone(id) : zoneOf(home === id ? 'UTC' : home)));
    }
    return z;
  };
  /** A moment, or a whole day. */
  const moment = (p: Prop, v = p.value) => {
    const d = dateParts(v);
    if (!d) return null;
    const zone = d.utc ? UTC : zoneOf(d.time ? p.params.TZID : undefined);
    return { wall: d.wall, allDay: !d.time, zone, utc: zone.toUtc(d.wall) };
  };

  const me = [...o.me, ...(name && /^\S+@\S+$/.test(name) ? [name] : [])].map((e) => e.toLowerCase());
  const uidOf = (e: Prop[]) => e.find((p) => p.name === 'UID')?.value.trim() ?? '';
  // Dates of a repeating event that were changed or canceled one by one stand on their own.
  const changed = new Map<string, Set<number>>();
  for (const e of events) {
    const r = e.find((p) => p.name === 'RECURRENCE-ID'), at = r && moment(r);
    if (at) changed.set(uidOf(e), (changed.get(uidOf(e)) ?? new Set()).add(at.utc));
  }

  const budget = { left: STEPS }, found: Busy[] = [];
  let skipped = 0;
  for (const e of events) {
    const get = (k: string) => e.find((p) => p.name === k);
    const value = (k: string) => get(k)?.value.trim().toUpperCase();
    if (value('STATUS') === 'CANCELLED' || value('TRANSP') === 'TRANSPARENT' || ['FREE', 'WORKINGELSEWHERE'].includes(value('X-MICROSOFT-CDO-BUSYSTATUS') ?? '') || o.own?.(uidOf(e))) continue;
    if (e.some((p) => p.name === 'ATTENDEE' && p.params.PARTSTAT?.toUpperCase() === 'DECLINED' && me.includes(p.value.trim().replace(/^mailto:/i, '').toLowerCase()))) continue;
    const start = get('DTSTART') && moment(get('DTSTART')!);
    if (!start) continue;
    const end = get('DTEND') && moment(get('DTEND')!), lasts = get('DURATION') ? duration(get('DURATION')!.value) : null;
    // A whole day follows the clock there (23 or 25 hours when it changes); a meeting lasts as long as it lasts.
    const length = end ? (start.allDay ? end.wall - start.wall : end.utc - start.utc) : lasts ?? (start.allDay ? DAY : 0);
    if (!(length > 0 && length < CENTURY)) continue;
    const add = (wall: number, zone = start.zone) => {
      const from = zone.toUtc(wall), to = start.allDay ? zone.toUtc(wall + length) : from + length;
      if (to > o.from && from < o.until) found.push({ start: Math.max(from, o.from), end: Math.min(to, o.until) });
    };
    const text = get('RRULE')?.value;
    if (get('RECURRENCE-ID') || (!text && !get('RDATE'))) { add(start.wall); continue; }
    const out = new Set<number>(changed.get(uidOf(e)));
    for (const p of e) if (p.name === 'EXDATE') for (const v of p.value.split(',')) { const x = moment(p, v); if (x) out.add(x.utc); }
    const rule = text ? parseRule(text) : null;
    const times = rule ? repeat(rule, start.wall, o.from - length - DAY, o.until + DAY, start.zone, budget) : [];
    if ((text && !rule) || !times) skipped++;
    // The first date counts, also when the rule doesn't name it (but a series that ended before it began has none).
    const first = rule && ended(rule, start.wall, start.zone.toUtc) ? [] : [start.wall];
    for (const wall of new Set([...first, ...times ?? []])) if (!out.has(start.zone.toUtc(wall))) add(wall);
    for (const p of e) if (p.name === 'RDATE') for (const v of p.value.split(',')) { const x = moment(p, v.split('/')[0]); if (x && !out.has(x.utc)) add(x.wall, x.zone); }
  }

  // Joined where they overlap or touch: fewer rows, and nobody can tell one meeting from two.
  const busy: Busy[] = [];
  for (const b of found.sort((a, z) => a.start - z.start)) {
    const last = busy.at(-1);
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end); else busy.push({ ...b });
  }
  return { name, busy: busy.slice(0, MOST), skipped };
}
