import { useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { checkCustomValue, CUSTOMER_LANGUAGE_LABELS, CUSTOMER_LANGUAGES, fieldErrors, isEmptyValue, type CustomerLanguage } from '@crm/shared';
import { api, ApiError, qsOf } from '../../lib/api.ts';
import { fromLocalInput, toLocalInput } from '../../lib/format.ts';
import { useDebounced, useDict, useLocalStorage, useMeta } from '../../lib/hooks.ts';
import type { FieldDef, Method, Stage } from '../../lib/types.ts';
import { Checkbox, IconButton, Input, Select, Textarea } from '../../components/ui/primitives.tsx';

type Errors = Record<string, string>;
const isUnder = (key: string, path: string) => key === path || key.startsWith(`${path}.`);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Empty rows aren't sent, so the server's "methods.0" is the first row that is filled in: name the row people see. */
function inRows(fields: Errors, rows: unknown): Errors {
  if (!Array.isArray(rows)) return fields;
  const sent = (rows as Method[]).flatMap((m, i) => (m.value.trim() ? [i] : []));
  return Object.fromEntries(Object.entries(fields).map(([k, x]) => [k.replace(/^methods\.(\d+)/, (_m, n: string) => `methods.${sent[Number(n)] ?? n}`), x]));
}

const RELEASED = ['pointerup', 'pointercancel'] as const;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The deepest paths that differ ("custom.size", "methods.0.value"). A list that got longer or shorter differs as a whole. */
function changedPaths(path: string, a: unknown, b: unknown): string[] {
  if (same(a, b)) return [];
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && b.every(isObject)) return b.flatMap((x, i) => changedPaths(`${path}.${i}`, a[i], x));
  if (isObject(a) && isObject(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => changedPaths(`${path}.${k}`, a[k], b[k]));
  return [path];
}
/** Where "items.2.name" is after rows were added or taken away: with its row, or null when that is gone. */
function movedPath(list: string, a: unknown, b: unknown): (path: string) => string | null {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === b.length || ![...a, ...b].every(isObject)) return (path) => path;
  return (path) => {
    const row = path.startsWith(`${list}.`) ? /^(\d+)(.*)$/.exec(path.slice(list.length + 1)) : null;
    if (!row) return path;
    const at = b.indexOf(a[Number(row[1])]);
    return at < 0 ? null : `${list}.${at}${row[2]}`;
  };
}

/**
 * Form state with an error per field. Errors come from the server when it refuses the form, and from `rules` (see
 * `check`) when somebody leaves a field they changed. Rules only inform: the server decides what can be saved.
 * Put `{...f.bind}` on the form and give every Field its `name`: its path in the values, like "title" or "items.0.name".
 */
