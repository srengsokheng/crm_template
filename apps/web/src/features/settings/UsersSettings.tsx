import { useState, type FormEvent } from 'react';
import { inviteSchema, teamSchema } from '@crm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Copy, MailCheck, MailX, Plus, ShieldCheck, UserPlus } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { useMe, useMeta } from '../../lib/hooks.ts';
import { Avatar, Badge, Button, Card, Checkbox, ErrorState, Field, Input, Select, Skeleton } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, DeleteButton, Dialog } from '../../components/ui/overlays.tsx';
import { AdminOnly } from './SettingsLayout.tsx';
import { check, useForm } from '../records/form.tsx';
import { roleInWords } from './roleInWords.ts';

interface Role { id: number; name: string; isAdmin: boolean; grants: Record<string, Record<string, string>> }
interface Team { id?: number; name: string; memberIds: number[] }
interface Invite { inviteUrl: string; emailed: boolean; email: string }

/** What happened to an invitation: emailed or not, plus the link to share by hand. */
function InviteResult({ invite }: { invite: Invite }) {
  return (
    <div className="space-y-3">
      <p className={`flex items-start gap-2 rounded-md px-3 py-2.5 text-sm ${invite.emailed ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200' : 'bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200'}`}>
        {invite.emailed ? <MailCheck className="mt-0.5 size-4 shrink-0" /> : <MailX className="mt-0.5 size-4 shrink-0" />}
        <span>{invite.emailed
          ? <>We emailed the invitation to <span className="font-medium">{invite.email}</span>. You can also share the link below.</>
          : <>Email delivery isn’t set up on this server, so nothing was sent to <span className="font-medium">{invite.email}</span>. Share this link with them yourself.</>}</span>
      </p>
      <div className="flex gap-2"><Input readOnly value={invite.inviteUrl} aria-label="Invite link" onFocus={(e) => e.target.select()} />
        <Button icon={<Copy className="size-4" />} onClick={async () => { try { await navigator.clipboard.writeText(invite.inviteUrl); toast.success('Link copied'); } catch { toast.error('Copy failed — select the link and copy it manually'); } }}>Copy</Button></div>
      <p className="text-xs text-muted">The link works once. Creating a new invitation for the same person replaces it.</p>
    </div>
  );
}

