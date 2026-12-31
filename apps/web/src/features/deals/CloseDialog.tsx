import { useState, type FormEvent } from 'react';
import { useDict } from '../../lib/hooks.ts';
import { Button, Field, Select, Textarea } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { useForm } from '../records/form.tsx';

/** Asks for a reason when a deal is lost (or a lead disqualified). */
export function ReasonDialog({ open, onCancel, onConfirm, kind = 'lost_reason', title = 'Mark deal as lost', confirmLabel = 'Mark as lost' }: {
  open: boolean; onCancel: () => void; onConfirm: (v: { reasonId: number | null; note: string }) => Promise<void>; kind?: string; title?: string; confirmLabel?: string;
}) {
  const reasons = useDict(kind);
  const f = useForm({ reasonId: null as number | null, note: '' }, (v): Record<string, string> => (reasons.length && !v.reasonId ? { reasonId: 'Choose a reason' } : {}));
  const { reasonId, note } = f.values;
  const [busy, setBusy] = useState(false);
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    const wrong = f.check();
    if (wrong.reasonId) { f.refuse(wrong); return; }
    setBusy(true);
    try { await onConfirm({ reasonId, note }); f.reset(); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onCancel()} title={title} description="Recording why helps you spot patterns in your reports." size="sm"
      footer={<>
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" form="reason-form" variant="danger" loading={busy}>{confirmLabel}</Button>
      </>}>
      <form id="reason-form" {...f.bind} onSubmit={confirm} className="space-y-3" noValidate>
        <Field label="Reason" required={reasons.length > 0} htmlFor="reason" name="reasonId" error={f.errors.reasonId}>
          <Select id="reason" value={reasonId ?? ''} onChange={(e) => f.set('reasonId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Choose a reason…</option>
            {reasons.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
        </Field>
        <Field label="Comment" htmlFor="reason-note" name="note" error={f.errors.note}><Textarea id="reason-note" rows={2} maxLength={1000} value={note} onChange={(e) => f.set('note', e.target.value)} placeholder="Optional details" /></Field>
      </form>
    </Dialog>
  );
}