export function useForm<T extends Record<string, unknown>>(initial: T, rules?: (v: T) => Errors) {
  const [start] = useState<T>(initial);
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [refused, setRefused] = useState(0);
  const root = useRef<HTMLElement | null>(null);
  const pressed = useRef(false);
  const edited = useRef(new Set<string>());
  const broken = (v: T) => inRows(rules?.(v) ?? {}, v.methods);
  const now = useRef({ values, broken });
  useEffect(() => { now.current = { values, broken }; });

  const set = <K extends keyof T>(k: K, v: T[K]) => {
    setValues((s) => ({ ...s, [k]: v }));
    const moved = movedPath(k as string, values[k], v), paths = changedPaths(k as string, values[k], v), rows = Array.isArray(v) && v.some(isObject);
    edited.current = new Set([...[...edited.current].flatMap((p) => moved(p) ?? []), ...paths]);
    setErrors((shown) => {
      if (!Object.keys(shown).length) return shown;
      // Typing takes a field's error away; so does solving it elsewhere (a last name, where a first or last name is needed).
      const before = broken(values), after = broken({ ...values, [k]: v });
      return Object.fromEntries(Object.entries(shown).flatMap(([key, message]) => {
        const now = moved(key);
        if (now === null) return [];
        if (now !== key) return [[now, message]];
        const typed = paths.some((p) => isUnder(p, key) || (isUnder(key, p) && !rows));
        return typed || (before[key] === message && after[key] !== message) ? [] : [[key, message]];
      }));
    });
  };

  const leave = (box: HTMLElement) => {
    const path = box.dataset.field!, { values: v, broken: wrong } = now.current;
    // Still in it (they only switched windows), or never touched: an empty field nobody has filled in yet is no mistake.
    if (box.contains(document.activeElement) || ![...edited.current].some((p) => isUnder(p, path))) return;
    const found = Object.entries(wrong(v)).filter(([key]) => isUnder(key, path));
    if (found.length) setErrors((e) => ({ ...e, ...Object.fromEntries(found) }));
  };
  // The whole window: Save is often in the footer, outside the form.
  useEffect(() => {
    const down = () => { pressed.current = true; }, up = () => { pressed.current = false; };
    window.addEventListener('pointerdown', down, true); for (const e of RELEASED) window.addEventListener(e, up);
    return () => { window.removeEventListener('pointerdown', down, true); for (const e of RELEASED) window.removeEventListener(e, up); };
  }, []);
  const bind = {
    ref: (el: HTMLElement | null) => { root.current = el; },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      const box = e.target.closest<HTMLElement>('[data-field]');
      if (!rules || !box || box.contains(e.relatedTarget)) return;
      // A message moves what is below it: wait for the end of a click, or the button that was clicked is no longer there.
      const look = () => { for (const e of RELEASED) window.removeEventListener(e, look); window.setTimeout(() => leave(box)); };
      if (pressed.current) for (const e of RELEASED) window.addEventListener(e, look); else look();
    },
  };

  /** What the rules say about everything in the form, whether somebody was in it or not. */
  const check = () => broken(values);

  /** Shows these errors and goes to the first field that is wrong. True when each of them is next to a field. */
  const refuse = (found: Errors): boolean => {
    const fields = inRows(found, now.current.values.methods);
    setErrors(fields);
    setRefused((n) => n + 1);
    const boxes = [...(root.current?.querySelectorAll<HTMLElement>('[data-field]') ?? [])];
    return Object.keys(fields).every((k) => boxes.some((b) => isUnder(k, b.dataset.field!)));
  };
  /**
   * Shows what the server refused. True when the fields say all of it, so no toast has to cover the buttons: every one
   * of them is on the form, and the message is only their own words ("Title: Required") and no further advice.
   */
  const fromError = (e: unknown): boolean => {
    if (!(e instanceof ApiError) || !e.fields) return false;
    const repeats = e.code === 'REQUIRED_FIELDS' || Object.values(e.fields).some((m) => e.message === m || e.message.endsWith(`: ${m}`));
    return refuse(e.fields) && repeats;
  };
  useEffect(() => {
    if (!refused || !root.current) return;
    const box = [...root.current.querySelectorAll<HTMLElement>('[data-field]')].find((b) => Object.keys(errors).some((k) => isUnder(k, b.dataset.field!)));
    const wrong = '[aria-invalid="true"]';
    (box?.querySelector<HTMLElement>(wrong) ?? box?.querySelector<HTMLElement>('input, select, textarea, button, [tabindex]') ?? root.current.querySelector<HTMLElement>(wrong))?.focus();
  }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps -- only when refused, not while the errors go away
  /** The error of a field that stands for several paths ("emailTo" for "emailTo.1"). */
  const errorOf = (path: string): string | undefined => errors[path] ?? Object.entries(errors).find(([k]) => isUnder(k, path))?.[1];
  const isChanged = (k: string) => !same(start[k], values[k]);
  /** Empty again, as if nobody had touched it: for a form that stays on the page after it was sent. */
  const reset = (to: T = start) => { setValues(to); setErrors({}); edited.current.clear(); };
  return { values, set, setValues, errors, setErrors, errorOf, check, refuse, fromError, bind, isChanged, reset };
}

/**
 * The fields of a new record that are seldom needed, behind one line that names them. Whoever needs them opens it once:
 * the browser remembers. It opens by itself for a field that is wrong. `all` (editing) = no line, every field shows.
 * Required fields and the ones a workspace added itself don't belong in here.
 */
