import { useNavigate } from 'react-router';
import { leadCreateSchema, leadUpdateSchema } from '@crm/shared';
import { api } from '../../lib/api.ts';
import { useAction, useFields, useMe, usePipelines, useFieldLock } from '../../lib/hooks.ts';
import type { Method } from '../../lib/types.ts';
import { Button, Field, Input, Select, Textarea } from '../../components/ui/primitives.tsx';
import { Drawer } from '../../components/ui/overlays.tsx';
import { changes, check, clean, CustomFieldInput, DictSelect, DuplicateHint, useRequiredAt, MethodsEditor, methodsPayload, MoreFields, UserSelect, useForm } from '../records/form.tsx';

/** The lead as its page has it; passing one turns the drawer into "Edit lead" (stage stays on the stage bar). */
export interface LeadRecord {
  id: number; version: number; title: string; firstName: string | null; lastName: string | null; jobTitle: string | null; companyName: string | null;
  sourceId: number | null; sourceDetails: string | null; amount: string | null; stageId: number; ownerId: number; description: string | null;
  methods: Method[]; custom: Record<string, unknown>;
}

export function LeadForm({ open, onClose, defaults, record }: { open: boolean; onClose: () => void; defaults?: Record<string, unknown>; record?: LeadRecord }) {
  const { data: me } = useMe();
  const nav = useNavigate();
  const pipelines = usePipelines('lead');
  const pipeline = pipelines.find((p) => p.id === defaults?.pipelineId) ?? pipelines.find((p) => p.isDefault) ?? pipelines[0];
  const openStages = pipeline?.stages.filter((s) => s.kind === 'open') ?? [];
  const req = useRequiredAt();
  const defs = useFields('lead');
  const locked = useFieldLock();
  const initial = record ? {
    title: record.title, firstName: record.firstName ?? '', lastName: record.lastName ?? '', jobTitle: record.jobTitle ?? '', companyName: record.companyName ?? '',
    sourceId: record.sourceId, sourceDetails: record.sourceDetails ?? '', amount: record.amount ?? '', stageId: record.stageId as number | null,
    ownerId: record.ownerId as number | null, description: record.description ?? '',
    methods: record.methods.map(({ kind, label, value }) => ({ kind, label, value })) as Method[], custom: { ...record.custom } as Record<string, unknown>,
  } : {
    title: '', firstName: '', lastName: '', jobTitle: '', companyName: '', sourceId: null as number | null, sourceDetails: '',
    amount: '', stageId: (defaults?.stageId as number | undefined) ?? openStages[0]?.id ?? null, ownerId: me?.user.id ?? null as number | null,
    description: '',
    methods: [{ kind: 'email', label: 'work', value: '' }, { kind: 'phone', label: 'work', value: '' }] as Method[],
    custom: {} as Record<string, unknown>,
  };
  const payload = (x: typeof initial) => clean({
    title: x.title, firstName: x.firstName, lastName: x.lastName, jobTitle: x.jobTitle, companyName: x.companyName, sourceId: x.sourceId,
    sourceDetails: x.sourceDetails, amount: x.amount, pipelineId: pipeline?.id, stageId: x.stageId, ownerId: x.ownerId, description: x.description,
    methods: methodsPayload(x.methods), custom: x.custom,
  });
  const f = useForm(initial, (x) => check(record ? leadUpdateSchema : leadCreateSchema, payload(x), defs, (d) => req.isRequired(d, x.stageId)));
  const v = f.values;
  /** Edit: only the changed fields (never the stage), with the loaded version (409 if someone saved since). */
  const update = useAction(() => {
    const body: Record<string, unknown> = clean(changes(initial, v) as Record<string, unknown>);
    delete body.stageId;
    if ('methods' in body) body.methods = methodsPayload(v.methods);
    return Object.keys(body).length ? api.patch(`/leads/${record!.id}`, { ...body, version: record!.version }) : Promise.resolve(null);
  }, {
    success: 'Lead saved', invalidate: [['lead', record?.id], ['leads'], ['leads-board'], ['timeline', 'lead', record?.id]],
    onSuccess: () => onClose(),
    onError: f.fromError,
  });
  const create = useAction(() => api.post<{ id: number }>('/leads', payload(v)), {
    success: 'Lead created', invalidate: [['leads'], ['leads-board']],
    onSuccess: (r) => { onClose(); if (!defaults?.stay) nav(`/leads/${r.id}`); },
    onError: f.fromError,
  });
  const save = record ? update : create;
  /** Seldom needed for a new lead. */
  const more = (
    <MoreFields of="lead" form={f} all={!!record} fields={{ title: 'Lead title', jobTitle: 'Job title', stageId: 'Stage', ownerId: 'Owner' }} without={(k) => locked('lead', k)}>
      {!locked('lead', 'title') && <Field label="Lead title" htmlFor="l-title" error={f.errors.title} hint="Optional — e.g. “Website inquiry: 3 robotic arms”" name="title"><Input id="l-title" value={v.title} onChange={(e) => f.set('title', e.target.value)} /></Field>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Job title" htmlFor="l-job" name="jobTitle" error={f.errors.jobTitle}><Input id="l-job" value={v.jobTitle} onChange={(e) => f.set('jobTitle', e.target.value)} /></Field>
        {!record && <Field label="Stage" htmlFor="l-stage" name="stageId" error={f.errors.stageId}><Select id="l-stage" value={v.stageId ?? ''} onChange={(e) => f.set('stageId', Number(e.target.value))}>{openStages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
        {!locked('lead', 'ownerId') && <Field label="Owner" htmlFor="l-owner" name="ownerId" error={f.errors.ownerId}><UserSelect id="l-owner" value={v.ownerId} onChange={(x) => f.set('ownerId', x)} /></Field>}
      </div>
    </MoreFields>
  );
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()} title={record ? 'Edit lead' : 'New lead'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)}>{record ? 'Save changes' : 'Create lead'}</Button></>}>
      <form {...f.bind} className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        {!record && <p className="text-[13px] text-muted">Enter at least a name, a company or a phone/email. The title is filled in for you if left empty.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="First name" htmlFor="l-first" name="firstName" error={f.errors.firstName}><Input id="l-first" autoFocus value={v.firstName} onChange={(e) => f.set('firstName', e.target.value)} /></Field>
          <Field label="Last name" htmlFor="l-last" name="lastName" error={f.errors.lastName}><Input id="l-last" value={v.lastName} onChange={(e) => f.set('lastName', e.target.value)} /></Field>
          {!locked('lead', 'companyName') && <Field label="Company" htmlFor="l-co" name="companyName" error={f.errors.companyName}><Input id="l-co" value={v.companyName} onChange={(e) => f.set('companyName', e.target.value)} /></Field>}
        </div>
        <Field label="Email & phone"><MethodsEditor value={v.methods} onChange={(m) => f.set('methods', m)} errors={f.errors} kinds={['email', 'phone', 'website']} /></Field>
        {!record && <DuplicateHint emails={v.methods.filter((m) => m.kind === 'email').map((m) => m.value)} phones={v.methods.filter((m) => m.kind === 'phone').map((m) => m.value)}
          name={[v.firstName, v.lastName].filter(Boolean).join(' ')} companyName={v.companyName} />}
        <div className="grid gap-3 sm:grid-cols-2">
          {!locked('lead', 'sourceId') && <Field label="Source" htmlFor="l-src" name="sourceId" error={f.errors.sourceId}><DictSelect id="l-src" kind="lead_source" value={v.sourceId} onChange={(x) => f.set('sourceId', x)} /></Field>}
          {!locked('lead', 'amount') && <Field label="Estimated value" htmlFor="l-amt" error={f.errors.amount} name="amount"><Input id="l-amt" inputMode="decimal" placeholder="0.00" value={v.amount} onChange={(e) => f.set('amount', e.target.value)} /></Field>}
        </div>
        {!locked('lead', 'description') && <Field label="Notes" htmlFor="l-desc" name="description" error={f.errors.description}><Textarea id="l-desc" value={v.description} onChange={(e) => f.set('description', e.target.value)} /></Field>}
        {record && more}
        {defs.filter((d) => !locked('lead', `custom.${d.key}`)).map((d) => (
          <Field key={d.id} label={d.label} required={req.isRequired(d, v.stageId)} htmlFor={`lf-${d.key}`} error={f.errors[`custom.${d.key}`]} hint={d.helpText ?? undefined} name={`custom.${d.key}`}>
            <CustomFieldInput id={`lf-${d.key}`} def={d} value={v.custom[d.key]} onChange={(x) => f.set('custom', { ...v.custom, [d.key]: x })} />
          </Field>
        ))}
        {f.errors._ && <p className="text-sm text-rose-600">{f.errors._}</p>}
        {!record && more}
        <button type="submit" className="hidden" />
      </form>
    </Drawer>
  );
}
