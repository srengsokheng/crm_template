import { Switch } from '../../components/ui/controls.tsx';
import { useState } from 'react';
import { DICTIONARY_KINDS, DICTIONARY_LABELS, dictionaryUpdateSchema, type DictionaryKind } from '@crm/shared';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { useMeta } from '../../lib/hooks.ts';
import { Card, IconButton } from '../../components/ui/primitives.tsx';
import { ConfirmDialog } from '../../components/ui/overlays.tsx';
import { AdminOnly } from './SettingsLayout.tsx';
import { check } from '../records/form.tsx';
import { AddOne, SaveOnLeave, useSave } from './inline.tsx';

const wrongName = (label: string) => check(dictionaryUpdateSchema, { label }).label;

export function DictionariesSettings() {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const [kind, setKind] = useState<DictionaryKind | 'product_category'>('lead_source');
  const save = useSave('meta');
  const items = (meta?.dictionaries ?? []).filter((d) => d.kind === kind);
  const call = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); qc.invalidateQueries({ queryKey: ['meta'] }); if (ok) toast.success(ok); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <AdminOnly>
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
        <nav className="flex gap-1 overflow-x-auto md:flex-col" aria-label="Lists">
          {[...DICTIONARY_KINDS, 'product_category' as const].map((k) => (
            <button key={k} type="button" onClick={() => setKind(k)} aria-current={k === kind ? 'true' : undefined} className={cn('whitespace-nowrap rounded-md px-3 py-2 text-left text-[13px] font-medium', k === kind ? 'bg-[var(--surface-2)] text-[var(--text)]' : 'text-muted hover:text-[var(--text)]')}>{k === 'product_category' ? 'Product categories' : DICTIONARY_LABELS[k]}</button>
          ))}
        </nav>
        {kind === 'product_category' ? <ProductCategories /> : (
        <Card title={DICTIONARY_LABELS[kind]} padded={false}>
          <ul className="divide-y divide-[var(--border)]">
            {items.map((d) => (
              <li key={d.id} className="flex items-start gap-3 px-4 py-2">
                <SaveOnLeave label="Name" className="min-w-0 flex-1" inputClassName="w-full" maxLength={100} value={d.label} wrong={wrongName} onSave={(label) => save(() => api.patch(`/dictionaries/${d.id}`, { label }), 'Saved')} />
                <Switch checked={d.isActive} onChange={(v) => call(() => api.patch(`/dictionaries/${d.id}`, { isActive: v }), v ? 'Option turned on' : 'Option hidden from new records')} label={`${d.label} in use`} hideLabel />
              </li>
            ))}
          </ul>
          <AddOne key={kind} small label="New option" button="Add" className="border-t border-base px-4 py-3" onAdd={(label) => save(() => api.post('/dictionaries', { kind, label }), 'Option added')} />
        </Card>
        )}
      </div>
    </AdminOnly>
  );
}

/** Product categories: add, rename (on leaving the field), delete (products keep existing, without a category). */
function ProductCategories() {
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const save = useSave('meta', 'products');
  const [deleting, setDeleting] = useState<{ id: number; name: string } | null>(null);
  const cats = meta?.productCategories ?? [];
  const call = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); qc.invalidateQueries({ queryKey: ['meta'] }); qc.invalidateQueries({ queryKey: ['products'] }); if (ok) toast.success(ok); return true; }
    catch (e) { toast.error(errorMessage(e)); return false; }
  };
  return (
    <Card title="Product categories" padded={false}>
      {cats.length === 0
        ? <p className="px-4 py-5 text-sm text-muted">No categories yet. Add some to group your products and filter the product list.</p>
        : (
          <ul className="divide-y divide-[var(--border)]">
            {cats.map((c) => (
              <li key={c.id} className="flex items-start gap-3 px-4 py-2">
                <SaveOnLeave label={`Category name: ${c.name}`} className="min-w-0 flex-1" inputClassName="w-full" maxLength={100} value={c.name} wrong={wrongName} onSave={(name) => save(() => api.patch(`/product-categories/${c.id}`, { name }), 'Saved')} />
                <IconButton label={`Delete ${c.name}`} onClick={() => setDeleting(c)}><Trash2 className="size-4" /></IconButton>
              </li>
            ))}
          </ul>
        )}
      <AddOne small label="New category" button="Add" className="border-t border-base px-4 py-3" onAdd={(name) => save(() => api.post('/product-categories', { name }), 'Category added')} />
      <ConfirmDialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} danger confirmLabel="Delete category" title={`Delete “${deleting?.name ?? ''}”?`}
        description="Products in this category are kept; they just won’t have a category any more."
        onConfirm={async () => { if (await call(() => api.del(`/product-categories/${deleting!.id}`), 'Category deleted')) setDeleting(null); }} />
    </Card>
  );
}
