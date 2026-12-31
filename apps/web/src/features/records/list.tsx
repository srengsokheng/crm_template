import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Columns3, Download, Pencil, Search, Trash2, UserRound, X } from 'lucide-react';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { plural } from '../../lib/format.ts';
import { cn } from '../../lib/cn.ts';
import { useDebounced, useFieldLock, useLocalStorage, useMediaQuery, useMeta } from '../../lib/hooks.ts';
import { useShortcut } from '../../lib/shortcuts.ts';
import { Button, Checkbox, EmptyState, Input, Select } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, Dialog, Popover } from '../../components/ui/overlays.tsx';
import type { Column } from '../../components/ui/DataTable.tsx';
import { customDisplay, UserSelect } from './form.tsx';
import { BulkEditDialog, type BulkEntity } from './BulkEdit.tsx';

/** List state kept in the URL so views are shareable and survive reloads. */
export function useListParams(defaults: { sort: string; pageSize?: number }) {
  const [sp, setSp] = useSearchParams();
  const get = (k: string) => sp.get(k) ?? '';
  const set = (patch: Record<string, string | number | null | undefined>, resetPage = true) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === '') next.delete(k); else next.set(k, String(v));
    }
    if (resetPage && !('page' in patch)) next.delete('page');
    setSp(next, { replace: true });
  };
  const page = Number(get('page')) || 1;
  const pageSize = Number(get('pageSize')) || defaults.pageSize || 25;
  const sort = get('sort') || defaults.sort;
  const params: Record<string, string> = {};
  // For the page only, not sent to the API: `view`, `cols` (both saved with saved views) and `stage` (which stage the
  // board shows on a phone).
  sp.forEach((v, k) => { if (!['view', 'cols', 'stage'].includes(k)) params[k] = v; });
  /** Whether any of these narrow the list. */
  const any = (...keys: string[]) => keys.some((k) => !!sp.get(k));
  return { sp, get, set, any, page, pageSize, sort, params: { ...params, page: String(page), pageSize: String(pageSize), sort } };
}

export function SearchBox({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [local, setLocal] = useState(value);
  const deb = useDebounced(local, 300);
  useEffect(() => { if (deb !== value) onChange(deb); }, [deb]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLocal(value); }, [value]);
  const input = useRef<HTMLInputElement>(null);
  useShortcut('/', () => { input.current?.focus(); input.current?.select(); });
  return (
    <div className="relative w-full sm:w-72 md:max-lg:w-56">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
      <Input ref={input} aria-label="Search" value={local} onChange={(e) => setLocal(e.target.value)} placeholder={placeholder} className={cn('pl-8', local ? 'pr-8' : 'pr-2')} />
      {local && <button type="button" aria-label="Clear search" onClick={() => { setLocal(''); onChange(''); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted"><X className="size-3.5" /></button>}
    </div>
  );
}

export function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-auto min-w-36">
      <option value="">{label}: all</option>
      {options.map((o) => <option key={o.value} value={o.value}>{label}: {o.label}</option>)}
    </Select>
  );
}

/** Download the list as CSV with the current filters, search and sort. */
export function ExportLink({ path, params }: { path: string; params: Record<string, string | undefined> }) {
  const { page: _p, pageSize: _s, ...rest } = params;
  void _p; void _s;
  return (
    <a href={`/api/v1${path}${qsOf({ ...rest, format: 'csv' })}`} download title="Download these records as a CSV file (up to 50,000 rows; the audit log notes when the limit is reached)"
      className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-control)] border border-base surface px-3 text-[13px] font-medium hover:bg-[var(--surface-2)]">
      <Download className="size-4" />Export
    </a>
  );
}

/** For a list the search and filters (`keys`) leave empty: "No products match", and a way back. */
export function NoMatches({ what, icon, lp, keys }: { what: string; icon: ReactNode; lp: ReturnType<typeof useListParams>; keys: string[] }) {
  return <EmptyState icon={icon} title={`No ${what} match your search and filters`}
    action={<Button onClick={() => lp.set(Object.fromEntries(keys.map((k) => [k, null])))}>Clear search and filters</Button>} />;
}

