/** The `filter` parameter of the record lists, boards and exports → SQL. The format and the fields are in @crm/shared (filters.ts). */
import { FILTER_MAX, FILTER_MAX_VALUES, FILTER_OPS, FILTER_PERIODS, filterKindOf, parseFilters, periodDays, RECORD_FILTERS, type FilterEntity, type FilterKind, type FilterPeriod, type RecordFilter } from '@crm/shared';
import { and, or, q1, raw, sql, type Fragment } from '../db/index.ts';
import type { Ctx } from './context.ts';
import { loadDefs } from './customFields.ts';
import { badRequest } from './errors.ts';
import { hiddenCustomKeys } from './fieldAccess.ts';
import { likeTerm } from './list.ts';
import { readerTimeZone } from './readerTime.ts';

/** Built-in fields → their column. */
const COLUMNS: Record<string, string> = {
  ownerId: 'owner_id', stageId: 'stage_id', typeId: 'type_id', industryId: 'industry_id', sizeId: 'size_id', sourceId: 'source_id', dealTypeId: 'deal_type_id', lostReasonId: 'lost_reason_id',
  amount: 'amount', annualRevenue: 'annual_revenue', expectedCloseDate: 'expected_close_date', closedAt: 'closed_at', createdAt: 'created_at', language: 'language',
  categoryId: 'category_id', unitPrice: 'unit_price', currency: 'currency', sku: 'sku', unit: 'unit', taxRate: 'tax_rate', taxIncluded: 'tax_included', isActive: 'is_active', description: 'description',
  kind: 'kind', status: 'status', total: 'total', billTo: 'bill_to_name', issueDate: 'issue_date', dueDate: 'due_date', emailedAt: 'last_emailed_at', viewedAt: 'viewed_at',
  priority: 'priority', dueAt: 'due_at', location: 'location', createdBy: 'created_by', completedAt: 'completed_at',
};
const TIMES = ['closedAt', 'createdAt', 'emailedAt', 'viewedAt', 'dueAt', 'completedAt'];
/** Fields that aren't a column of the record itself. The lists of documents call the deal `dl`. */
/** Whole days since it came into its stage; nothing once it is closed. */
const daysInStage = (alias: string) => `(CASE WHEN ${alias}.status = 'open' THEN floor(extract(epoch FROM now() - ${alias}.stage_changed_at) / 86400) END)`;
const OTHER: Partial<Record<FilterEntity, Record<string, (alias: string) => string>>> = {
  deal: { daysInStage }, lead: { daysInStage },
  document: { ownerId: () => 'dl.owner_id', balance: (d) => `(CASE WHEN ${d}.kind = 'invoice' AND ${d}.status = 'sent' THEN ${d}.total - ${d}.paid_amount END)` },
};

/**
 * One field in SQL: `value` as text, number, or day (YYYY-MM-DD text, so a date that doesn't exist can't break the
 * list); `any` matches choices.
 */
interface Target { kind: FilterKind; label: string; value: Fragment; any: (values: string[]) => Fragment }

const ids = (values: string[], ctx: Ctx, people: boolean) => values.map((v) => (people && v === 'me' ? ctx.userId : Number(v))).filter((n) => Number.isSafeInteger(n) && n > 0);
const day = (e: Fragment) => sql`to_char(${e}, 'YYYY-MM-DD')`;

function condition(t: Target, f: RecordFilter, today: string): Fragment {
  const bad = (msg: string): never => { throw badRequest(`Filter on ${t.label}: ${msg}`, { filter: msg }); };
  const one = f.values[0] ?? '';
  switch (f.op) {
    case 'filled': return sql`coalesce(${t.value}::text, '') NOT IN ('', '[]')`;
    case 'empty': return sql`coalesce(${t.value}::text, '') IN ('', '[]')`;
    case 'yes': return sql`${t.value} = 'true'`;
    case 'no': return sql`coalesce(${t.value}, 'false') <> 'true'`; // never ticked counts as no
    case 'has': return one.trim() ? sql`${t.value} ILIKE ${likeTerm(one.trim())}` : bad('type some text');
    case 'min': case 'max':
      if (!/^-?\d{1,15}(\.\d{1,6})?$/.test(one)) bad('use a number like 1500');
      return f.op === 'min' ? sql`${t.value} >= ${one}::numeric` : sql`${t.value} <= ${one}::numeric`;
    case 'any': return f.values.length ? t.any(f.values.slice(0, FILTER_MAX_VALUES)) : bad('choose at least one');
    case 'period': {
      if (!Object.hasOwn(FILTER_PERIODS, one)) bad('choose a period');
      const [from, until] = periodDays(one as FilterPeriod, today);
      return and([from ? sql`${t.value} >= ${from}` : null, until ? sql`${t.value} <= ${until}` : null]);
    }
    case 'from': case 'until':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(one)) bad('use a date like 2026-12-31');
      return f.op === 'from' ? sql`${t.value} >= ${one}` : sql`${t.value} <= ${one}`;
  }
}