export function UsersSettings() {
  const { data: meta } = useMeta();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ data: Role[] }>('/roles') });
  const twoStep = useQuery({ queryKey: ['users-two-step'], enabled: !!me?.role.isAdmin, queryFn: () => api.get<{ required: boolean; data: { userId: number }[] }>('/users/two-step') });
  const hasTwoStep = (id: number) => !!twoStep.data?.data.some((x) => x.userId === id);
  const [turningOff, setTurningOff] = useState<{ id: number; name: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const active = (meta?.users ?? []).filter((u) => u.status === 'active');
  const covered = active.filter((u) => hasTwoStep(u.id)).length;
  const requireTwoStep = async (required: boolean) => { await call(() => api.put('/users/two-step', { required }), required ? 'Two-step sign-in is compulsory now' : 'Two-step sign-in is optional now'); qc.invalidateQueries({ queryKey: ['users-two-step'] }); qc.invalidateQueries({ queryKey: ['two-step'] }); };
  const [inviting, setInviting] = useState(false);
  const [resent, setResent] = useState<Invite | null>(null);
  const [resending, setResending] = useState<number | null>(null);
  const resend = async (u: { id: number; email: string; name: string; roleId: number }) => {
    setResending(u.id);
    try { const r = await api.post<Omit<Invite, 'email'>>('/users/invite', { email: u.email, name: u.name, roleId: u.roleId }); setResent({ ...r, email: u.email }); }
    catch (e) { toast.error(errorMessage(e)); } finally { setResending(null); }
  };
  const [team, setTeam] = useState<Team | null>(null);
  const call = async (fn: () => Promise<unknown>, ok?: string) => { try { await fn(); qc.invalidateQueries({ queryKey: ['meta'] }); qc.invalidateQueries({ queryKey: ['roles'] }); if (ok) toast.success(ok); return true; } catch (e) { toast.error(errorMessage(e)); return false; } };
  return (
    <AdminOnly>
      <div className="space-y-4">
        <Card title={`Users (${meta?.users.length ?? 0})`} padded={false} actions={<Button size="sm" variant="primary" icon={<UserPlus className="size-3.5" />} onClick={() => setInviting(true)}>Invite</Button>}>
          <ul className="divide-y divide-[var(--border)]">
            {(meta?.users ?? []).map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <Avatar name={u.name} />
                <div className="min-w-44 flex-1"><div className="truncate font-medium">{u.name} {u.id === me?.user.id && <span className="text-xs text-muted">(you)</span>}</div><div className="truncate text-xs text-muted">{u.email}</div></div>
                {u.status === 'invited' && <Badge tone="amber">Invited</Badge>}
                {u.status === 'disabled' && <Badge tone="red">Disabled</Badge>}
                {hasTwoStep(u.id) && <Badge tone="green">Two-step</Badge>}
                <Select aria-label={`Role for ${u.name}`} className="h-8 w-36" value={u.roleId} disabled={u.id === me?.user.id} onChange={(e) => call(() => api.patch(`/users/${u.id}`, { roleId: Number(e.target.value) }), 'Role updated')}>
                  {(roles.data?.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </Select>
                {u.status === 'invited' && <Button size="sm" variant="ghost" loading={resending === u.id} onClick={() => resend(u)}>Resend invite</Button>}
                {u.status === 'invited' && <Button size="sm" variant="ghost" onClick={() => call(() => api.del(`/users/${u.id}/invite`), 'Invitation cancelled')}>Cancel invite</Button>}
                {u.id !== me?.user.id && hasTwoStep(u.id) && <Button size="sm" variant="ghost" onClick={() => setTurningOff(u)}>Turn off two-step</Button>}
                {u.id !== me?.user.id && u.status !== 'invited' && (
                  <Button size="sm" variant="ghost" onClick={() => call(() => api.patch(`/users/${u.id}`, { status: u.status === 'disabled' ? 'active' : 'disabled' }), u.status === 'disabled' ? 'User enabled' : 'User disabled')}>{u.status === 'disabled' ? 'Enable' : 'Disable'}</Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
        <Card title={<span className="flex items-center gap-1.5"><ShieldCheck className="size-4 text-muted" />Two-step sign-in</span>}>
          {twoStep.isLoading || !meta ? <Skeleton className="h-10" /> : twoStep.isError ? <ErrorState message={errorMessage(twoStep.error)} onRetry={() => twoStep.refetch()} /> : (
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <p className="max-w-prose text-muted">
                <span className="font-medium text-[var(--text)]">{twoStep.data!.required ? 'Compulsory for everyone.' : 'Everyone decides for themselves.'}</span>{' '}
                {covered} of {active.length} {active.length === 1 ? 'person has' : 'people have'} it on.{' '}
                {twoStep.data!.required ? 'Whoever doesn’t sees only how to set it up.' : hasTwoStep(me!.user.id) ? 'It protects your customers’ data when someone’s password is stolen.'
                  : <>To make it compulsory, <Link to="/settings/account" className="font-medium text-brand-600 hover:underline dark:text-brand-200">set it up for yourself</Link> first.</>}
              </p>
              {twoStep.data!.required ? <Button onClick={() => requireTwoStep(false)}>Make optional</Button>
                : hasTwoStep(me!.user.id) && <Button onClick={() => setAsking(true)}>Make compulsory</Button>}
            </div>
          )}
        </Card>
        <Card title="Teams" padded={false} actions={<Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setTeam({ name: '', memberIds: [] })}>New team</Button>}>
          {(meta?.teams ?? []).length ? (
            <ul className="divide-y divide-[var(--border)]">
              {(meta?.teams ?? []).map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <button type="button" className="text-left" onClick={() => setTeam({ id: t.id, name: t.name, memberIds: t.memberIds })}>
                    <div className="font-medium">{t.name}</div><div className="text-xs text-muted">{t.memberIds.map((id) => meta?.users.find((u) => u.id === id)?.name).filter(Boolean).join(', ') || 'No members'}</div>
                  </button>
                  <DeleteButton size="md" label={`Delete ${t.name}`} title={`Delete the team ${t.name}?`} description="Its people stay, but those with “team” access no longer see each other’s records through it. This can’t be undone." onDelete={() => call(() => api.del(`/teams/${t.id}`), 'Team deleted')} />
                </li>
              ))}
            </ul>
          ) : <p className="px-4 py-4 text-sm text-muted">Teams let people with “team” access see each other’s records.</p>}
        </Card>
      </div>
      {inviting && <InviteDialog onClose={() => setInviting(false)} roles={roles.data?.data ?? []} />}
      <Dialog open={!!resent} onOpenChange={(v) => !v && setResent(null)} title="New invitation created" footer={<Button variant="primary" onClick={() => setResent(null)}>Done</Button>}>
        {resent && <InviteResult invite={resent} />}
      </Dialog>
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Make two-step sign-in compulsory?" confirmLabel="Make compulsory"
        description={covered < active.length ? `${active.length - covered} of ${active.length} people don’t have it yet. From their next click on they see only how to set it up, so tell them first: they need their phone, and what they are typing just then could be lost.` : 'Everyone has it already. New people set it up when they join.'}
        onConfirm={async () => { await requireTwoStep(true); setAsking(false); }} />
      <ConfirmDialog open={!!turningOff} onOpenChange={(v) => !v && setTurningOff(null)} danger title={`Turn off two-step sign-in for ${turningOff?.name}?`} confirmLabel="Turn off"
        description="Only do this if they lost their phone and their recovery codes, and you are sure it’s them who asks. Their password alone will be enough until they set it up again. They get an email about it."
        onConfirm={async () => { await call(() => api.post(`/users/${turningOff!.id}/two-step/off`), 'Two-step sign-in turned off'); qc.invalidateQueries({ queryKey: ['users-two-step'] }); setTurningOff(null); }} />
      {team && <TeamDialog team={team} onClose={() => setTeam(null)} />}
    </AdminOnly>
  );
}

function TeamDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const f = useForm({ name: team.name, memberIds: team.memberIds }, (v) => check(teamSchema, v));
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await (team.id ? api.patch(`/teams/${team.id}`, f.values) : api.post('/teams', f.values));
      qc.invalidateQueries({ queryKey: ['meta'] });
      toast.success('Team saved');
      onClose();
    } catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); setBusy(false); }
  };
  const members = f.values.memberIds;
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={team.id ? 'Edit team' : 'New team'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="team-form" variant="primary" loading={busy}>Save</Button></>}>
      <form id="team-form" {...f.bind} onSubmit={save} className="space-y-3" noValidate>
        <Field label="Name" htmlFor="t-name" name="name" required error={f.errors.name}><Input id="t-name" autoFocus maxLength={60} value={f.values.name} onChange={(e) => f.set('name', e.target.value)} /></Field>
        <fieldset data-field="memberIds">
          <legend className="mb-1.5 text-[13px] font-medium">Members</legend>
          <div className="grid gap-1.5 sm:grid-cols-2">{(meta?.users ?? []).map((u) => (
            <Checkbox key={u.id} checked={members.includes(u.id)} label={u.name} onChange={(c) => f.set('memberIds', c ? [...members, u.id] : members.filter((x) => x !== u.id))} />
          ))}</div>
        </fieldset>
      </form>
    </Dialog>
  );
}

