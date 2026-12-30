import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Plus } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { useMeta } from '../../lib/hooks.ts';
import type { Scope } from '../../lib/types.ts';
import { Badge, Button, Card, Field, Input, Select } from '../../components/ui/primitives.tsx';
import { DeleteButton } from '../../components/ui/overlays.tsx';
import { roleUpdateSchema, type FieldRules } from '@crm/shared';
import { AdminOnly } from './SettingsLayout.tsx';
import { FieldAccessEditor } from './FieldAccessEditor.tsx';
import { leaveSafely, useUnsaved } from '../../lib/unsaved.ts';
import { check, useForm } from '../records/form.tsx';

interface Role { id: number; name: string; isAdmin: boolean; isSystem: boolean; memberCount: number; grants: Record<string, Record<string, Scope>>; fieldRules: FieldRules }
const ENTITIES = [['lead', 'Leads'], ['deal', 'Deals'], ['contact', 'Contacts'], ['company', 'Companies'], ['product', 'Products'], ['activity', 'Activities'], ['conversation', 'Inbox']] as const;
/** The inbox has only View (read) and Edit (reply, assign, close, link); its other columns don't apply. */
const ONLY_VIEW_EDIT = new Set(['conversation']);
const ACTIONS = [['view', 'View'], ['create', 'Create'], ['edit', 'Edit'], ['delete', 'Delete'], ['export', 'Export'], ['import', 'Import']] as const;
/** Actions that are a yes/no switch rather than a record scope. */
const SWITCH_ACTIONS = new Set(['create', 'import']);
const IMPORTABLE = new Set(['lead', 'deal', 'contact', 'company', 'product']);
const SCOPE_LABEL: Record<Scope, string> = { none: 'None', own: 'Own', team: 'Team', all: 'All' };

const STATUS: Record<string, string> = { invited: 'invited', disabled: 'turned off' };
/** Who has the role; people get one under Users & teams. */
function RoleMembers({ roleId }: { roleId: number }) {
  const { data } = useMeta();
  if (!data) return null;
  const people = data.users.filter((u) => u.roleId === roleId);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1.5 text-[13px]">
      <span className="font-medium">Who has it:</span>
      {people.map((u) => <Badge key={u.id} className="max-w-full"><span className="truncate">{u.name}{STATUS[u.status] && ` (${STATUS[u.status]})`}</span></Badge>)}
      {!people.length && <span className="text-muted">nobody yet.</span>}
      <Link to="/settings/users" className="ml-1 text-brand-600 underline underline-offset-2 dark:text-brand-200">Users & teams</Link>
    </div>
  );
}