/** Conditions for the list's WHERE (null when there is no filter). `alias` is the record's table in the query. */
export async function recordFilters(ctx: Ctx, entity: FilterEntity, alias: string, param: unknown): Promise<Fragment | null> {
  if (typeof param !== 'string' || !param) return null;
  const list = parseFilters(param);
  if (!list.length) return null;
  if (list.length > FILTER_MAX) throw badRequest(`Up to ${FILTER_MAX} filters at a time`);
  const own = entity === 'contact' || entity === 'company' || entity === 'lead' || entity === 'deal' ? entity : null; // the records with custom fields
  const hidden = own ? hiddenCustomKeys(ctx, own) : [];
  const defs = own && list.some((f) => f.key.startsWith('custom.')) ? (await loadDefs(ctx.workspaceId, own)).filter((d) => !hidden.includes(d.key)) : [];
  const zone = readerTimeZone(ctx);
  const now = (await q1<{ today: string }>(sql`SELECT to_char(now() AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS today`))!;

  const target = (key: string): Target => {
    const own = RECORD_FILTERS[entity].find((x) => x.key === key);
    if (own) {
      const col = own.key === 'city' ? sql`${raw(alias)}.address->>'city'` : raw(OTHER[entity]?.[own.key]?.(alias) ?? `${alias}.${COLUMNS[own.key]}`) as unknown as Fragment;
      const value = own.kind === 'yesno' ? sql`(${col})::text` : own.kind !== 'date' ? sql`(${col})` : day(TIMES.includes(own.key) ? sql`(${col} AT TIME ZONE ${zone})` : col);
      return { kind: own.kind, label: own.label, value, any: (v) => (typeof own.choices === 'object' && 'options' in own.choices ? sql`${col} = ANY(${v}::text[])` : sql`${col} = ANY(${ids(v, ctx, own.choices === 'user')}::bigint[])`) };
    }
    const def = defs.find((d) => `custom.${d.key}` === key);
    // The same answer for a field that is hidden from this person, was removed, or never existed.
    if (!def) throw badRequest('A filter uses a field that isn’t available any more. Remove that filter.', { filter: 'Unknown field' });
    const text = sql`(${raw(alias)}.custom->>${def.key})`;
    const kind = filterKindOf(def.type);
    // Values were checked when saved, but one odd value (an old import) mustn't break the whole list.
    const value = kind === 'number' ? sql`(CASE WHEN ${text} ~ '^-?[0-9]+([.][0-9]+)?([eE][-+]?[0-9]{1,2})?$' THEN ${text}::numeric END)`
      : def.type === 'date' ? sql`left(${text}, 10)`
        : def.type === 'datetime' ? sql`(CASE WHEN ${text} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9][.][0-9]{3}Z$' THEN ${day(sql`${text}::timestamptz AT TIME ZONE ${zone}`)} END)` : text;
    const any = (v: string[]) => (def.type === 'multiselect' ? or(v.map((x) => sql`${raw(alias)}.custom->${def.key} @> ${JSON.stringify([x])}::jsonb`))
      : def.type === 'user' ? sql`${text} = ANY(${ids(v, ctx, true).map(String)}::text[])` : sql`${text} = ANY(${v}::text[])`);
    return { kind, label: def.label, value, any };
  };
  return and(list.map((f) => {
    const t = target(f.key);
    if (!FILTER_OPS[t.kind].includes(f.op)) throw badRequest(`Filter on ${t.label}: unknown condition`, { filter: 'Unknown condition' });
    return condition(t, f, now.today);
  }));
}
