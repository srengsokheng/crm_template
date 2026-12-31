/** Reads what history and the audit log keep about a change: which field, what it was, and what it is now. */
import { useMemo } from 'react';
import { date, dateTime, money, plural } from '../../lib/format.ts';
import { useMeta } from '../../lib/hooks.ts';
import type { FieldDef } from '../../lib/types.ts';
import { customDisplay, languageLabel } from './form.tsx';

const RECORDS = ['deal', 'lead', 'contact', 'company', 'product'];
/** What an entry is about, for the audit log. */
export const THING: Record<string, string> = {
  deal: 'Deal', lead: 'Lead', contact: 'Contact', company: 'Company', product: 'Product', activity: 'Activity', conversation: 'Chat', broadcast: 'Broadcast', import: 'Import', export: 'Export',
  workspace: 'Workspace', pipeline: 'Pipeline', stage: 'Stage', field: 'Custom field', list_choice: 'List choice', product_category: 'Product category', user: 'User', role: 'Role', team: 'Team',
  automation_rule: 'Automation rule', exchange_rate: 'Exchange rate', sales_target: 'Sales targets', booking_page: 'Booking page', channel: 'Channel', saved_reply: 'Saved reply',
};
export const FIELD_LABELS: Record<string, string> = {
  first_name: 'First name', last_name: 'Last name', job_title: 'Job title', owner_id: 'Owner', amount: 'Amount', title: 'Name', name: 'Name',
  expected_close_date: 'Expected close', probability: 'Probability', company_id: 'Company', company_name: 'Company name', source_id: 'Source',
  type_id: 'Type', industry_id: 'Industry', size_id: 'Size', description: 'Description', visibility: 'Visibility', custom: 'Custom fields',
  methods: 'Phone, email and links', contacts: 'Contacts', amount_mode: 'Amount is', lineItems: 'Products', primary_company_id: 'Company',
  deal_type_id: 'Deal type', address: 'Address', annual_revenue: 'Annual revenue', birthday: 'Birthday', currency: 'Currency', source_details: 'Source details', language: 'Language',
  sku: 'SKU', category_id: 'Category', unit_price: 'Price', unit: 'Unit', tax_rate: 'Tax', tax_included: 'Tax is in the price', is_active: 'In use', cost: 'Cost',
};

export interface Names {
  user: (id: number) => string; choice: (id: number) => string | undefined; category: (id: number) => string | undefined; pipeline: (id: number) => string | undefined;
  field: (entity: string, key: string) => FieldDef | undefined;
}
export function useNames(): Names {
  const { data: meta } = useMeta();
  return useMemo(() => ({
    user: (id) => meta?.users.find((u) => u.id === id)?.name ?? 'Unknown',
    choice: (id) => meta?.dictionaries.find((x) => x.id === id)?.label,
    category: (id) => meta?.productCategories.find((x) => x.id === id)?.name,
    pipeline: (id) => meta?.pipelines.find((x) => x.id === id)?.name,
    field: (entity, key) => meta?.fields.find((f) => f.entityType === entity && f.key === key),
  }), [meta]);
}

/** `from` null: not known (entries from before old values were kept). '' means empty. */
export interface Change { label: string; from: string | null; to: string }
type Event = Record<string, any>;