export function RolesSettings() {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get<{ data: Role[] }>('/roles') });
  const [activeId, setActiveId] = useState<number | null>(null);
  const list = roles.data?.data ?? [];
  const active = list.find((r) => r.id === activeId) ?? list[0];
  const refresh = () => { for (const k of ['roles', 'meta', 'me']) void qc.invalidateQueries({ queryKey: [k] }); };
  const remove = async (r: Role) => { try { await api.del(`/roles/${r.id}`); setActiveId(null); refresh(); toast.success('Role deleted'); } catch (e) { toast.error(errorMessage(e)); } };
  const createRole = async () => {
    try { const r = await api.post<{ id: number }>('/roles', { name: 'New role', grants: {} }); await qc.invalidateQueries({ queryKey: ['roles'] }); setActiveId(r.id); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const copyRole = async (r: Role) => {
    try { const made = await api.post<{ id: number; name: string }>(`/roles/${r.id}/copy`, {}); await qc.invalidateQueries({ queryKey: ['roles'] }); qc.invalidateQueries({ queryKey: ['meta'] }); setActiveId(made.id); toast.success(`Copied as “${made.name}”. Give it a name of its own.`); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <AdminOnly>
      <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="space-y-1">
          {list.map((r) => (
            <button key={r.id} type="button" onClick={() => { if (r.id !== active?.id) leaveSafely(() => setActiveId(r.id)); }} className={cn('flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-[13px] font-medium', r.id === active?.id ? 'bg-[var(--surface-2)]' : 'text-muted hover:text-[var(--text)]')}>
              {r.name}<span className="text-xs text-muted">{r.memberCount}</span>
            </button>
          ))}
          <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => leaveSafely(createRole)}>New role</Button>
        </div>
        {/* A new form when another role is chosen, or this one was changed somewhere else. */}
        {active && <RoleCard key={JSON.stringify([active.id, active.name, active.grants, active.fieldRules])} role={active} onSaved={refresh} onCopy={() => leaveSafely(() => copyRole(active))} onDelete={() => remove(active)} />}
      </div>
    </AdminOnly>
  );
}

function RoleCard({ role, onSaved, onCopy, onDelete }: { role: Role; onSaved: () => void; onCopy: () => void; onDelete: () => Promise<void> }) {
  const f = useForm({ name: role.name, grants: role.grants, fieldRules: role.fieldRules ?? {} }, (v) => check(roleUpdateSchema, { name: v.name }));
  const { name, grants, fieldRules } = f.values;
  useUnsaved(Object.keys(f.values).some(f.isChanged));
  const [saving, setSaving] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try { await api.patch(`/roles/${role.id}`, { ...(!role.isSystem && { name }), grants, fieldRules }); onSaved(); toast.success('Role saved'); }
    catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  const scopes = (action: string): Scope[] => (SWITCH_ACTIONS.has(action) ? ['none', 'all'] : ['none', 'own', 'team', 'all']);
  return (
    <Card className="min-w-0" title={<span className="flex items-center gap-2">{role.name}{role.isSystem && <Badge>Built-in</Badge>}</span>}
      actions={<>
        {!role.isAdmin && <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} aria-label={`Copy the role ${role.name}`} onClick={onCopy}>Copy</Button>}
        {!role.isSystem && <DeleteButton label={`Delete the role ${role.name}`} title={`Delete the role ${role.name}?`} onDelete={onDelete} />}
      </>}>
      <RoleMembers roleId={role.id} />
      {role.isAdmin ? <p className="text-sm text-muted">Admins can see and change everything, including settings.</p> : (
        <form {...f.bind} onSubmit={save} noValidate>
          {!role.isSystem && (
            <Field label="Role name" htmlFor="role-name" name="name" required error={f.errors.name} className="mb-4 max-w-xs">
              <Input id="role-name" maxLength={60} value={name} onChange={(e) => f.set('name', e.target.value)} />
            </Field>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-sm">
              <thead className="text-left text-xs text-muted"><tr><th className="py-2 pr-3 font-medium" />{ACTIONS.map(([a, l]) => <th key={a} className="px-1 py-2 font-medium">{l}</th>)}</tr></thead>
              <tbody className="divide-y divide-[var(--border)]">
                {ENTITIES.map(([e, l]) => (
                  <tr key={e}>
                    <td className="py-2 pr-3 font-medium">{l}</td>
                    {ACTIONS.map(([a]) => (
                      <td key={a} className="px-1 py-1.5">
                        {(a === 'import' && !IMPORTABLE.has(e)) || (ONLY_VIEW_EDIT.has(e) && a !== 'view' && a !== 'edit') ? <span className="block px-2 text-xs text-muted" title="Not available for this record type">—</span> : (
                          <Select aria-label={`${l} ${a}`} className="h-8 min-w-[4.75rem] pl-2 pr-1! text-xs" value={grants[e]?.[a] ?? 'none'}
                            onChange={(ev) => f.set('grants', { ...grants, [e]: { ...(grants[e] ?? {}), [a]: ev.target.value as Scope } })}>
                            {scopes(a).map((s) => <option key={s} value={s}>{SWITCH_ACTIONS.has(a) ? (s === 'all' ? 'Yes' : 'No') : SCOPE_LABEL[s]}</option>)}
                          </Select>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted">“Own” means records the user owns, “Team” records owned by anyone who shares a team with them, and “All” every record except other people’s private ones. “Import” lets the user upload CSV files; imported rows still need Create, and updating existing records needs Edit on them. For the Inbox, “Own” and “Team” mean conversations assigned to the user or their team, plus unassigned ones; Edit lets them reply, assign, close and link conversations.</p>
          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <h3 className="mb-2 text-sm font-semibold">Field access</h3>
            <FieldAccessEditor value={fieldRules} onChange={(v) => f.set('fieldRules', v)} />
          </div>
          <div className="mt-3 flex justify-end"><Button type="submit" variant="primary" loading={saving}>Save role</Button></div>
        </form>
      )}
    </Card>
  );
}
