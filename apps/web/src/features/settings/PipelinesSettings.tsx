import { RadioGroup } from '../../components/ui/controls.tsx';
import { useState, type FormEvent } from 'react';
import { pipelineUpdateSchema, stageSchema, stageUpdateSchema } from '@crm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Lock, Plus, Star, Trash2, Users } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { usePipelines } from '../../lib/hooks.ts';
import type { Pipeline, Stage } from '../../lib/types.ts';
import { Badge, Button, Card, Checkbox, Field, IconButton, Input, Segmented, Select } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, Dialog } from '../../components/ui/overlays.tsx';
import { STAGE_SOLID } from '../../components/ui/stageColors.ts';
import { AdminOnly } from './SettingsLayout.tsx';
import { check, useForm } from '../records/form.tsx';
import { AddOne, SaveOnLeave, useSave } from './inline.tsx';

const COLORS = Object.keys(STAGE_SOLID);

export function PipelinesSettings() {
  const [entity, setEntity] = useState<'deal' | 'lead'>('deal');
  const pipelines = usePipelines(entity);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['meta'] });
  const save = useSave('meta');
  return (
    <AdminOnly>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented value={entity} onChange={setEntity} options={[{ value: 'deal', label: 'Deal pipelines' }, { value: 'lead', label: 'Lead stages' }]} />
          {entity === 'deal' && (
            <AddOne label="New pipeline name" button="Add pipeline" className="w-full sm:w-96" onAdd={(name) => save(() => api.post('/pipelines', { entityType: entity, name }), 'Pipeline added')} />
          )}
        </div>
        {pipelines.map((p) => <PipelineCard key={p.id} p={p} canDelete={entity === 'deal' && pipelines.length > 1} onChange={refresh} />)}
      </div>
    </AdminOnly>
  );
}

interface RoleRow { id: number; name: string; isAdmin: boolean }