function said(key: string, v: unknown, d: Event, n: Names): string {
  if (v === null || v === undefined || v === '') return '';
  const id = Number(v);
  switch (key) {
    case 'owner_id': return n.user(id);
    case 'source_id': case 'type_id': case 'industry_id': case 'size_id': case 'deal_type_id': return n.choice(id) ?? 'a deleted choice';
    case 'category_id': return n.category(id) ?? 'a deleted category';
    case 'company_id': case 'primary_company_id': return d.names?.company?.[id] ?? 'a company you can’t open';
    case 'contacts': return (v as number[]).map((c) => d.names?.contact?.[c] ?? 'someone you can’t open').join(', ');
    case 'methods': return (v as string[]).join(', ');
    case 'amount': case 'annual_revenue': case 'unit_price': case 'cost': return d.changes._currency ? money(String(v), d.changes._currency) : id.toLocaleString('en-US', { maximumFractionDigits: 2 });
    case 'amount_mode': return v === 'auto' ? 'added up from the products' : 'typed in';
    case 'lineItems': return typeof v === 'number' ? plural(v, 'product') : '';
    case 'probability': case 'tax_rate': return `${Number(v)}%`;
    case 'expected_close_date': case 'birthday': return date(String(v).slice(0, 10));
    case 'language': return languageLabel(String(v)) ?? '';
    case 'visibility': return v === 'private' ? 'Private' : 'Shared';
    default: return typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

export function readChanges(d: Event, n: Names): Change[] {
  const record = RECORDS.includes(d.entityType);
  const custom = (key: string, a: unknown, b: unknown): Change => {
    const def = n.field(d.entityType, key);
    const show = (v: unknown) => { const t = def ? customDisplay(def, v, n.user) : v == null ? '' : String(v); return t === '—' ? '' : t; };
    return { label: def?.label ?? key.replace(/_/g, ' '), from: show(a), to: show(b) };
  };
  const order = (d.changes?._order ?? []) as string[];
  return Object.entries((d.changes ?? {}) as Record<string, unknown>).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).flatMap(([k, v]): Change[] => {
    if (k.startsWith('_')) return [];
    const pair = Array.isArray(v) && v.length === 2 ? v as [unknown, unknown] : null;
    if (!record) return [pair ? { label: k, from: pair[0] == null ? '' : String(pair[0]), to: pair[1] == null ? '' : String(pair[1]) } : { label: k, from: null, to: v == null ? '' : String(v) }];
    if (!pair) return [];
    if (k === 'custom') {
      const [a, b] = pair.map((x) => (x ?? {}) as Record<string, unknown>);
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null)).map((key) => custom(key, a[key], b[key]));
    }
    if (k.startsWith('custom.')) return [custom(k.slice(7), pair[0], pair[1])];
    const key = k === 'lineItems' ? k : k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`); // automation names fields as the page does
    const unknownBefore = pair[0] === null && ['methods', 'contacts', 'lineItems'].includes(key);
    return [{ label: FIELD_LABELS[key] ?? key.replace(/_/g, ' '), from: unknownBefore ? null : said(key, pair[0], d, n), to: said(key, pair[1], d, n) }];
  });
}

const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);
/** One line each: "Amount: $300 → $500". With `max`, long values are cut. */
export function changesInWords(list: Change[], max = Infinity): string {
  const v = (t: string) => clip(t.replace(/\s+/g, ' ').trim(), max) || 'empty';
  return list.map((c) => (c.from === c.to || (!c.from && !c.to) ? `${c.label} changed` : c.from === null ? `${c.label}: ${v(c.to)}` : `${c.label}: ${v(c.from)} → ${v(c.to)}`)).join('\n');
}

/** Settings, and anything else that isn't a record: what was added, changed or deleted. */
export function describeThing(d: Event, n: Names, max?: number): string {
  const ch = d.changes ?? {}, thing = THING[d.entityType] ?? d.entityType.replace(/_/g, ' ');
  const list = readChanges(d, n).filter((c) => !['name', 'title', 'kind', 'slug'].includes(c.label)); // older entries: the name is shown next to it
  const only = (side: 'from' | 'to') => changesInWords(list.filter((c) => c[side] || c.from === null).map((c) => ({ label: c.label, from: null, to: c[side] ?? c.to })), max);
  switch (d.action) {
    case 'created': { const what = only('to'); return [`${thing} added`, what].filter(Boolean).join('\n'); }
    case 'deleted': {
      const extra = list.filter((c) => !c.from && c.to), was = only('from');
      return [`${thing} deleted`, ...extra.map((c) => `${c.label} ${c.to}`), was].filter(Boolean).join('\n');
    }
    case 'updated': return changesInWords(list, max) || `${thing} changed`;
    case 'scheduled': return `Scheduled for ${dateTime(ch.sendAt)}, to ${plural(Number(ch.people ?? 0), 'person', 'people')}`;
    case 'sent': return `Sent to ${plural(Number(ch.people ?? 0), 'person', 'people')}`;
    default: { const t = String(d.action).replace(/_/g, ' '); return t[0].toUpperCase() + t.slice(1); }
  }
}
export const isRecord = (type: string) => RECORDS.includes(type);
