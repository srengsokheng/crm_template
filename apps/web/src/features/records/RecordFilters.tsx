import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ListFilter, X } from 'lucide-react';
import { BARE_OPS, FILTER_MAX, FILTER_OPS, FILTER_PERIODS, filterKindOf, formatFilters, parseFilters, RECORD_FILTERS, type FilterEntity, type FilterKind, type FilterOp, type FilterPeriod, type RecordFilter } from '@crm/shared';
import { date, number } from '../../lib/format.ts';
import { useMeta } from '../../lib/hooks.ts';
import { Button, Checkbox, Field, Input, Select } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { useForm } from './form.tsx';

interface Choice { value: string; label: string; /** Known, but no longer offered (turned off, another pipeline). */ old?: boolean }
interface FilterField { key: string; label: string; kind: FilterKind; ops: FilterOp[]; choices: Choice[]; custom: boolean }

const OP_LABEL: Record<FilterOp, string> = {
  has: 'contains', min: 'is at least', max: 'is at most', period: 'is in', from: 'is on or after', until: 'is on or before', any: 'is', yes: 'is yes', no: 'is no', filled: 'is filled in', empty: 'is empty',
};
const OPERATORS: Record<FilterOp, string> = { ...OP_LABEL, any: 'is any of', period: 'is in a period' };

/** Everything a list can be filtered by for this person: hidden custom fields aren't in the meta data. */
function useFilterFields(entity: FilterEntity, pipelineId?: number): FilterField[] {
  const { data } = useMeta();
  return useMemo(() => {
    if (!data) return [];
    const people: Choice[] = [{ value: 'me', label: 'Me' }, ...data.users.map((u) => ({ value: String(u.id), label: u.name, old: u.status === 'disabled' }))];
    const stages: Choice[] = data.pipelines.filter((p) => p.entityType === entity).flatMap((p) => p.stages.map((s) => ({ value: String(s.id), label: s.name, old: !!pipelineId && p.id !== pipelineId })));
    const ops = (kind: FilterKind, always?: boolean) => FILTER_OPS[kind].filter((o) => !always || (o !== 'filled' && o !== 'empty'));
    const own = RECORD_FILTERS[entity].map((f): FilterField => {
      const { choices: from } = f;
      const choices = from === 'user' ? people : from === 'stage' ? stages : from === 'category' ? data.productCategories.map((x) => ({ value: String(x.id), label: x.name }))
        : !from ? [] : 'options' in from ? from.options.map(([value, label]) => ({ value, label }))
        : data.dictionaries.filter((d) => d.kind === from.dictionary).map((d) => ({ value: String(d.id), label: d.label, old: !d.isActive }));
      return { key: f.key, label: f.label, kind: f.kind, ops: ops(f.kind, f.always), choices, custom: false };
    });
    const custom = data.fields.filter((f) => f.entityType === entity && f.isActive).map((f): FilterField => ({
      key: `custom.${f.key}`, label: f.label, kind: filterKindOf(f.type), ops: ops(filterKindOf(f.type)), choices: f.type === 'user' ? people : f.options.map((o) => ({ value: o.id, label: o.label })), custom: true,
    }));
    return [...own, ...custom];
  }, [data, entity, pipelineId]);
}

/** One condition in words: "Region is North, South". */
function describe(f: RecordFilter, fields: FilterField[]): string {
  const field = fields.find((x) => x.key === f.key);
  if (!field) return 'A field that isn’t available';
  const [v = ''] = f.values;
  const named = f.values.map((x) => field.choices.find((c) => c.value === x)?.label ?? 'a removed option');
  const value = f.op === 'any' ? named.slice(0, 3).join(', ') + (named.length > 3 ? ` +${named.length - 3}` : '')
    : f.op === 'min' || f.op === 'max' ? number(v) : f.op === 'period' ? (FILTER_PERIODS[v as FilterPeriod] ?? v).toLowerCase() : f.op === 'from' || f.op === 'until' ? date(v) : f.op === 'has' ? `“${v}”` : '';
  // "is in today" reads badly; "is today", "is before today" don't.
  const op = f.op === 'period' && ['today', 'past'].includes(v) ? 'is' : OP_LABEL[f.op];
  return [field.label, op, value].filter(Boolean).join(' ');
}

/**
 * "Filter" button and the filters that are on, for a list's toolbar. `value` is the list's `filter` parameter: it is in
 * the URL, so saved views, exports and links keep it.
 */