/** Who may use this pipeline: everyone, or only selected roles (admins always can). */
function PipelineAccess({ p, onSave }: { p: Pipeline; onSave: (ids: number[] | null) => Promise<boolean> }) {
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ data: RoleRow[] }>('/roles') });
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'all' | 'some'>(p.allowedRoleIds ? 'some' : 'all');
  const [picked, setPicked] = useState<number[]>(p.allowedRoleIds ?? []);
  const nonAdmin = (roles.data?.data ?? []).filter((r) => !r.isAdmin);
  const names = (p.allowedRoleIds ?? []).map((id) => nonAdmin.find((r) => r.id === id)?.name).filter(Boolean);
  const start = () => { setMode(p.allowedRoleIds ? 'some' : 'all'); setPicked(p.allowedRoleIds ?? []); setOpen(true); };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-base bg-[var(--surface-2)]/40 px-4 py-2 text-[13px]">
      {p.allowedRoleIds ? <Lock className="size-3.5 text-amber-600" /> : <Users className="size-3.5 text-muted" />}
      <span className="text-muted">Who can use it:</span>
      <span className="font-medium">{p.allowedRoleIds ? `Only ${names.length ? names.join(', ') : 'admins'}` : 'Everyone'}</span>
      <Button size="sm" variant="ghost" onClick={start}>Change</Button>
      <Dialog open={open} onOpenChange={setOpen} title={`Who can use “${p.name}”?`} size="sm"
        description="People without access don’t see this pipeline or its records anywhere — lists, boards, search, reports or exports. Admins always have access."
        footer={<><Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary"
            onClick={async () => { if (await onSave(mode === 'all' ? null : picked)) setOpen(false); }}>Save</Button></>}>
        <div className="space-y-2">
          <RadioGroup legend="Access" hideLegend value={mode} onChange={setMode} options={[{ value: 'all', label: 'Everyone' }, { value: 'some', label: 'Only these roles' }]} />
          {mode === 'some' && (
            <div className="ml-6 flex flex-col items-start gap-1.5" role="group" aria-label="Roles with access">
              {nonAdmin.map((r) => <Checkbox key={r.id} label={r.name} checked={picked.includes(r.id)} onChange={(v) => setPicked(v ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />)}
              {picked.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">No role selected: only admins will see this pipeline.</p>}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}

function PipelineCard({ p, canDelete, onChange }: { p: Pipeline; canDelete: boolean; onChange: () => void }) {
  const save = useSave('meta');
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Stage | null>(null);
  const [moveTo, setMoveTo] = useState<number | null>(null);
  const [confirmPipe, setConfirmPipe] = useState(false);
  const call = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); onChange(); if (ok) toast.success(ok); return true; } catch (e) { toast.error(errorMessage(e)); return false; } };
  const ordered = [...p.stages].sort((a, b) => a.sort - b.sort);
  const move = (i: number, dir: -1 | 1) => {
    const ids = ordered.map((s) => s.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    call(() => api.post(`/pipelines/${p.id}/stages/reorder`, { ids }));
  };
  return (
    <Card padded={false} title={
      <div className="flex items-center gap-2">
        <SaveOnLeave label="Pipeline name" value={p.name} maxLength={100} inputClassName="w-56 font-semibold" wrong={(name) => check(pipelineUpdateSchema, { name }).name}
          onSave={(name) => save(() => api.patch(`/pipelines/${p.id}`, { name }), 'Pipeline renamed')} />
        {p.isDefault ? <Badge tone="brand">Default</Badge> : p.entityType === 'deal' && <Button size="sm" variant="ghost" icon={<Star className="size-3.5" />} onClick={() => call(() => api.patch(`/pipelines/${p.id}`, { isDefault: true }), 'Default pipeline changed')}>Make default</Button>}
      </div>
    } actions={canDelete && !p.isDefault && <IconButton label="Delete pipeline" onClick={() => setConfirmPipe(true)}><Trash2 className="size-4" /></IconButton>}>
      <PipelineAccess p={p} onSave={(allowedRoleIds) => call(() => api.patch(`/pipelines/${p.id}`, { allowedRoleIds }), 'Access updated')} />
      <ul className="divide-y divide-[var(--border)]">
        {ordered.map((s, i) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2 px-4 py-2">
            <div className="flex flex-col">
              <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className="text-muted disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
              <button type="button" aria-label="Move down" disabled={i === ordered.length - 1} onClick={() => move(i, 1)} className="text-muted disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
            </div>
            <StageEditor s={s} onSave={(patch) => save(() => api.patch(`/stages/${s.id}`, patch), `${String(patch.name ?? s.name)} saved`)} />
            {s.kind !== 'won' && <IconButton size="sm" label={`Delete ${s.name}`} onClick={() => { setDeleting(s); setMoveTo(null); }}><Trash2 className="size-3.5" /></IconButton>}
          </li>
        ))}
      </ul>
      <div className="border-t border-base px-4 py-2.5"><Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)}>Add stage</Button></div>
      {adding && <AddStage pipelineId={p.id} onClose={() => setAdding(false)} onAdded={onChange} />}
      <Dialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} title={`Delete “${deleting?.name}”?`} size="sm"
        description="If records are in this stage, choose where to move them."
        footer={<><Button onClick={() => setDeleting(null)}>Cancel</Button><Button variant="danger" onClick={() => call(() => api.del(`/stages/${deleting!.id}`, { moveToStageId: moveTo }), 'Stage deleted').then((ok) => ok && setDeleting(null))}>Delete stage</Button></>}>
        <Field label="Move records to" htmlFor="move-to"><Select id="move-to" value={moveTo ?? ''} onChange={(e) => setMoveTo(e.target.value ? Number(e.target.value) : null)}>
          <option value="">(Only if it has records)</option>{ordered.filter((x) => x.id !== deleting?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
      </Dialog>
      <ConfirmDialog open={confirmPipe} onOpenChange={setConfirmPipe} danger title={`Delete pipeline “${p.name}”?`} description="Only empty pipelines can be deleted." confirmLabel="Delete"
        onConfirm={() => call(() => api.del(`/pipelines/${p.id}`), 'Pipeline deleted').then(() => setConfirmPipe(false))} />
    </Card>
  );
}

function StageEditor({ s, onSave }: { s: Stage; onSave: (patch: Record<string, unknown>) => Promise<string | undefined> }) {
  // Each box is saved on its own when it is left; an empty number means "not set".
  const box = (key: 'name' | 'probability' | 'rotDays') => ({
    wrong: (v: string) => check(stageUpdateSchema, { [key]: v || (key === 'name' ? '' : null) })[key],
    onSave: (v: string) => onSave({ [key]: key === 'name' ? v : v ? Number(v) : null }),
  });
  return (
    <div className="flex flex-1 flex-wrap items-start gap-2">
      <Select aria-label={`Colour of ${s.name}`} value={s.color} onChange={async (e) => { const problem = await onSave({ color: e.target.value }); if (problem) toast.error(problem); }} className={cn('h-8 w-28 text-xs')}>
        {COLORS.map((c) => <option key={c} value={c}>{c}</option>)}
      </Select>
      <span className={cn('mt-2.5 size-3 rounded-full', STAGE_SOLID[s.color])} />
      <SaveOnLeave label="Stage name" value={s.name} maxLength={60} className="min-w-36 flex-1" {...box('name')} />
      <Badge className="mt-1" tone={s.kind === 'won' ? 'green' : s.kind === 'lost' ? 'red' : 'slate'}>{s.kind}</Badge>
      {s.kind === 'open' && <>
        <SaveOnLeave label="Probability" before="Chance" after="%" inputMode="numeric" inputClassName="w-16" value={String(s.probability ?? '')} {...box('probability')} />
        <SaveOnLeave label="Idle days" before="Warn after" after="days" inputMode="numeric" inputClassName="w-16" value={String(s.rotDays ?? '')} {...box('rotDays')} />
      </>}
    </div>
  );
}

function AddStage({ pipelineId, onClose, onAdded }: { pipelineId: number; onClose: () => void; onAdded: () => void }) {
  const f = useForm({ name: '', kind: 'open', color: 'sky' }, (v) => check(stageSchema, v));
  const [busy, setBusy] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await api.post(`/pipelines/${pipelineId}/stages`, f.values); onAdded(); toast.success('Stage added'); onClose(); }
    catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Add stage" size="sm"
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="stage-form" variant="primary" loading={busy}>Add</Button></>}>
      <form id="stage-form" {...f.bind} onSubmit={add} className="space-y-3" noValidate>
        <Field label="Name" htmlFor="st-name" name="name" required error={f.errors.name}><Input id="st-name" autoFocus maxLength={60} value={f.values.name} onChange={(e) => f.set('name', e.target.value)} /></Field>
        <Field label="Type" htmlFor="st-kind" name="kind" error={f.errors.kind}><Select id="st-kind" value={f.values.kind} onChange={(e) => f.set('kind', e.target.value)}><option value="open">In progress</option><option value="lost">Lost / failed</option></Select></Field>
        <Field label="Colour" htmlFor="st-color" name="color" error={f.errors.color}><Select id="st-color" value={f.values.color} onChange={(e) => f.set('color', e.target.value)}>{COLORS.map((c) => <option key={c}>{c}</option>)}</Select></Field>
      </form>
    </Dialog>
  );
}
