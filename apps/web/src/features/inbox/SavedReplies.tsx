import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MessageSquareText, Pencil, Plus, Trash2 } from 'lucide-react';
import { fillPlaceholders, savedReplySchema } from '@crm/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useMe } from '../../lib/hooks.ts';
import { Badge, Button, Checkbox, ErrorState, Field, IconButton, Input, Skeleton, Textarea } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, Dialog, Popover } from '../../components/ui/overlays.tsx';
import { check, useForm } from '../records/form.tsx';

interface SavedReply { id: number; title: string; body: string; shared: boolean; ownerName: string; canEdit: boolean }

/** Composer button: pick a saved reply (placeholders filled in), or create / edit / delete them. */
export function SavedRepliesMenu({ name, onInsert, open, onOpenChange: setOpen, box }: {
  name: string; onInsert: (text: string) => void; /** Also opened by "/" in the reply box. */ open: boolean; onOpenChange: (v: boolean) => void; box: RefObject<HTMLTextAreaElement | null>;
}) {
  const { data: me } = useMe();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<SavedReply | 'new' | null>(null);
  const [deleting, setDeleting] = useState<SavedReply | null>(null);
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['saved-replies'], enabled: open, queryFn: () => api.get<{ data: SavedReply[] }>('/inbox/saved-replies') });
  const term = q.trim().toLowerCase();
  const matching = (all: SavedReply[] = []) => all.filter((r) => !term || r.title.toLowerCase().includes(term) || r.body.toLowerCase().includes(term));
  const items = matching(list.data?.data);
  const pick = (r: SavedReply) => { onInsert(fillPlaceholders(r.body, { name, agent: me?.user.name })); setOpen(false); setQ(''); };
  const stillOpen = useRef(open);
  useEffect(() => { stillOpen.current = open; }, [open]);
  /** Enter takes the first match. Pressed before the list has arrived, it waits for it. */
  const pickFirst = async () => {
    const all = list.data ?? (await list.refetch({ cancelRefetch: false })).data;
    const first = matching(all?.data)[0];
    if (first && stillOpen.current) pick(first);
  };
  return (
    <>
      <Popover label="Saved replies" open={open} onOpenChange={setOpen} align="start" onCloseAutoFocus={(e) => { if (!editing && !deleting) { e.preventDefault(); box.current?.focus(); } }} className="w-[min(22rem,calc(100vw-2rem))] p-0"
        trigger={<IconButton label="Saved replies"><MessageSquareText className="size-4" /></IconButton>}>
        <div className="border-b border-base p-2"><Input autoFocus aria-label="Search saved replies" placeholder="Search saved replies" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void pickFirst(); } }} className="h-8 text-sm" /></div>
        <div className="max-h-72 overflow-y-auto">
          {list.isLoading ? <div className="space-y-2 p-3"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
            : list.isError ? <ErrorState message={errorMessage(list.error)} onRetry={() => list.refetch()} />
            : items.length === 0 ? <p className="px-3 py-4 text-sm text-muted">{term ? 'No saved replies match.' : 'No saved replies yet. Save answers you send often, then insert them here.'}</p>
            : (
              <ul className="divide-y divide-[var(--border)]">
                {items.map((r) => (
                  <li key={r.id} className="group flex items-start gap-1 px-1">
                    <button type="button" onClick={() => pick(r)} className="min-w-0 flex-1 rounded px-2 py-2 text-left hover:bg-[var(--surface-2)]">
                      <span className="flex items-center gap-1.5 text-sm font-medium"><span className="truncate">{r.title}</span>{r.shared && <Badge>Team</Badge>}</span>
                      <span className="block truncate text-xs text-muted">{r.body}</span>
                    </button>
                    {r.canEdit && <div className="flex shrink-0 py-1.5">
                      <IconButton size="sm" label={`Edit ${r.title}`} onClick={() => { setEditing(r); setOpen(false); }}><Pencil className="size-3.5" /></IconButton>
                      <IconButton size="sm" label={`Delete ${r.title}`} onClick={() => { setDeleting(r); setOpen(false); }}><Trash2 className="size-3.5" /></IconButton>
                    </div>}
                  </li>
                ))}
              </ul>
            )}
        </div>
        <div className="border-t border-base p-2"><Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => { setEditing('new'); setOpen(false); }}>New saved reply</Button></div>
      </Popover>
      {editing && <SavedReplyDialog value={editing} onClose={() => setEditing(null)} canShare={!!me?.role.isAdmin} onSaved={() => qc.invalidateQueries({ queryKey: ['saved-replies'] })} />}
      <ConfirmDialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} danger confirmLabel="Delete" title={`Delete “${deleting?.title ?? ''}”?`}
        description={deleting?.shared ? 'It is removed for the whole team.' : undefined}
        onConfirm={async () => {
          try { await api.del(`/inbox/saved-replies/${deleting!.id}`); qc.invalidateQueries({ queryKey: ['saved-replies'] }); toast.success('Saved reply deleted'); setDeleting(null); }
          catch (e) { toast.error(errorMessage(e)); }
        }} />
    </>
  );
}

function SavedReplyDialog({ value, onClose, canShare, onSaved }: { value: SavedReply | 'new'; onClose: () => void; canShare: boolean; onSaved: () => void }) {
  const isNew = value === 'new';
  const f = useForm(isNew ? { title: '', body: '', shared: false } : { title: value.title, body: value.body, shared: value.shared }, (v) => check(savedReplySchema, v));
  const [saving, setSaving] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const { shared, ...text } = f.values;
    try {
      if (isNew) await api.post('/inbox/saved-replies', f.values);
      else await api.patch(`/inbox/saved-replies/${value.id}`, { ...text, ...(canShare && { shared }) });
      onSaved(); onClose(); toast.success('Saved reply saved');
    } catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={isNew ? 'New saved reply' : 'Edit saved reply'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="sr-form" variant="primary" loading={saving}>Save</Button></>}>
      <form id="sr-form" {...f.bind} onSubmit={save} className="space-y-3" noValidate>
        <Field label="Title" htmlFor="sr-title" name="title" required error={f.errors.title}><Input id="sr-title" maxLength={80} value={f.values.title} onChange={(e) => f.set('title', e.target.value)} placeholder="Opening hours" /></Field>
        <Field label="Text" htmlFor="sr-body" name="body" required error={f.errors.body} hint="{{first_name}} and {{name}} become the customer’s name, {{agent}} your name.">
          <Textarea id="sr-body" rows={5} maxLength={4000} value={f.values.body} onChange={(e) => f.set('body', e.target.value)} />
        </Field>
        {canShare && <Checkbox checked={f.values.shared} onChange={(v) => f.set('shared', v)} label="Share with the whole team" />}
      </form>
    </Dialog>
  );
}