function InviteDialog({ onClose, roles }: { onClose: () => void; roles: Role[] }) {
  const qc = useQueryClient();
  const f = useForm({ email: '', name: '', roleId: 0 }, (v) => check(inviteSchema, v));
  const [link, setLink] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const role = roles.find((r) => r.id === f.values.roleId) ?? roles.find((r) => r.name === 'Sales rep') ?? roles[0];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { const r = await api.post<Omit<Invite, 'email'>>('/users/invite', { ...f.values, roleId: role?.id }); setLink({ ...r, email: f.values.email }); qc.invalidateQueries({ queryKey: ['meta'] }); }
    catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Invite a teammate"
      description={link ? undefined : 'They’ll get a link to set their password.'}
      footer={link ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button type="submit" form="invite-form" variant="primary" loading={busy}>Create invite</Button></>}>
      {link ? <InviteResult invite={link} /> : (
        <form id="invite-form" {...f.bind} onSubmit={submit} className="space-y-3" noValidate>
          <Field label="Name" htmlFor="i-name" name="name" required error={f.errors.name}><Input id="i-name" autoFocus maxLength={100} value={f.values.name} onChange={(e) => f.set('name', e.target.value)} /></Field>
          <Field label="Email" htmlFor="i-email" name="email" required error={f.errors.email}><Input id="i-email" type="email" value={f.values.email} onChange={(e) => f.set('email', e.target.value)} /></Field>
          <Field label="Role" htmlFor="i-role" name="roleId" error={f.errors.roleId} hint={role && roleInWords(role)}>
            <Select id="i-role" value={role?.id} onChange={(e) => f.set('roleId', Number(e.target.value))}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        </form>
      )}
    </Dialog>
  );
}