export function Toolbar({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-lg:basis-full">{children}</div>
      {right && <div className="flex min-w-0 flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

const BULK_ENTITY: Record<string, BulkEntity> = { contacts: 'contact', companies: 'company', leads: 'lead', deals: 'deal' };

/** Bulk actions shown when rows are selected. */
export function BulkBar({ entityPath, selected, clear, canDelete, canEdit }: { entityPath: string; selected: Set<number>; clear: () => void; canDelete: boolean; canEdit: boolean }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [assign, setAssign] = useState(false);
  const [edit, setEdit] = useState(false);
  const [owner, setOwner] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useFieldLock();
  const entity = BULK_ENTITY[entityPath];
  if (!selected.size) return null;
  const runAll = async (fn: (id: number) => Promise<unknown>, ok: string) => {
    setBusy(true);
    // A few at a time: a full page is 100 records, and other people are using the server too.
    const ids = [...selected]; const results: PromiseSettledResult<unknown>[] = [];
    for (let i = 0; i < ids.length; i += 8) results.push(...await Promise.allSettled(ids.slice(i, i + 8).map(fn)));
    const failed = results.filter((r) => r.status === 'rejected');
    setBusy(false);
    qc.invalidateQueries();
    if (failed.length) toast.error(`${failed.length} of ${results.length} failed: ${errorMessage((failed[0] as PromiseRejectedResult).reason)}`);
    else toast.success(ok);
    clear(); setConfirm(false); setAssign(false); setEdit(false);
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm dark:border-brand-600/40 dark:bg-brand-600/10">
      <span className="font-medium">{selected.size} selected</span>
      {canEdit && !(entity && locked(entity, 'ownerId')) && <Button size="sm" icon={<UserRound className="size-3.5" />} onClick={() => setAssign(true)}>Change owner</Button>}
      {canEdit && entity && <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setEdit(true)}>Edit field</Button>}
      {canDelete && <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirm(true)}>Delete</Button>}
      <Button size="sm" variant="ghost" onClick={clear}>Clear</Button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} danger loading={busy} title={`Delete ${plural(selected.size, 'record')}?`}
        description="They go to the recycle bin and can be restored for 30 days." confirmLabel="Delete"
        onConfirm={() => runAll((id) => api.del(`/${entityPath}/${id}`), `${selected.size} moved to the recycle bin`)} />
      <Dialog open={assign} onOpenChange={setAssign} title="Change owner" size="sm"
        footer={<><Button onClick={() => setAssign(false)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!owner} onClick={() => runAll((id) => api.patch(`/${entityPath}/${id}`, { ownerId: owner }), 'Owner updated')}>Apply</Button></>}>
        <UserSelect value={owner} onChange={setOwner} allowEmpty emptyLabel="Choose a person" />
      </Dialog>
      {edit && entity && <BulkEditDialog entity={entity} count={selected.size} busy={busy} onClose={() => setEdit(false)}
        onApply={(patch, label) => runAll((id) => api.patch(`/${entityPath}/${id}`, patch), `${label} updated on ${plural(selected.size, 'record')}`)} />}
    </div>
  );
}

/** Board or list: what the address says, else what was chosen last on this device. */
export function useLayoutChoice(entity: 'deal' | 'lead', lp: ReturnType<typeof useListParams>) {
  const [last, setLast] = useLocalStorage<'board' | 'list'>(`layout-${entity}`, 'board');
  const asked = lp.get('view');
  // An address that names a stage comes from a phone's board: only the board can show it.
  const view = asked === 'list' || asked === 'board' ? asked : lp.get('stage') ? 'board' : last;
  const setView = (v: 'board' | 'list') => { setLast(v); lp.set(v === 'list' ? { view: v, stage: null } : { view: v }); };
  return [view, setView] as const;
}

/** On a phone there is no heading above a value: "Delivery area Toul Kork". */
export const Labelled = ({ label, children }: { label: string; children: ReactNode }) => <span><span className="text-muted">{label}</span> {children}</span>;

type WithCustom = { id: number; custom?: Record<string, unknown> | null };
/** The custom fields of a record, as columns to choose. */
function useCustomColumns<T extends { id: number }>(entity: string): Column<T>[] {
  const { data } = useMeta();
  const name = (id: number) => data?.users.find((u) => u.id === id)?.name ?? '—';
  return (data?.fields ?? []).filter((d) => d.entityType === entity && d.isActive).map((d) => ({
    key: `custom.${d.key}`, header: d.label, extra: true, align: d.type === 'number' || d.type === 'money' ? 'right' as const : undefined, className: 'max-w-[14rem]',
    cell: (r) => { const text = customDisplay(d, (r as WithCustom).custom?.[d.key], name); return <span className={cn('block truncate', text === '—' && 'text-muted')} title={text}>{text}</span>; },
    onPhone: (r) => { const text = customDisplay(d, (r as WithCustom).custom?.[d.key], name); return text !== '—' && <Labelled label={d.label}>{text}</Labelled>; },
  }));
}

