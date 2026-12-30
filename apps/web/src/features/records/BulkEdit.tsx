import { useId, useState, type ReactNode } from 'react';
import { checkCustomValue } from '@crm/shared';
import { plural } from '../../lib/format.ts';
import { useFieldLock, useFields } from '../../lib/hooks.ts';
import type { FieldDef } from '../../lib/types.ts';
import { Button, Field, Input, Select } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { CustomFieldInput, DictSelect, LanguageSelect, useForm } from './form.tsx';

export type BulkEntity = 'contact' | 'company' | 'lead' | 'deal';
type Editor = (p: { id: string; value: unknown; onChange: (v: unknown) => void }) => ReactNode;
interface BulkField { key: string; label: string; required?: boolean; def?: FieldDef; input: Editor }

const dict = (key: string, label: string, kind: string): BulkField => ({
  key, label, input: ({ id, value, onChange }) => <DictSelect id={id} kind={kind} value={value as number | null} onChange={onChange} />,
});
const language = (entity: 'contact' | 'company'): BulkField => ({
  key: 'language', label: 'Language', input: ({ id, value, onChange }) => <LanguageSelect id={id} entity={entity} value={value as string | null} onChange={onChange} />,
});
const visibility: BulkField = {
  key: 'visibility', label: 'Visibility', required: true,
  input: ({ id, value, onChange }) => (
    <Select id={id} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Choose who can see them</option><option value="shared">Shared</option><option value="private">Private (owner &amp; admins)</option>
    </Select>
  ),
};
/** The fields worth setting on many records at once; names, amounts and contact details belong to one record. */
const FIELDS: Record<BulkEntity, BulkField[]> = {
  contact: [dict('typeId', 'Type', 'contact_type'), dict('sourceId', 'Source', 'lead_source'), language('contact'), visibility],
  company: [dict('typeId', 'Type', 'company_type'), dict('industryId', 'Industry', 'industry'), dict('sizeId', 'Size', 'company_size'), language('company'), visibility],
  lead: [dict('sourceId', 'Source', 'lead_source'), visibility],
  deal: [
    { key: 'expectedCloseDate', label: 'Expected close', input: ({ id, value, onChange }) => <Input id={id} type="date" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)} /> },
    dict('dealTypeId', 'Deal type', 'deal_type'), dict('sourceId', 'Source', 'lead_source'), visibility,
  ],
};

const customField = (def: FieldDef): BulkField => ({
  key: `custom.${def.key}`, label: def.label, def, required: def.required === 'always',
  input: ({ id, value, onChange }) => {
    // A tick box can't say "nothing chosen yet", so yes/no fields get a list here.
    if (def.type === 'boolean') {
      return (
        <Select id={id} value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value ? e.target.value === 'yes' : null)}>
          <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
        </Select>
      );
    }
    if (def.type === 'multiselect') return <div role="group" aria-label={def.label}><CustomFieldInput def={def} value={value} onChange={onChange} /></div>;
    return <CustomFieldInput id={id} def={def} value={value} onChange={onChange} />;
  },
});

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

/** Set one field to the same value on every selected record. Rights and required fields are checked by the server, per record. */
export function BulkEditDialog({ entity, count, busy, onClose, onApply }: {
  entity: BulkEntity; count: number; busy: boolean; onClose: () => void; onApply: (patch: Record<string, unknown>, label: string) => void;
}) {
  const locked = useFieldLock();
  const custom = useFields(entity);
  const id = useId();
  const [key, setKey] = useState('');
  const open = (f: BulkField) => !locked(entity, f.key);
  const own = FIELDS[entity].filter(open);
  const extra = custom.map(customField).filter(open);
  const field = [...own, ...extra].find((f) => f.key === key);
  const f = useForm({ value: null as unknown }, ({ value: v }): Record<string, string> => {
    const r = field?.def && !isEmpty(v) ? checkCustomValue(field.def, v) : null;
    return r && !r.ok ? { value: r.message } : {};
  });
  const { value } = f.values, empty = isEmpty(value);
  const records = plural(count, 'record');
  const apply = () => {
    if (!field || (empty && field.required)) return;
    const wrong = f.check();
    if (wrong.value) { f.refuse(wrong); return; }
    const v = empty ? null : value;
    onApply(key.startsWith('custom.') ? { custom: { [key.slice(7)]: v } } : { [key]: v }, field.label);
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }} title={`Edit a field on ${records}`} size="sm"
      description="All of them get the same value. The old values stay in each record’s history."
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant={field && empty && !field.required ? 'danger' : 'primary'} loading={busy} disabled={!field || (empty && field.required)} onClick={apply}>
          {field && empty && !field.required ? `Empty it on ${records}` : `Change ${records}`}
        </Button>
      </>}>
      <div {...f.bind} className="space-y-4">
        <Field label="Field" htmlFor={`${id}-field`}>
          <Select id={`${id}-field`} value={key} onChange={(e) => { setKey(e.target.value); f.reset(); }}>
            <option value="">Choose a field</option>
            {own.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            {extra.length > 0 && <optgroup label="Custom fields">{extra.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>}
          </Select>
        </Field>
        {field && (
          <Field label="New value" htmlFor={`${id}-value`} name="value" required={field.required} error={f.errors.value}
            hint={empty && !field.required ? `Nothing chosen: this empties “${field.label}” on all of them.` : undefined}>
            <div key={field.key}>{field.input({ id: `${id}-value`, value, onChange: (v) => f.set('value', v) })}</div>
          </Field>
        )}
      </div>
    </Dialog>
  );
}
