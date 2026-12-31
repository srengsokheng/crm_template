import { useEffect, useId, useState, type FocusEvent } from 'react';
import { toast } from 'sonner';
import { ct, lineAmount, lineItemsSchema, sumRows, type LineInput } from '@crm/shared';
import { Package, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { money } from '../../lib/format.ts';
import { useUnsaved } from '../../lib/unsaved.ts';
import type { LineItem } from '../../lib/types.ts';
import { Button, Card, Field, IconButton, Input, Select } from '../../components/ui/primitives.tsx';
import { EntityPicker } from '../../components/ui/EntityPicker.tsx';
import { check, useForm } from '../records/form.tsx';

const blank = (): LineItem => ({ productId: null, name: '', unitPrice: '0', quantity: 1, unit: 'pcs', discountType: null, discountValue: null, taxRate: null, taxIncluded: false });
/** Nothing was filled in: left out when saving. A row with a price but no name is a mistake, not nothing. */
const isBlank = (r: LineItem) => JSON.stringify({ ...blank(), ...r, name: r.name.trim() }) === JSON.stringify(blank());
/** As people write it: 3, not the 3.000 of the database. */
const tidy = (r: LineItem): LineItem => ({ ...r, quantity: Number(r.quantity), discountValue: r.discountType ? Number(r.discountValue) : null, taxRate: r.taxRate === null ? null : Number(r.taxRate) });
/** What a cell adds to the totals while it is typed: half a number, or none, counts as 0. */
const num = (v: string | number | null) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Editable product rows with live totals; the server recomputes and stores the authoritative values. */
export function LineItemsEditor({ items, currency, canEdit, onSave, onDirty, typedAmount, onFollow, title = 'Products' }: {
  items: LineItem[]; currency: string; canEdit: boolean; onSave: (items: LineItem[]) => Promise<void>; title?: string;
  /** Rows were changed and aren't saved yet. */ onDirty?: (dirty: boolean) => void;
  /** A deal's amount that was typed in instead of added up, and what makes it follow the products. */ typedAmount?: string | null; onFollow?: () => void;
}) {
  const f = useForm({ items }, (v) => check(lineItemsSchema, { items: itemsPayload(v.items) }));
  const { setValues, setErrors } = f, rows = f.values.items;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const id = useId();
  useEffect(() => { if (!editing) setValues({ items: items.map(tidy) }); }, [items, editing, setValues]);
  const norm = (r: LineItem) => ({ unitPrice: num(r.unitPrice), quantity: num(r.quantity), discountType: r.discountType, discountValue: num(r.discountValue), taxRate: num(r.taxRate), taxIncluded: r.taxIncluded });
  /** Typing replaces the number that is there. */
  const all = { onFocus: (e: FocusEvent<HTMLInputElement>) => e.target.select() };
  const update = (i: number, patch: Partial<LineItem>) => f.set('items', rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const before = JSON.stringify(items.map(tidy));
  const dirty = editing && JSON.stringify(rows.filter((r) => !isBlank(r))) !== before;
  useUnsaved(dirty);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  const stop = () => { setEditing(false); setErrors({}); };
  const cancel = () => {
    if (dirty) toast('Changes thrown away', { duration: 10_000, action: { label: 'Undo', onClick: () => { setEditing(true); setValues({ items: rows }); } } });
    stop();
  };
  const total = sumRows(items.map(norm)).at(-1)?.amount ?? '0';
  const save = async () => {
    const kept = rows.filter((r) => !isBlank(r));
    setSaving(true); setValues({ items: kept }); setErrors({});
    try { await onSave(kept); stop(); }
    catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  return (
    <Card title={`${title} (${items.length})`} padded={false}
      actions={canEdit && !editing && <Button size="sm" variant="ghost" icon={items.length ? <Pencil className="size-3.5" /> : <Plus className="size-3.5" />} onClick={() => { setEditing(true); if (!rows.length) setValues({ items: [blank()] }); }}>{items.length ? 'Edit' : 'Add'}</Button>}>
      {!editing ? (
        items.length ? (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted"><tr><th className="px-4 py-2 font-medium">Item</th><th className="px-2 py-2 text-right font-medium">Qty</th><th className="px-2 py-2 text-right font-medium">Price</th><th className="px-4 py-2 text-right font-medium">Amount</th></tr></thead>
              <tbody className="divide-y divide-[var(--border)]">
                {items.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2"><div className="font-medium">{r.name}</div>
                      <div className="text-xs text-muted">{[r.discountType && Number(r.discountValue) > 0 ? `−${r.discountType === 'percent' ? `${Number(r.discountValue)}%` : money(String(r.discountValue), currency)}` : null, r.taxRate ? `tax ${Number(r.taxRate)}%${r.taxIncluded ? ' incl.' : ''}` : null].filter(Boolean).join(' · ')}</div></td>
                    <td className="whitespace-nowrap px-2 py-2 text-right tabular">{Number(r.quantity)} {r.unit}</td>
                    <td className="px-2 py-2 text-right tabular">{money(r.unitPrice, currency)}</td>
                    <td className="px-4 py-2 text-right font-medium tabular">{money(lineAmount(norm(r)), currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Totals lines={items.map(norm)} currency={currency} />
            {typedAmount != null && Number(typedAmount) !== Number(total) && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3 text-xs text-amber-700 dark:text-amber-300">
                <span>The deal says {money(typedAmount, currency)}, which was typed in and doesn’t follow these products.</span>
                {canEdit && onFollow && <Button size="sm" onClick={onFollow}>Use {money(total, currency)}</Button>}
              </div>
            )}
          </div>
        ) : <div className="flex items-center gap-2 px-4 py-4 text-sm text-muted"><Package className="size-4" />No {title.toLowerCase()} added.</div>
      ) : (
        <div {...f.bind} className="@container space-y-3 p-4">
          {rows.map((r, i) => {
            const cell = (k: keyof LineItem) => ({ name: `items.${i}.${k}`, htmlFor: `${id}-${i}-${k}`, error: f.errors[`items.${i}.${k}`] });
            return (
              <div key={i} role="group" aria-label={`Row ${i + 1}`} className="space-y-3 rounded-lg border border-base p-3">
                <div className="flex gap-2">
                  <Field label="Item" className="min-w-0 flex-1" {...cell('name')}>
                    <EntityPicker id={`${id}-${i}-name`} entity="products" value={r.name ? { id: r.productId ?? -1, label: r.name } : null}
                      placeholder="Search products or type a name"
                      onChange={(p) => update(i, p ? { productId: p.id, name: p.label, unitPrice: String(p.raw?.unitPrice ?? r.unitPrice), unit: String(p.raw?.unit ?? 'pcs'), taxRate: (p.raw?.taxRate as string) ?? null, taxIncluded: Boolean(p.raw?.taxIncluded) } : { productId: null, name: '' })}
                      onCreate={(text) => update(i, { productId: null, name: text })} />
                  </Field>
                  <IconButton label="Remove row" className="mt-6" onClick={() => f.set('items', rows.filter((_, j) => j !== i))}><Trash2 className="size-4" /></IconButton>
                </div>
                <div className="grid grid-cols-2 items-start gap-3 @xl:grid-cols-[5rem_minmax(0,1fr)_minmax(10.5rem,1.3fr)_4.5rem_minmax(0,0.9fr)]">
                  <Field label="Qty" {...cell('quantity')}><Input id={`${id}-${i}-quantity`} type="number" min="0" step="any" {...all} value={r.quantity} onChange={(e) => update(i, { quantity: e.target.value })} /></Field>
                  <Field label="Unit price" {...cell('unitPrice')}><Input id={`${id}-${i}-unitPrice`} inputMode="decimal" {...all} value={r.unitPrice} onChange={(e) => update(i, { unitPrice: e.target.value })} /></Field>
                  <Field label="Discount" className="col-span-2 @xl:col-span-1" {...cell('discountValue')}>
                    <div className="flex"><Input id={`${id}-${i}-discountValue`} inputMode="decimal" {...all} className="w-full min-w-0 rounded-r-none" value={r.discountValue ?? ''} onChange={(e) => update(i, { discountValue: e.target.value, discountType: r.discountType ?? 'percent' })} />
                      <Select aria-label="Discount type" className="w-[4.5rem] shrink-0 rounded-l-none border-l-0 pl-2! pr-1!" value={r.discountType ?? 'percent'} onChange={(e) => update(i, { discountType: e.target.value as 'percent' | 'amount' })}><option value="percent">%</option><option value="amount">{currency}</option></Select></div>
                  </Field>
                  <Field label="Tax %" {...cell('taxRate')}><Input id={`${id}-${i}-taxRate`} inputMode="decimal" {...all} value={r.taxRate ?? ''} onChange={(e) => update(i, { taxRate: e.target.value || null })} /></Field>
                  <div className="space-y-1.5 text-right"><div className="text-[13px] font-medium">Amount</div><div className="flex h-9 items-center justify-end text-sm font-semibold tabular">{money(lineAmount(norm(r)), currency)}</div></div>
                </div>
              </div>
            );
          })}
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => f.set('items', [...rows, blank()])}>Add row</Button>
          <Totals lines={rows.map(norm)} currency={currency} />
          <div className="flex justify-end gap-2">
            <Button onClick={cancel}>Cancel</Button>
            <Button variant="primary" loading={saving} onClick={save}>Save {title.toLowerCase()}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

/** The same rows as on the customer's page and in the PDF. */
function Totals({ lines, currency }: { lines: LineInput[]; currency: string }) {
  return (
    <dl className="ml-auto max-w-xs space-y-1 px-4 py-3 text-sm">
      {sumRows(lines).map((r) => (
        <div key={r.key} className={cn('flex justify-between', r.key === 'total' ? 'border-t border-base pt-1 font-semibold' : 'text-muted')}><dt>{ct('en', r.key)}</dt><dd className="tabular">{money(r.amount, currency).replace('-', '−')}</dd></div>
      ))}
    </dl>
  );
}

/** The rows as the server takes them; what was typed stays as it is, so the server can refuse what is no number. */
export const itemsPayload = (items: LineItem[]) => items.map((r) => ({ productId: r.productId && r.productId > 0 ? r.productId : null, name: r.name, unitPrice: String(r.unitPrice || 0), quantity: r.quantity, unit: r.unit || 'pcs', discountType: r.discountType, discountValue: r.discountType ? r.discountValue || 0 : null, taxRate: r.taxRate === '' ? null : r.taxRate, taxIncluded: !!r.taxIncluded }));
export async function saveLineItems(path: string, items: LineItem[]) {
  await api.put(path, { items: itemsPayload(items) });
}