export function MoreFields({ of, form, fields, without, all, children }: {
  of: string; form: Pick<ReturnType<typeof useForm>, 'errors' | 'isChanged'>; fields: Record<string, string>; without: (name: string) => boolean; all?: boolean; children: ReactNode;
}) {
  const id = useId();
  const names = Object.keys(fields).filter((k) => !without(k));
  const [kept, keep] = useLocalStorage(`more-fields-${of}`, false);
  const [open, setOpen] = useState(kept);
  if (!open && names.some((k) => form.errors[k])) setOpen(true);
  if (all) return children;
  if (!names.length) return null;
  const changed = names.filter(form.isChanged).length;
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => { setOpen(!open); keep(!open); }}
        className="flex min-h-9 w-full items-center gap-1.5 rounded-[var(--radius-control)] pr-2 text-left text-[13px] hover:bg-[var(--surface-2)]">
        <ChevronRight className={`size-4 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="shrink-0 font-medium">More fields</span>
        {!open && <span className="min-w-0 truncate text-muted">{changed ? `${changed} filled in` : names.map((k) => fields[k]).join(', ')}</span>}
      </button>
      <div id={id} hidden={!open}><div className="space-y-4 pt-2">{children}</div></div>
    </div>
  );
}

/** The rules for `useForm`: the shared schema on what would be sent, and the workspace's own fields. */
export function check(schema: Parameters<typeof fieldErrors>[0], body: Record<string, unknown>, defs: FieldDef[] = [], required = (d: FieldDef) => d.required === 'always'): Errors {
  const out = fieldErrors(schema, body);
  const custom = (body.custom ?? {}) as Record<string, unknown>;
  for (const d of defs) {
    const v = custom[d.key];
    if (isEmptyValue(v)) { if (required(d)) out[`custom.${d.key}`] = 'Required'; continue; }
    const r = checkCustomValue(d, v);
    if (!r.ok) out[`custom.${d.key}`] = r.message;
  }
  return out;
}

/**
 * Edit drawers send only what changed (so history shows exactly that and untouched fields can't overwrite someone
 * else's change). Values are compared as JSON; `custom` is compared per key and sent as a partial object.
 */
export function changes<T extends Record<string, unknown>>(before: T, after: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (k === 'custom') {
      const a = (before.custom ?? {}) as Record<string, unknown>, b = (after.custom ?? {}) as Record<string, unknown>;
      const c = Object.fromEntries(Object.keys(b).filter((x) => JSON.stringify(a[x] ?? null) !== JSON.stringify(b[x] ?? null)).map((x) => [x, b[x]]));
      if (Object.keys(c).length) out.custom = c;
    } else if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) out[k] = after[k];
  }
  return out as Partial<T>;
}

/** Strip empty strings so optional fields are sent as null. */
export function clean<T extends Record<string, unknown>>(v: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = x === '' ? null : x;
  return out as T;
}

const KIND_LABELS: Record<Method['kind'], string> = { phone: 'Phone', email: 'Email', website: 'Website', messenger: 'Chat app' };
/** "Messenger" alone is Facebook's to most people. */
const ADD_LABELS: Record<Method['kind'], string> = { phone: 'phone', email: 'email', website: 'website', messenger: 'Telegram or WhatsApp' };
const LABELS: Record<Method['kind'], string[]> = {
  phone: ['work', 'mobile', 'home', 'other'], email: ['work', 'personal', 'other'], website: ['work', 'other'], messenger: ['telegram', 'whatsapp', 'other'],
};

export function MethodsEditor({ value, onChange, errors = {}, kinds = ['phone', 'email'] }: {
  value: Method[]; onChange: (v: Method[]) => void; errors?: Record<string, string>; kinds?: Method['kind'][];
}) {
  const id = useId();
  const update = (i: number, patch: Partial<Method>) => onChange(value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <div className="@container space-y-2">
      {value.map((m, i) => (
        <div key={i} className="space-y-1" data-field={`methods.${i}`}>
          <div className="flex gap-2">
            <Select aria-label="Type" className="w-28 shrink-0 @md:w-32" value={m.kind} onChange={(e) => update(i, { kind: e.target.value as Method['kind'], label: LABELS[e.target.value as Method['kind']][0] })}>
              {(['email', 'phone', 'website', 'messenger'] as const).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </Select>
            <Input aria-label={KIND_LABELS[m.kind]} value={m.value} invalid={!!errors[`methods.${i}.value`]} aria-describedby={errors[`methods.${i}.value`] ? `${id}-${i}` : undefined}
              type={m.kind === 'email' ? 'email' : m.kind === 'phone' ? 'tel' : 'text'}
              placeholder={m.kind === 'email' ? 'name@company.com' : m.kind === 'phone' ? '+855 12 345 678' : m.kind === 'website' ? 'https://' : '@name'}
              onChange={(e) => update(i, { value: e.target.value })} />
            <Select aria-label="Label" className="w-28 shrink-0 @max-md:hidden" value={m.label} onChange={(e) => update(i, { label: e.target.value })}>
              {LABELS[m.kind].map((l) => <option key={l} value={l}>{l}</option>)}
            </Select>
            <IconButton label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>
          </div>
          {errors[`methods.${i}.value`] && <p id={`${id}-${i}`} className="text-xs text-rose-600" role="alert">{errors[`methods.${i}.value`]}</p>}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {kinds.map((k) => (
          <button key={k} type="button" onClick={() => onChange([...value, { kind: k, label: LABELS[k][0], value: '' }])}
            className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline"><Plus className="size-3" />Add {ADD_LABELS[k]}</button>
        ))}
      </div>
    </div>
  );
}
export const methodsPayload = (m: Method[]) => m.filter((x) => x.value.trim()).map(({ kind, label, value }) => ({ kind, label, value: value.trim() }));

export function DictSelect({ kind, value, onChange, id, placeholder = 'Not set', invalid }: {
  kind: string; value: number | null | undefined; onChange: (v: number | null) => void; id?: string; placeholder?: string; invalid?: boolean;
}) {
  const items = useDict(kind);
  return (
    <Select id={id} value={value ?? ''} invalid={invalid} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">{placeholder}</option>
      {items.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
    </Select>
  );
}

/** The language for their documents and emails, in the words of the team. */
export const languageLabel = (v: string | null | undefined) => CUSTOMER_LANGUAGE_LABELS[v as CustomerLanguage] ?? null;
/** What an empty language means. */
export const LANGUAGE_DEFAULT = { contact: 'Same as their company or workspace', company: 'Same as the workspace' };

export function LanguageSelect({ value, onChange, id, entity, invalid }: { value: string | null | undefined; onChange: (v: CustomerLanguage | null) => void; id?: string; entity: 'contact' | 'company'; invalid?: boolean }) {
  return (
    <Select id={id} value={value ?? ''} invalid={invalid} onChange={(e) => onChange((e.target.value || null) as CustomerLanguage | null)}>
      <option value="">{LANGUAGE_DEFAULT[entity]}</option>
      {CUSTOMER_LANGUAGES.map((l) => <option key={l} value={l}>{CUSTOMER_LANGUAGE_LABELS[l]}</option>)}
    </Select>
  );
}

export function UserSelect({ value, onChange, id, allowEmpty, emptyLabel = 'Unassigned' }: {
  value: number | null | undefined; onChange: (v: number | null) => void; id?: string; allowEmpty?: boolean; emptyLabel?: string;
}) {
  const { data } = useMeta();
  return (
    <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {(data?.users ?? []).filter((u) => u.status !== 'disabled').map((u) => <option key={u.id} value={u.id}>{u.name}{u.status === 'invited' ? ' (invited)' : ''}</option>)}
    </Select>
  );
}

/** Editor for one custom field value. */
export function CustomFieldInput({ def, value, onChange, invalid, id }: { def: FieldDef; value: unknown; onChange: (v: unknown) => void; invalid?: boolean; id?: string }) {
  const { data } = useMeta();
  switch (def.type) {
    case 'textarea': return <Textarea id={id} invalid={invalid} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'number': return <Input id={id} invalid={invalid} type="number" value={(value as number | string) ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />;
    case 'money': return <Input id={id} invalid={invalid} inputMode="decimal" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} placeholder="0.00" />;
    case 'date': return <Input id={id} invalid={invalid} type="date" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'datetime': return <Input id={id} invalid={invalid} type="datetime-local" value={toLocalInput(value as string)} onChange={(e) => onChange(fromLocalInput(e.target.value))} />;
    case 'boolean': return <Checkbox checked={value === true} onChange={(v) => onChange(v)} label={def.label} />;
    case 'url': return <Input id={id} invalid={invalid} type="url" placeholder="https://" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'select': return (
      <Select id={id} invalid={invalid} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Not set</option>{def.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </Select>
    );
    case 'multiselect': {
      const arr = (value as string[]) ?? [];
      return (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {def.options.map((o) => <Checkbox key={o.id} checked={arr.includes(o.id)} label={o.label} onChange={(v) => onChange(v ? [...arr, o.id] : arr.filter((x) => x !== o.id))} />)}
        </div>
      );
    }
    case 'user': return (
      <Select id={id} invalid={invalid} value={(value as number) ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">Not set</option>{(data?.users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </Select>
    );
    default: return <Input id={id} invalid={invalid} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} />;
  }
}

export function customDisplay(def: FieldDef, value: unknown, userName: (id: number) => string): string {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return '—';
  switch (def.type) {
    case 'boolean': return value ? 'Yes' : 'No';
    case 'select': return def.options.find((o) => o.id === value)?.label ?? String(value);
    case 'multiselect': return (value as string[]).map((v) => def.options.find((o) => o.id === v)?.label ?? v).join(', ');
    case 'user': return userName(Number(value));
    case 'date': return new Date(`${value}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    case 'datetime': return new Date(String(value)).toLocaleString('en-US');
    case 'money': return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2 });
    default: return String(value);
  }
}

