/**
 * Filters on any field of a list (contacts, companies, leads, deals, products, quotes & invoices, activities), in one URL
 * parameter that saved views and exports keep:  filter=amount:min:1000,custom.region:any:north;south
 * Conditions are separated by commas and all have to hold; a condition is field:operator:values, values separated by
 * semicolons, each part percent-encoded. The server decides what a field is and who may use it.
 */
import { CUSTOMER_LANGUAGE_LABELS, CUSTOMER_LANGUAGES } from './customerText.ts';
import { ACTIVITY_KINDS, PRIORITIES, type FieldType } from './enums.ts';

export type FilterEntity = 'contact' | 'company' | 'lead' | 'deal' | 'product' | 'document' | 'activity';
export type FilterKind = 'text' | 'number' | 'date' | 'choice' | 'yesno';
export type FilterOp = 'has' | 'min' | 'max' | 'period' | 'from' | 'until' | 'any' | 'yes' | 'no' | 'filled' | 'empty';
export interface RecordFilter { key: string; op: FilterOp; values: string[] }

/** What can be asked of each kind of field, the most useful first. */
export const FILTER_OPS: Record<FilterKind, readonly FilterOp[]> = {
  text: ['has', 'filled', 'empty'], number: ['min', 'max', 'filled', 'empty'], date: ['period', 'from', 'until', 'filled', 'empty'],
  choice: ['any', 'filled', 'empty'], yesno: ['yes', 'no'],
};
/** Operators that need no value. */
export const BARE_OPS: readonly FilterOp[] = ['yes', 'no', 'filled', 'empty'];
export const FILTER_MAX = 10;
export const FILTER_MAX_VALUES = 50;

export interface FilterField { key: string; label: string; kind: FilterKind; /** What the choices are. */ choices?: 'user' | 'stage' | 'category' | { dictionary: string } | { options: readonly (readonly [value: string, label: string])[] }; /** Never empty. */ always?: boolean }
const choice = (key: string, label: string, dictionary: string): FilterField => ({ key, label, kind: 'choice', choices: { dictionary } });
const owner: FilterField = { key: 'ownerId', label: 'Owner', kind: 'choice', choices: 'user', always: true };
const stage: FilterField = { key: 'stageId', label: 'Stage', kind: 'choice', choices: 'stage', always: true };
const source = choice('sourceId', 'Source', 'lead_source');
const city: FilterField = { key: 'city', label: 'City', kind: 'text' };
const language: FilterField = { key: 'language', label: 'Language', kind: 'choice', choices: { options: CUSTOMER_LANGUAGES.map((l) => [l, CUSTOMER_LANGUAGE_LABELS[l]] as const) } };
const word = (v: string) => v[0].toUpperCase() + v.slice(1);
/** A field with a fixed list of values. */
const fixed = (key: string, label: string, values: readonly string[]): FilterField => ({ key, label, kind: 'choice', choices: { options: values.map((v) => [v, word(v)] as const) }, always: true });
const text = (key: string, label: string): FilterField => ({ key, label, kind: 'text' });
const number = (key: string, label: string): FilterField => ({ key, label, kind: 'number' });
const date = (key: string, label: string): FilterField => ({ key, label, kind: 'date' });
const currency: FilterField = { ...text('currency', 'Currency'), always: true };
const daysInStage: FilterField = { ...number('daysInStage', 'Days in this stage'), always: true };
const created: FilterField = { key: 'createdAt', label: 'Created', kind: 'date', always: true };
/** The built-in fields each list can be filtered by; custom fields come on top, as `custom.<key>`, where records have them. */
export const RECORD_FILTERS: Record<FilterEntity, readonly FilterField[]> = {
  contact: [owner, choice('typeId', 'Type', 'contact_type'), source, language, city, created],
  company: [owner, choice('typeId', 'Type', 'company_type'), choice('industryId', 'Industry', 'industry'), choice('sizeId', 'Size', 'company_size'), source,
    { key: 'annualRevenue', label: 'Annual revenue', kind: 'number' }, language, city, created],
  lead: [owner, stage, daysInStage, source, { key: 'amount', label: 'Value', kind: 'number' }, city, created],
  deal: [owner, stage, daysInStage, { key: 'amount', label: 'Amount', kind: 'number' }, { key: 'expectedCloseDate', label: 'Expected close', kind: 'date' }, choice('dealTypeId', 'Deal type', 'deal_type'), source,
    created, { key: 'closedAt', label: 'Closed', kind: 'date' }, choice('lostReasonId', 'Lost reason', 'lost_reason')],
  product: [{ key: 'categoryId', label: 'Category', kind: 'choice', choices: 'category' }, { ...number('unitPrice', 'Price'), always: true }, currency, text('sku', 'SKU'), { ...text('unit', 'Unit'), always: true }, number('taxRate', 'Tax %'),
    { key: 'taxIncluded', label: 'Price includes tax', kind: 'yesno' }, { key: 'isActive', label: 'Active', kind: 'yesno' }, text('description', 'Description'), created],
  // The owner is the deal's; the balance is of invoices that wait for money.
  document: [fixed('kind', 'Type', ['quote', 'invoice']), fixed('status', 'Status', ['draft', 'sent', 'accepted', 'declined', 'paid', 'void']), { ...number('total', 'Total'), always: true }, number('balance', 'Balance due'), currency,
    text('billTo', 'Customer'), owner, date('issueDate', 'Issued'), date('dueDate', 'Due / valid until'), date('emailedAt', 'Last emailed'), date('viewedAt', 'Opened by the customer'), created],
  activity: [fixed('kind', 'Type', ACTIVITY_KINDS), fixed('priority', 'Priority', PRIORITIES), date('dueAt', 'Due'), text('location', 'Place'), text('description', 'Description'), { key: 'createdBy', label: 'Created by', kind: 'choice', choices: 'user' },
    created, date('completedAt', 'Completed')],
};

