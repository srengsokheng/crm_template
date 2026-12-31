import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { convertLeadSchema } from '@crm/shared';
import { AlertTriangle } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { usePipelines } from '../../lib/hooks.ts';
import type { FieldDef } from '../../lib/types.ts';
import { Button, Checkbox, Field, Input, Select, Spinner } from '../../components/ui/primitives.tsx';
import { RadioGroup } from '../../components/ui/controls.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { check, CustomFieldInput, useForm } from '../records/form.tsx';
import { requiredFromError, wrongCustom } from '../records/record.tsx';

interface Match { id: number; title: string; matchedOn: string }
interface Preview {
  contactName: string | null; companyName: string | null; contactMatches: Match[]; companyMatches: Match[];
  dealDefaults: { title: string; amount: string | null; pipelineId: number; stageId: number };
  dealRequiredFields: { key: string; label: string; type: string; options: { id: string; label: string }[] }[];
}

type PartyMode = { mode: 'create' } | { mode: 'existing'; id: number } | { mode: 'skip' };

interface Values extends Record<string, unknown> { contact: PartyMode; company: PartyMode; deal: { create: boolean; title: string; amount: string; pipelineId: number; stageId: number; custom: Record<string, unknown> } }
const BLANK: Values = { contact: { mode: 'create' }, company: { mode: 'create' }, deal: { create: true, title: '', amount: '', pipelineId: 0, stageId: 0, custom: {} } };
const toBody = ({ contact, company, deal }: Values) => ({ contact, company, deal: deal.create ? { ...deal, title: deal.title || null, amount: deal.amount || null } : { create: false } });
/** The deal's own fields are part of `deal` here; the server names them as on a deal. */
const inDeal = (found: Record<string, string>) => Object.fromEntries(Object.entries(found).map(([k, m]) => [k.startsWith('custom.') ? `deal.${k}` : k, m]));