/** Mirrors the server rule: "from_stage" = required from the earliest listed stage onward (never when lost). */
export function requiredAt(d: FieldDef, stageId: number | null | undefined, stages: Stage[]): boolean {
  if (d.required === 'always') return true;
  if (d.required !== 'from_stage' || stageId == null) return false;
  const target = stages.find((s) => s.id === Number(stageId));
  if (!target || target.kind === 'lost') return false;
  return d.requiredStageIds.map(Number).some((id) => {
    const s = stages.find((x) => x.id === id);
    return !!s && s.pipelineId === target.pipelineId && target.sort >= s.sort;
  });
}
export function useRequiredAt() {
  const { data } = useMeta();
  const stages = (data?.pipelines ?? []).flatMap((p) => p.stages);
  return {
    isRequired: (d: FieldDef, stageId?: number | null) => requiredAt(d, stageId, stages),
    fromLabel: (d: FieldDef) => d.requiredStageIds.map((id) => stages.find((s) => s.id === Number(id))?.name).filter(Boolean).join(' / '),
  };
}

/** Live duplicate warning while typing email/phone/name. */
export function DuplicateHint({ emails = [], phones = [], name, companyName, exclude }: {
  emails?: string[]; phones?: string[]; name?: string; companyName?: string; exclude?: { type: string; id: number };
}) {
  const params = useDebounced({ email: emails.filter((e) => e.includes('@')).join(','), phone: phones.filter((p) => p.replace(/\D/g, '').length >= 6).join(','), name, companyName }, 400);
  const enabled = !!(params.email || params.phone || (params.name && params.name.length >= 3) || (params.companyName && params.companyName.length >= 2));
  const { data } = useQuery({
    queryKey: ['dupes', params, exclude], enabled,
    queryFn: () => api.get<{ data: { entityType: string; id: number; title: string; matchedOn: string; value: string }[] }>(`/duplicates${qsOf({ ...params, excludeType: exclude?.type, excludeId: exclude?.id })}`),
  });
  const hits = enabled ? data?.data ?? [] : [];
  if (!hits.length) return null;
  const path = (t: string) => (t === 'company' ? 'companies' : `${t}s`);
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100" role="status">
      <div className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle className="size-4" />Possible duplicate{hits.length > 1 ? 's' : ''}</div>
      <ul className="space-y-0.5">
        {hits.slice(0, 4).map((h) => (
          <li key={`${h.entityType}-${h.id}`}>
            <Link to={`/${path(h.entityType)}/${h.id}`} target="_blank" className="font-medium underline">{h.title}</Link>
            <span className="text-amber-800/80 dark:text-amber-100/70"> · {h.entityType} · same {h.matchedOn}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-amber-800/80 dark:text-amber-100/70">You can still save — this is just a heads-up.</p>
    </div>
  );
}

export interface Address { street?: string | null; city?: string | null; region?: string | null; postalCode?: string | null; country?: string | null }
const ADDRESS_PARTS: [keyof Address, string, string][] = [
  ['street', 'Street', 'street-address'], ['city', 'City', 'address-level2'], ['region', 'State / province', 'address-level1'],
  ['postalCode', 'Postal code', 'postal-code'], ['country', 'Country', 'country-name'],
];
/** One line for display ("12 Main St, Phnom Penh, Cambodia"); '' when empty. */
export const formatAddress = (a: Address | null | undefined) =>
  a ? [a.street, [a.postalCode, a.city].filter(Boolean).join(' '), a.region, a.country].map((x) => (x ?? '').trim()).filter(Boolean).join(', ') : '';
/** Address payload for the API: null when every part is empty. */
export const addressPayload = (a: Address) => {
  const clean = Object.fromEntries(ADDRESS_PARTS.map(([k]) => [k, (a[k] ?? '').trim() || null]));
  return Object.values(clean).some(Boolean) ? clean : null;
};
export function AddressEditor({ value, onChange }: { value: Address; onChange: (v: Address) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {ADDRESS_PARTS.map(([k, label, auto]) => (
        <Input key={k} aria-label={label} placeholder={label} autoComplete={auto} maxLength={k === 'street' ? 200 : 100}
          className={k === 'street' ? 'sm:col-span-2' : undefined} value={value[k] ?? ''} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
      ))}
    </div>
  );
}
