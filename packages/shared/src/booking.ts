/**
 * Online booking: free times of a booking page. Times are offered in the workspace's time zone, every `step` minutes
 * within the page's hours, at least `minNoticeHours` from now, up to `daysAhead` days ahead, and never overlapping
 * the host's busy times (meetings and calls in the CRM, other bookings).
 */
import { local, utcOf, type WorkingHours } from './businessHours.ts';

export interface SlotInput {
  hours: WorkingHours; duration: number; tz: string; now: Date; minNoticeHours: number; daysAhead: number;
  /** Busy intervals in epoch ms. */
  busy: { start: number; end: number }[];
}
export interface SlotDay { date: string; slots: string[] }

const hm = (s: string) => s.split(':').map(Number) as [number, number];
/** Slot spacing: the meeting length up to 30 minutes, then every half hour. */
export const slotStep = (duration: number) => Math.min(duration, 30);

export function bookingSlots(o: SlotInput): SlotDay[] {
  const out: SlotDay[] = [];
  const earliest = o.now.getTime() + o.minNoticeHours * 3_600_000;
  const [sh, sm] = hm(o.hours.start);
  const [eh, em] = hm(o.hours.end);
  const step = slotStep(o.duration) * 60_000;
  const len = o.duration * 60_000;
  const today = local(o.now.getTime(), o.tz);
  for (let i = 0; i <= o.daysAhead; i++) {
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    const wd = ((day.getUTCDay() + 6) % 7) + 1;
    if (!o.hours.days.includes(wd)) continue;
    const open = utcOf(y, m, d, sh, sm, o.tz);
    const close = utcOf(y, m, d, eh, em, o.tz);
    const slots: string[] = [];
    for (let t = open; t + len <= close; t += step) {
      if (t < earliest) continue;
      if (o.busy.some((b) => t < b.end && t + len > b.start)) continue;
      slots.push(new Date(t).toISOString());
    }
    if (slots.length) out.push({ date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, slots });
  }
  return out;
}

/** Wall-clock "HH:MM" of an instant in a time zone. */
export function timeIn(iso: string | Date, tz: string): string {
  const l = local(new Date(iso).getTime(), tz);
  return `${String(l.h).padStart(2, '0')}:${String(l.mi).padStart(2, '0')}`;
}
/** Local date "YYYY-MM-DD" of an instant in a time zone. */
export function dateIn(iso: string | Date, tz: string): string {
  const l = local(new Date(iso).getTime(), tz);
  return `${l.y}-${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;
}

export interface IcsEvent {
  uid: string; start: Date; end: Date; title: string; description: string; location: string;
  /** When it last changed (now, if left out). */
  changed?: Date;
  /** Doesn't make the person busy at that time. */
  free?: boolean;
}
const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// eslint-disable-next-line no-control-regex
const icsText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
/** Lines may be 75 bytes long; the rest goes on the next line, after a space. Never cuts a letter in two. */
function icsFold(line: string): string {
  let out = '', size = 0;
  for (const ch of line) {
    const c = ch.codePointAt(0)!, bytes = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (size + bytes > 75) { out += '\r\n '; size = 1; }
    out += ch; size += bytes;
  }
  return out;
}
const icsFile = (head: string[], events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...head, ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].map(icsFold).join('\r\n');
const icsFields = (e: IcsEvent) => [`DTSTAMP:${icsTime(e.changed ?? new Date())}`, `DTSTART:${icsTime(e.start)}`, `DTEND:${icsTime(e.end)}`, `SUMMARY:${icsText(e.title)}`,
  `DESCRIPTION:${icsText(e.description)}`, `LOCATION:${icsText(e.location)}`];

/** A calendar file (.ics) for one booked meeting. */
export const icsEvent = (o: IcsEvent & { status?: 'CONFIRMED' | 'CANCELLED'; sequence?: number }) => icsFile(
  ['PRODID:-//Acme CRM//Booking//EN', `METHOD:${o.status === 'CANCELLED' ? 'CANCEL' : 'PUBLISH'}`],
  [[`UID:${o.uid}`, `SEQUENCE:${o.sequence ?? 0}`, ...icsFields(o), `STATUS:${o.status ?? 'CONFIRMED'}`]]);

/** A whole calendar that apps read again and again (they are asked to do so every hour; most take longer). */
export const icsCalendar = (name: string, events: IcsEvent[]) => icsFile(
  ['PRODID:-//Acme CRM//Calendar//EN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'],
  events.map((e) => [`UID:${e.uid}`, ...icsFields(e), `TRANSP:${e.free ? 'TRANSPARENT' : 'OPAQUE'}`]));