export function ConvertDialog({ leadId, open, onClose }: { leadId: number; open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const pipelines = usePipelines('deal');
  const pv = useQuery({ queryKey: ['convert-preview', leadId], enabled: open, queryFn: () => api.get<Preview>(`/leads/${leadId}/convert-preview`) });
  const [extraRequired, setExtraRequired] = useState<FieldDef[]>([]);
  const [saving, setSaving] = useState(false);

  const f = useForm(BLANK, (v): Record<string, string> => (v.deal.create
    ? { ...check(convertLeadSchema, toBody(v)), ...inDeal(Object.assign({}, ...required.map((d) => wrongCustom(d, v.deal.custom[d.key], true)))) } : {}));
  const { contact, company, deal } = f.values;
  const setDeal = (patch: Partial<typeof deal>) => f.set('deal', { ...deal, ...patch });

  useEffect(() => {
    if (!pv.data) return;
    const p = pv.data;
    const best = (matches: Match[], name: string | null): PartyMode => (matches[0] ? { mode: 'existing', id: matches[0].id } : name ? { mode: 'create' } : { mode: 'skip' });
    f.reset({ contact: best(p.contactMatches, p.contactName), company: best(p.companyMatches, p.companyName),
      deal: { create: true, title: p.dealDefaults.title, amount: p.dealDefaults.amount ?? '', pipelineId: p.dealDefaults.pipelineId, stageId: p.dealDefaults.stageId, custom: {} } });
  }, [pv.data]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the suggestions arrive

  const pipeline = pipelines.find((p) => p.id === deal.pipelineId);
  const required: FieldDef[] = [
    ...(pv.data?.dealRequiredFields ?? []).map((f, i) => ({ ...f, id: -i - 1, entityType: 'deal', required: 'always' as const, requiredStageIds: [], helpText: null, sort: i, isActive: true })),
    ...extraRequired.filter((x) => !(pv.data?.dealRequiredFields ?? []).some((f) => f.key === x.key)),
  ];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const wrong = f.check();
    if (Object.keys(wrong).length) { f.refuse(wrong); return; }
    setSaving(true);
    try {
      const r = await api.post<{ dealId: number | null; contactId: number | null; companyId: number | null }>(`/leads/${leadId}/convert`, toBody(f.values));
      qc.invalidateQueries();
      toast.success('Lead converted');
      onClose();
      if (r.dealId) nav(`/deals/${r.dealId}`); else if (r.contactId) nav(`/contacts/${r.contactId}`); else if (r.companyId) nav(`/companies/${r.companyId}`);
    } catch (err) {
      const more = requiredFromError(err);
      if (more) setExtraRequired(more); // fields the form didn't show: they appear now, with "Required" next to them
      if (!(err instanceof ApiError && err.fields && f.refuse(inDeal(err.fields))) && !more) toast.error(errorMessage(err));
    } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()} title="Convert lead" description="Turn this lead into the records you need. Existing matches are suggested to avoid duplicates." size="lg"
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="cv-form" variant="primary" loading={saving} disabled={!pv.data}>Convert</Button></>}>
      {pv.isLoading || !pv.data ? <div className="flex justify-center py-10"><Spinner /></div> : (
        <form id="cv-form" {...f.bind} onSubmit={submit} className="space-y-4" noValidate>
          <PartyChoice title="Contact" name={pv.data.contactName} matches={pv.data.contactMatches} value={contact} onChange={(v) => f.set('contact', v)} emptyHint="The lead has no person name." />
          <PartyChoice title="Company" name={pv.data.companyName} matches={pv.data.companyMatches} value={company} onChange={(v) => f.set('company', v)} emptyHint="The lead has no company name." />
          <section className="rounded-lg border border-base p-3">
            <Checkbox checked={deal.create} onChange={(create) => setDeal({ create })} label={<span className="font-medium">Create a deal</span>} />
            {deal.create && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Deal name" htmlFor="cv-title" name="deal.title" error={f.errors['deal.title']} className="sm:col-span-2"><Input id="cv-title" maxLength={200} value={deal.title} onChange={(e) => setDeal({ title: e.target.value })} /></Field>
                <Field label="Amount" htmlFor="cv-amt" name="deal.amount" error={f.errors['deal.amount']} hint="Products on the lead are copied over"><Input id="cv-amt" inputMode="decimal" value={deal.amount} onChange={(e) => setDeal({ amount: e.target.value })} /></Field>
                {pipelines.length > 1 && (
                  <Field label="Pipeline" htmlFor="cv-pipe" name="deal.pipelineId" error={f.errors['deal.pipelineId']}><Select id="cv-pipe" value={deal.pipelineId} onChange={(e) => { const p = pipelines.find((x) => x.id === Number(e.target.value)); setDeal({ pipelineId: p!.id, stageId: p!.stages.find((x) => x.kind === 'open')!.id }); }}>
                    {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
                )}
                <Field label="Stage" htmlFor="cv-stage" name="deal.stageId" error={f.errors['deal.stageId']}><Select id="cv-stage" value={deal.stageId} onChange={(e) => setDeal({ stageId: Number(e.target.value) })}>
                  {pipeline?.stages.filter((s) => s.kind === 'open').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
                {required.map((d) => (
                  <Field key={d.key} label={d.label} required htmlFor={`cvf-${d.key}`} name={`deal.custom.${d.key}`} error={f.errors[`deal.custom.${d.key}`]} hint={d.helpText ?? undefined}>
                    <CustomFieldInput id={`cvf-${d.key}`} def={d} value={deal.custom[d.key]} onChange={(v) => setDeal({ custom: { ...deal.custom, [d.key]: v } })} />
                  </Field>
                ))}
              </div>
            )}
          </section>
        </form>
      )}
    </Dialog>
  );
}

function PartyChoice({ title, name, matches, value, onChange, emptyHint }: { title: string; name: string | null; matches: Match[]; value: PartyMode; onChange: (v: PartyMode) => void; emptyHint: string }) {
  return (
    <section className="rounded-lg border border-base p-3">
      <div className="mb-2 text-[13px] font-semibold">{title}</div>
      {matches.length > 0 && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />A similar {title.toLowerCase()} already exists. Linking avoids a duplicate.</div>
      )}
      <RadioGroup legend={title} hideLegend
        value={value.mode === 'existing' ? `existing:${value.id}` : value.mode}
        onChange={(v) => onChange(v.startsWith('existing:') ? { mode: 'existing', id: Number(v.slice(9)) } : { mode: v as 'create' | 'skip' })}
        options={[
          ...matches.map((m) => ({ value: `existing:${m.id}`, label: <>Link to existing <b>{m.title}</b> <span className="text-xs text-muted">(same {m.matchedOn})</span></> })),
          { value: 'create', disabled: !name, label: name ? <>Create new <b>{name}</b></> : <>Create new — {emptyHint}</> },
          { value: 'skip', label: <>Don’t create a {title.toLowerCase()}</> },
        ]} />
    </section>
  );
}