/**
 * Which columns a list shows: the address (`cols=key,key`, so saved views and links keep it), else what was chosen last
 * on this device, else all but the `extra` ones. The first `fixed` columns (the record name) always show. Custom fields
 * are offered as well. Returns the columns to render, the "Columns" button for the toolbar,
 * and what to ask the API for.
 */
export function useColumnChoice<T extends { id: number }>(entity: 'contact' | 'company' | 'lead' | 'deal', lp: ReturnType<typeof useListParams>, own: Column<T>[], fixed = 1) {
  const [last, setLast] = useLocalStorage<string | null>(`cols-${entity}`, null);
  const phone = useMediaQuery('(max-width: 767.98px)');
  const columns = [...own, ...useCustomColumns<T>(entity)];
  const raw = lp.get('cols') || last;
  const chosen = raw ? new Set(raw.split(',')) : null;
  const visible = columns.filter((c, i) => i < fixed || (chosen ? chosen.has(c.key) : !c.extra));
  const setKeys = (keys: string[]) => {
    const optional = columns.slice(fixed);
    const usual = optional.every((c) => keys.includes(c.key) !== !!c.extra);
    const cols = usual ? null : optional.map((c) => c.key).filter((k) => keys.includes(k)).join(',') || '-';
    setLast(cols);
    lp.set({ cols }, false);
  };
  // A phone offers what it can show: the columns under the name, and those a person asks for.
  const picker = <ColumnPicker columns={phone ? columns.filter((c) => !c.hideOnMobile) : columns} fixed={fixed} visible={visible.map((c) => c.key)} onChange={setKeys} />;
  /** Saved with a view, the choice belongs to that view and is no longer the usual one here. */
  const forget = () => setLast(null);
  return { visible, picker, forget, ask: visible.some((c) => c.key.startsWith('custom.')) ? { custom: '1' } : {} };
}

function ColumnPicker<T>({ columns, fixed, visible: shown, onChange: save }: { columns: Column<T>[]; fixed: number; visible: string[]; onChange: (keys: string[]) => void }) {
  // The list follows the address a moment later; the ticks must not wait for it, or a quick second click undoes the first.
  const [visible, setVisible] = useState(shown);
  const [seen, setSeen] = useState(shown.join());
  if (seen !== shown.join()) { setSeen(shown.join()); setVisible(shown); }
  const onChange = (keys: string[]) => { setVisible(keys); save(keys); };
  const usual = columns.filter((c) => !c.extra), extra = columns.filter((c) => c.extra);
  const hidden = usual.filter((c) => !visible.includes(c.key)).length;
  const box = (c: Column<T>) => (
    <div key={c.key}><Checkbox label={<span className="break-words">{c.label ?? (typeof c.header === 'string' ? c.header : c.key)}</span>} checked={visible.includes(c.key)} disabled={columns.indexOf(c) < fixed}
      onChange={(v) => onChange(v ? [...visible, c.key] : visible.filter((k) => k !== c.key))} /></div>
  );
  return (
    <Popover label="Columns" align="end" className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-64 overflow-y-auto"
      trigger={<Button icon={<Columns3 className="size-4" />} aria-label={`Columns${hidden ? ` (${hidden} hidden)` : ''}`} title={hidden ? `${plural(hidden, 'column')} hidden` : undefined}>
        Columns{hidden ? <span className="size-1.5 rounded-full bg-brand-500" aria-hidden="true" /> : null}</Button>}>
      <fieldset className="space-y-2"><legend className="mb-1 text-[13px] font-medium">Show columns</legend>{usual.map(box)}</fieldset>
      {extra.length > 0 && <fieldset className="mt-3 space-y-2 border-t border-base pt-3"><legend className="sr-only">More columns</legend>{extra.map(box)}</fieldset>}
      {(hidden > 0 || extra.some((c) => visible.includes(c.key))) && <Button size="sm" variant="ghost" className="mt-2 w-full" onClick={() => onChange(usual.map((c) => c.key))}>Usual columns</Button>}
    </Popover>
  );
}