const KIND: Record<FieldType, FilterKind> = {
  text: 'text', textarea: 'text', url: 'text', number: 'number', money: 'number', date: 'date', datetime: 'date', boolean: 'yesno', select: 'choice', multiselect: 'choice', user: 'choice',
};
export const filterKindOf = (type: string): FilterKind => KIND[type as FieldType] ?? 'text';

export const FILTER_PERIODS = {
  today: 'Today', this_week: 'This week', this_month: 'This month', next_month: 'Next month', last_month: 'Last month', next_7: 'Next 7 days', next_30: 'Next 30 days',
  last_7: 'Last 7 days', last_30: 'Last 30 days', this_year: 'This year', past: 'Before today',
} as const;
export type FilterPeriod = keyof typeof FILTER_PERIODS;

/** First and last day of a period (YYYY-MM-DD, null: open), seen from `today`. Weeks start on Monday. */
export function periodDays(period: FilterPeriod, today: string): [string | null, string | null] {
  const [y, m, d] = today.split('-').map(Number);
  const day = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10);
  const plus = (n: number) => day(y, m, d + n);
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  switch (period) {
    case 'today': return [today, today];
    case 'this_week': return [plus(-weekday), plus(6 - weekday)];
    case 'this_month': return [day(y, m, 1), day(y, m + 1, 0)];
    case 'next_month': return [day(y, m + 1, 1), day(y, m + 2, 0)];
    case 'last_month': return [day(y, m - 1, 1), day(y, m, 0)];
    case 'next_7': return [today, plus(6)];
    case 'next_30': return [today, plus(29)];
    case 'last_7': return [plus(-6), today];
    case 'last_30': return [plus(-29), today];
    case 'this_year': return [`${y}-01-01`, `${y}-12-31`];
    case 'past': return [null, plus(-1)];
  }
}

export const formatFilters = (list: RecordFilter[]): string =>
  list.map((f) => [f.key, f.op, ...(f.values.length ? [f.values.map(encodeURIComponent).join(';')] : [])].join(':')).join(',');

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** Reads the parameter as it is: whether the fields and operators exist is for the reader to check. */
export function parseFilters(text: string | null | undefined): RecordFilter[] {
  return (text ?? '').split(',').filter(Boolean).map((part) => {
    const [key, op = '', values = ''] = part.split(':');
    return { key, op: op as FilterOp, values: values.split(';').filter(Boolean).map(decode) };
  });
}