export function RecordFilters({ entity, value, onChange, pipelineId }: { entity: FilterEntity; value: string; onChange: (v: string) => void; pipelineId?: number }) {
  const fields = useFilterFields(entity, pipelineId);
  const list = parseFilters(value);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const save = (next: RecordFilter[]) => onChange(formatFilters(next));
  const remove = (i: number) => { save(list.filter((_, n) => n !== i)); button.current?.focus(); };
  if (!fields.length) return null;
  return (
    <>
      <Button ref={button} icon={<ListFilter className="size-4" />} disabled={list.length >= FILTER_MAX} title={list.length >= FILTER_MAX ? `Up to ${FILTER_MAX} filters at a time` : undefined} onClick={() => setEditing('new')}>Filter</Button>
      {list.length > 0 && (
        <div role="group" aria-label="Filters that are on" className="flex min-w-0 basis-full flex-wrap items-center gap-2">
          {list.map((f, i) => {
            const text = describe(f, fields);
            const known = fields.some((x) => x.key === f.key);
            return (
              <span key={i} className="inline-flex h-8 max-w-full items-center rounded-full border border-brand-500 bg-brand-50 text-[13px] font-medium text-brand-700 dark:bg-brand-600/20 dark:text-brand-100">
                {known ? <button type="button" aria-label={`Change filter: ${text}`} onClick={() => setEditing(i)} className="h-full min-w-0 truncate pl-3 pr-1 hover:underline">{text}</button>
                  : <span className="min-w-0 truncate pl-3 pr-1">{text}</span>}
                <button type="button" aria-label={`Remove filter: ${text}`} onClick={() => remove(i)} className="inline-flex h-full shrink-0 items-center pl-1 pr-2.5"><X className="size-3.5" /></button>
              </span>
            );
          })}
          {list.length > 1 && <Button size="sm" variant="ghost" onClick={() => { save([]); button.current?.focus(); }}>Clear filters</Button>}
        </div>
      )}
      {editing !== null && <FilterDialog fields={fields} filter={editing === 'new' ? undefined : list[editing]} onClose={() => setEditing(null)}
        onSave={(f) => { save(editing === 'new' ? [...list, f] : list.map((x, i) => (i === editing ? f : x))); setEditing(null); }} />}
    </>
  );
}

function FilterDialog({ fields, filter, onClose, onSave }: { fields: FilterField[]; filter?: RecordFilter; onClose: () => void; onSave: (f: RecordFilter) => void }) {
  const id = useId();
  const [key, setKey] = useState(filter?.key ?? fields[0].key);
  const field = fields.find((f) => f.key === key) ?? fields[0];
  const [op, setOp] = useState<FilterOp>(filter && field.ops.includes(filter.op) ? filter.op : field.ops[0]);
  const numeric = op === 'min' || op === 'max';
  const cleaned = (list: string[]) => list.map((v) => (numeric ? v.replace(/[,\s]/g, '') : v.trim()));
  const f = useForm({ values: filter?.values ?? [] }, (v): Record<string, string> => {
    const [first] = cleaned(v.values);
    if (BARE_OPS.includes(op)) return {};
    if (!first) return { values: op === 'any' ? 'Choose at least one' : op === 'from' || op === 'until' ? 'Choose a date' : numeric ? 'Enter a number' : 'Type some text' };
    return numeric && !/^-?\d{1,15}(\.\d{1,6})?$/.test(first) ? { values: 'Use a number like 1500' } : {};
  });
  const { values } = f.values, error = f.errors.values;
  const change = (v: string[]) => f.set('values', v);
  const pickOp = (next: FilterOp) => { setOp(next); f.reset({ values: next === 'period' ? ['this_month'] : [] }); };
  const pickField = (k: string) => { setKey(k); pickOp(fields.find((f) => f.key === k)!.ops[0]); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const wrong = f.check();
    if (wrong.values) f.refuse(wrong); else onSave({ key, op, values: BARE_OPS.includes(op) ? [] : cleaned(values) });
  };
  const options = field.choices.filter((c) => !c.old || values.includes(c.value));
  const one = values[0] ?? '';
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={filter ? 'Change filter' : 'Add a filter'} size="sm"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form={`${id}-form`}>{filter ? 'Save filter' : 'Add filter'}</Button></>}>
      <form id={`${id}-form`} {...f.bind} onSubmit={submit} className="space-y-3" noValidate>
        <Field label="Field" htmlFor={`${id}-field`}>
          <Select id={`${id}-field`} value={key} onChange={(e) => pickField(e.target.value)}>
            {fields.filter((f) => !f.custom).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            {fields.some((f) => f.custom) && <optgroup label="Your own fields">{fields.filter((f) => f.custom).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>}
          </Select>
        </Field>
        <Field label="Condition" htmlFor={`${id}-op`}>
          <Select id={`${id}-op`} value={op} onChange={(e) => pickOp(e.target.value as FilterOp)}>{field.ops.map((o) => <option key={o} value={o}>{OPERATORS[o]}</option>)}</Select>
        </Field>
        {op === 'any' ? (
          <fieldset data-field="values" aria-describedby={error ? `${id}-error` : undefined}>
            <legend className="mb-1.5 text-[13px] font-medium">Options</legend>
            {options.length ? (
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-base p-3">
                {options.map((c) => <div key={c.value}><Checkbox label={c.label} checked={values.includes(c.value)} onChange={(on) => change(on ? [...values, c.value] : values.filter((v) => v !== c.value))} /></div>)}
              </div>
            ) : <p className="text-sm text-muted">There is nothing to choose from yet.</p>}
            {error && <p id={`${id}-error`} className="mt-1.5 text-xs text-rose-600" role="alert">{error}</p>}
          </fieldset>
        ) : !BARE_OPS.includes(op) && (
          <Field label={op === 'period' ? 'Period' : op === 'from' || op === 'until' ? 'Date' : 'Value'} htmlFor={`${id}-value`} name="values" error={error}>
            {op === 'period' ? <Select id={`${id}-value`} value={one} onChange={(e) => change([e.target.value])}>{Object.entries(FILTER_PERIODS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</Select>
              : op === 'from' || op === 'until' ? <Input id={`${id}-value`} type="date" value={one} onChange={(e) => change([e.target.value])} />
                : <Input id={`${id}-value`} inputMode={op === 'has' ? undefined : 'decimal'} maxLength={100} value={one} onChange={(e) => change([e.target.value])} />}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
