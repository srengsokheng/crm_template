import { activityCreateSchema } from '@crm/shared';
import { api } from '../../lib/api.ts';
import { fromLocalInput, toLocalInput } from '../../lib/format.ts';
import { useAction, useMe } from '../../lib/hooks.ts';
import type { Activity } from '../../lib/types.ts';
import { Button, Field, Input, Select, Textarea } from '../../components/ui/primitives.tsx';
import { Drawer } from '../../components/ui/overlays.tsx';
import { EntityPicker, type PickerItem } from '../../components/ui/EntityPicker.tsx';
import { check, UserSelect, useForm } from '../records/form.tsx';

const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.toISOString(); };

export function ActivityForm({ open, onClose, defaults }: { open: boolean; onClose: () => void; defaults?: Record<string, unknown> }) {
  const { data: me } = useMe();
  const editing = defaults?.activity as Activity | undefined;
  const f = useForm({
    kind: editing?.kind ?? 'task' as Activity['kind'], subject: editing?.subject ?? '', description: editing?.description ?? '',
    dueAt: editing ? editing.dueAt ?? '' : tomorrow9(), priority: editing?.priority ?? 'normal', assigneeId: editing?.assigneeId ?? me?.user.id ?? null as number | null,
    reminder: editing ? '' : '15', deal: null as PickerItem | null, contact: (defaults?.contact as PickerItem | undefined) ?? null as PickerItem | null,
  }, (x) => check(activityCreateSchema, { kind: x.kind, subject: x.subject, description: x.description, priority: x.priority }));
  const v = f.values;
  const tells = !!editing?.booking && ((editing.dueAt ?? '') !== v.dueAt || editing.assigneeId !== v.assigneeId);
  const save = useAction(() => {
    // Only what was changed here: a customer may have moved their booking while this was open.
    const same = (k: 'dueAt' | 'assigneeId') => !!editing && (editing[k] ?? null) === (v[k] || null);
    const body = {
      kind: v.kind, subject: v.subject, description: v.description || null, priority: v.priority,
      ...(same('dueAt') ? {} : { dueAt: v.dueAt || null }), ...(same('assigneeId') ? {} : { assigneeId: v.assigneeId }),
      ...(v.reminder !== '' ? { reminderMinutesBefore: v.dueAt ? Number(v.reminder) : null } : {}),
    };
    if (editing) return api.patch(`/activities/${editing.id}`, body);
    const links = [v.deal && { entityType: 'deal', entityId: v.deal.id }, v.contact && { entityType: 'contact', entityId: v.contact.id }].filter(Boolean);
    return api.post('/activities', { ...body, links });
  }, {
    success: tells ? `Saved — ${editing!.booking!.name} gets an email` : editing ? 'Activity updated' : 'Activity scheduled', invalidate: [['activities'], ['activity-counts'], ['timeline'], ['dashboard']],
    onSuccess: () => onClose(), onError: f.fromError,
  });
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()} title={editing ? 'Edit activity' : 'New activity'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)}>{tells ? 'Save and email' : editing ? 'Save' : 'Schedule'}</Button></>}>
      <form {...f.bind} className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        {editing?.booking && (
          <p className="rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm"><span className="font-medium">{editing.booking.name} booked this online.</span> If you change the time or the person, they get an email with the new details.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type" htmlFor="a-kind" name="kind" error={f.errors.kind}><Select id="a-kind" value={v.kind} onChange={(e) => f.set('kind', e.target.value as Activity['kind'])}>
            {['task', 'call', 'meeting', 'email', 'deadline'].map((k) => <option key={k} value={k} className="capitalize">{k[0].toUpperCase() + k.slice(1)}</option>)}</Select></Field>
          <Field label="Priority" htmlFor="a-pri" name="priority" error={f.errors.priority}><Select id="a-pri" value={v.priority} onChange={(e) => f.set('priority', e.target.value as Activity['priority'])}>
            <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Select></Field>
        </div>
        <Field label="Subject" required htmlFor="a-subj" error={f.errors.subject} name="subject"><Input id="a-subj" autoFocus value={v.subject} onChange={(e) => f.set('subject', e.target.value)} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Due" htmlFor="a-due" error={f.errors.dueAt} name="dueAt"><Input id="a-due" type="datetime-local" value={toLocalInput(v.dueAt)} onChange={(e) => f.set('dueAt', fromLocalInput(e.target.value) ?? '')} /></Field>
          <Field label="Reminder" htmlFor="a-rem" name="reminder" error={f.errors.reminder}><Select id="a-rem" value={v.reminder} onChange={(e) => f.set('reminder', e.target.value)}>
            {editing && <option value="">Keep current</option>}
            <option value="0">At due time</option><option value="15">15 min before</option><option value="60">1 hour before</option><option value="1440">1 day before</option></Select></Field>
        </div>
        <Field label="Assigned to" htmlFor="a-user" error={f.errors.assigneeId} name="assigneeId"><UserSelect id="a-user" value={v.assigneeId} onChange={(x) => f.set('assigneeId', x)} /></Field>
        {!editing && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Related deal"><EntityPicker entity="deals" value={v.deal} onChange={(x) => f.set('deal', x)} placeholder="Optional" /></Field>
            <Field label="Related contact"><EntityPicker entity="contacts" value={v.contact} onChange={(x) => f.set('contact', x)} placeholder="Optional" /></Field>
          </div>
        )}
        <Field label="Details" htmlFor="a-desc" name="description" error={f.errors.description}><Textarea id="a-desc" value={v.description} onChange={(e) => f.set('description', e.target.value)} /></Field>
        <button type="submit" className="hidden" />
      </form>
    </Drawer>
  );
}
