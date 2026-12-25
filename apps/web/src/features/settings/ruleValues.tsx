import { useDictLabel, useFields, useUserName } from '../../lib/hooks.ts';
import type { FieldDef } from '../../lib/types.ts';
import { Input, Select } from '../../components/ui/primitives.tsx';
import { CustomFieldInput, DictSelect, customDisplay } from '../records/form.tsx';

/** What a rule can compare or set: built-in fields next to the workspace's own. `on` says where each is offered. */
const BUILT_IN = [
  { key: 'amount', label: 'Amount', kind: 'money', on: ['if'] },
  { key: 'probability', label: 'Probability', kind: 'number', on: ['if', 'set'] },
  { key: 'sourceId', label: 'Source', kind: 'source', on: ['if', 'set'] },
  { key: 'visibility', label: 'Visibility', kind: 'visibility', on: ['set'] },
  { key: 'description', label: 'Description', kind: 'text', on: ['set'] },
];

export interface RuleField { key: string; label: string; kind: string; def?: FieldDef }

export function useRuleFields(entity: 'deal' | 'lead', use: 'if' | 'set'): RuleField[] {
  const custom = useFields(entity);
  return [
    ...BUILT_IN.filter((f) => f.on.includes(use) && !(use === 'set' && f.key === 'probability' && entity === 'lead')),
    ...custom.map((def) => ({ key: `custom.${def.key}`, label: def.label, kind: def.type, def })),
  ];
}

/** The comparisons that make sense for a kind of field, in words that fit it. */
export function operatorsFor(kind: string): [string, string][] {
  const set: [string, string][] = [['empty', 'is empty'], ['not_empty', 'is set']];
  if (kind === 'money' || kind === 'number') return [['gt', 'is more than'], ['lt', 'is less than'], ['eq', 'equals'], ['neq', 'is not'], ...set];
  if (kind === 'date') return [['gt', 'is after'], ['lt', 'is before'], ['eq', 'is on'], ['neq', 'is not on'], ...set];
  if (kind === 'datetime') return [['gt', 'is after'], ['lt', 'is before'], ...set];
  if (kind === 'boolean') return [['eq', 'is']];
  if (kind === 'multiselect') return [['eq', 'includes'], ['neq', 'doesn’t include'], ...set];
  return [['eq', 'is'], ['neq', 'is not'], ...set];
}
export const needsValue = (op: string) => op !== 'empty' && op !== 'not_empty';

/** The value a field starts with when it is picked: the choices that have no "not set" start at the first one. */
export const firstValue = (kind: string): unknown => (kind === 'boolean' ? true : kind === 'visibility' ? 'shared' : '');

/** The right input for the field: a list to choose from, a date picker, a number. */
export function RuleValue({ field, value, onChange, id, use }: { field: RuleField; value: unknown; onChange: (v: unknown) => void; id: string; use: 'if' | 'set' }) {
  if (field.kind === 'source') return <DictSelect id={id} kind="lead_source" value={value ? Number(value) : null} onChange={(v) => onChange(v ?? '')} placeholder={use === 'if' ? 'Choose…' : 'Not set'} />;
  if (field.kind === 'visibility') return <Select id={id} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}><option value="shared">Shared</option><option value="private">Private</option></Select>;
  if (field.kind === 'boolean') return <Select id={id} value={String(value === true)} onChange={(e) => onChange(e.target.value === 'true')}><option value="true">Yes</option><option value="false">No</option></Select>;
  if (field.key === 'probability') return <Input id={id} type="number" min={0} max={100} value={String(value ?? '')} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
  if (field.def && field.kind === 'multiselect' && use === 'if') {
    return <Select id={id} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}><option value="">Choose…</option>{field.def.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</Select>;
  }
  if (field.def) return <CustomFieldInput id={id} def={field.def} value={value} onChange={(v) => onChange(v ?? '')} />;
  return <Input id={id} inputMode={field.kind === 'money' ? 'decimal' : undefined} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
}

/** The names behind a rule's field, comparison and value, for the list of rules. */
export function useRuleText(entity: 'deal' | 'lead') {
  const conditions = useRuleFields(entity, 'if');
  const targets = useRuleFields(entity, 'set');
  const dict = useDictLabel();
  const userName = useUserName();
  const find = (key: string) => [...conditions, ...targets].find((f) => f.key === key);
  const value = (key: string, v: unknown): string => {
    const f = find(key);
    if (v === null || v === undefined || v === '') return 'nothing';
    if (f?.kind === 'source') return dict(Number(v));
    if (f?.kind === 'visibility') return v === 'private' ? 'Private' : 'Shared';
    if (f?.def) return customDisplay(f.def, f.kind === 'multiselect' && !Array.isArray(v) ? [v] : v, (id) => userName(id));
    if (f?.kind === 'money') return Number(v).toLocaleString('en-US');
    return String(v);
  };
  const label = (key: string) => find(key)?.label ?? key.replace(/^custom\./, '');
  return {
    label, value,
    condition: (c: { field: string; op: string; value?: unknown }) => {
      const op = operatorsFor(find(c.field)?.kind ?? 'money').find(([k]) => k === c.op)?.[1] ?? c.op;
      return `${label(c.field)} ${op}${needsValue(c.op) ? ` ${value(c.field, c.value)}` : ''}`;
    },
  };
}
