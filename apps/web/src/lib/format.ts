const moneyFmt = new Map<string, Intl.NumberFormat>();

/** Money: whole amounts without cents ($1,250), otherwise always two decimals ($1,250.50 — never $1,250.5). */
export function money(value: string | number | null | undefined, currency = 'USD', opts: { compact?: boolean } = {}): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  const cents = !opts.compact && !Number.isInteger(Math.round(n * 100) / 100);
  const key = `${currency}:${opts.compact ? 'c' : cents ? 'f' : 'w'}`;
  let f = moneyFmt.get(key);
  if (!f) {
    const digits = opts.compact ? { maximumFractionDigits: 1, minimumFractionDigits: 0 } : cents ? { maximumFractionDigits: 2, minimumFractionDigits: 2 } : { maximumFractionDigits: 0, minimumFractionDigits: 0 };
    try {
      f = new Intl.NumberFormat('en-US', { style: 'currency', currency, ...digits, notation: opts.compact ? 'compact' : 'standard' });
    } catch {
      f = new Intl.NumberFormat('en-US', digits);
    }
    moneyFmt.set(key, f);
  }
  return f.format(n);
}

export const number = (v: number | string | null | undefined) => (v === null || v === undefined ? '—' : new Intl.NumberFormat('en-US').format(Number(v)));

export function date(v: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }): string {
  if (!v) return '—';
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', opts);
}

/** For short dates that leave the year out: it is there when it isn't this year. */
const otherYear = (d: Date): Intl.DateTimeFormatOptions => (d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' });

export function dateTime(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...otherYear(d), hour: 'numeric', minute: '2-digit' });
}

export const clockTime = (v: string | Date) => new Date(v).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export function relative(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v).getTime();
  const diff = d - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
  for (const [u, ms] of units) if (abs >= ms) return rtf.format(Math.round(diff / ms), u);
  return 'just now';
}

/** Today on this device, YYYY-MM-DD (not the day it is in London). */
export function localDay(d = new Date()): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** How long ago, for something that lasts: "5 min", "3 h", "2 days". */
export function waited(since: string): string {
  const min = Math.floor((Date.now() - new Date(since).getTime()) / 6e4);
  if (min < 60) return `${Math.max(1, min)} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} days`;
}

export function dueLabel(v: string | null | undefined): { text: string; tone: 'overdue' | 'today' | 'future' | 'none' } {
  if (!v) return { text: 'No date', tone: 'none' };
  const d = new Date(v);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (t < now.getTime()) return { text: t >= startToday ? `Today ${time}` : date(v, { month: 'short', day: 'numeric', ...otherYear(d) }), tone: 'overdue' };
  if (t < startToday + 864e5) return { text: `Today ${time}`, tone: 'today' };
  if (t < startToday + 2 * 864e5) return { text: `Tomorrow ${time}`, tone: 'future' };
  // Another year: the year instead of the weekday, except for the next weeks around New Year.
  if (d.getFullYear() !== now.getFullYear() && t > startToday + 31 * 864e5) return { text: date(v), tone: 'future' };
  return { text: date(v, { weekday: 'short', month: 'short', day: 'numeric' }), tone: 'future' };
}

export const personName = (first?: string | null, last?: string | null) => [first, last].filter(Boolean).join(' ') || 'Unnamed';
/** "1 deal", "3 deals", "2 activities" (pass the plural when it isn't just an s). */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const initials = (name?: string | null) =>
  (name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';

/** Local datetime-input value ⇄ ISO string */
export function toLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
