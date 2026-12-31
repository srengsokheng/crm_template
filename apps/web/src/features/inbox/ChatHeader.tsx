import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, CheckSquare, Handshake, Link2, MoreHorizontal, UserPlus, Video, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { useCan, useMeta } from '../../lib/hooks.ts';
import type { Method } from '../../lib/types.ts';
import { useCreate } from '../../app/create.tsx';
import { Badge, Button, IconButton, Select } from '../../components/ui/primitives.tsx';
import { Menu } from '../../components/ui/overlays.tsx';
import { PageTitle } from '../../components/ui/PageTitle.tsx';
import { startCall } from '../calls/CallPages.tsx';
import { ChannelIcon, LinkDialog, type ConversationDetail } from './InboxPage.tsx';

const link = 'font-medium text-brand-600 hover:underline dark:text-brand-200';

/** Who the chat is with, whose it is, and what can be made of it. Two rows at every size; small spaces put the actions in a menu. */
export function ChatHeader({ d, refresh, update }: { d: ConversationDetail; refresh: () => void; update: (body: Record<string, unknown>, ok: string, undo?: Record<string, unknown>) => void }) {
  const nav = useNavigate();
  const can = useCan();
  const meta = useMeta();
  const qc = useQueryClient();
  const create = useCreate();
  const [linking, setLinking] = useState(false);
  const users = (meta.data?.users ?? []).filter((u) => u.status === 'active');
  const p = d.profile;

  const newContact = () => {
    const [firstName, ...others] = (p.name || d.title).trim().split(/\s+/);
    const telegram = p.username && d.channelKind.startsWith('telegram');
    const methods: Method[] = [{ kind: 'phone', label: 'work', value: p.phone ?? '' }, { kind: 'email', label: 'work', value: p.email ?? '' },
      ...(telegram ? [{ kind: 'messenger', label: 'telegram', value: `@${p.username}` } as Method] : [])];
    create.open('contact', { firstName, lastName: others.join(' '), methods, conversationId: d.id, stay: true });
  };
  const contact = d.contactId && d.contactName ? { id: d.contactId, label: d.contactName } : null;
  const call = async () => {
    // Start a call and send the customer its link in this conversation, then open the call.
    try {
      const c = await startCall({ conversationId: d.id });
      await api.post(`/inbox/conversations/${d.id}/messages`, { body: `Join our video call: ${c.guestUrl}` });
      qc.invalidateQueries({ queryKey: ['inbox-summary'] });
      nav(`/calls/${c.id}`);
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const actions = [
    { label: 'New deal', icon: <Handshake className="size-3.5" />, onSelect: () => create.open('deal', { contacts: [contact], stay: true }), hidden: !contact || !can('deal', 'create') },
    { label: 'New task', icon: <CheckSquare className="size-3.5" />, onSelect: () => create.open('activity', { contact }), hidden: !contact || !can('activity', 'create') },
    { label: 'Video call', icon: <Video className="size-3.5" />, onSelect: call, hidden: !d.canReply || d.kind !== 'direct' },
    { label: 'Link…', icon: <Link2 className="size-3.5" />, onSelect: () => setLinking(true), hidden: !d.canEdit },
  ].filter((a) => !a.hidden);

  const linked = (what: string, name: ReactNode, unlink: string, body: Record<string, unknown>, done: string) => (
    <span className="flex min-w-0 items-center gap-1"><span className="text-muted @max-md:sr-only">{what}:</span><span className="truncate">{name}</span>
      {d.canEdit && <IconButton size="sm" label={unlink} className="shrink-0" onClick={() => update(body, done)}><X className="size-3" /></IconButton>}</span>
  );
  return (
    <header className="@container border-b border-base">
      <PageTitle text={`${d.title} · Inbox`} />
      <h1 className="sr-only md:hidden">Inbox</h1>
      <div className="flex items-center gap-2 px-3 pt-2 md:px-4 short:pt-1">
        <IconButton label="Back to conversations" className="shrink-0 md:hidden" onClick={() => nav('/inbox')}><ArrowLeft className="size-4" /></IconButton>
        <div className="min-w-0 flex-1 short:flex short:items-baseline short:gap-2">
          <h2 className="truncate text-[15px] font-semibold">{d.title}</h2>
          <p className="flex items-center gap-1.5 text-xs text-muted">
            <ChannelIcon kind={d.channelKind} className="shrink-0" /><span className="truncate @max-md:hidden">{d.channelName}</span>
            {d.kind === 'group' && <Badge>Group</Badge>}
            {p.username && <span className="truncate">@{p.username}</span>}
            {p.phone && <a className="shrink-0 hover:underline" href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>{p.phone}</a>}
            {p.email && <span className="truncate">{p.email}</span>}
          </p>
        </div>
        {d.canEdit && (d.status === 'open'
          ? <Button size="sm" className="shrink-0" onClick={() => update({ status: 'closed' }, d.waitingSince ? 'Closed. Their last message had no answer' : 'Conversation closed', { status: 'open', waiting: !!d.waitingSince })}>Close</Button>
          : <Button size="sm" className="shrink-0" onClick={() => update({ status: 'open' }, 'Conversation reopened')}>Reopen</Button>)}
      </div>
      <div className="flex items-center gap-2 px-3 py-1.5 text-xs md:px-4 short:py-1">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {d.contactId ? linked('Contact', d.contactName ? <Link className={link} to={`/contacts/${d.contactId}`}>{d.contactName}</Link> : <span className="text-muted">a contact you can’t see</span>, 'Unlink contact', { contactId: null }, 'Contact unlinked')
            : d.canEdit && d.kind === 'direct' && can('contact', 'create')
              ? <Button size="sm" variant="ghost" className="-ml-2" icon={<UserPlus className="size-3.5" />} onClick={newContact}>Create contact</Button>
              : <span className="truncate text-muted">No contact linked</span>}
          {d.leadId && linked('Lead', d.leadTitle ? <Link className={link} to={`/leads/${d.leadId}`}>{d.leadTitle}</Link> : <span className="text-muted">a lead you can’t see</span>, 'Unlink lead', { leadId: null }, 'Lead unlinked')}
        </div>
        {actions.length > 0 && <div className="hidden shrink-0 items-center @2xl:flex">
          {actions.map((a) => <Button key={a.label} size="sm" variant="ghost" icon={a.icon} onClick={a.onSelect}>{a.label}</Button>)}
        </div>}
        {d.canEdit ? (
          <Select aria-label="Assignee" className="h-8 w-32 shrink-0 text-xs @md:w-40 @md:text-sm" value={d.assigneeId ?? ''}
            onChange={(e) => update({ assigneeId: e.target.value ? Number(e.target.value) : null }, e.target.value ? 'Assigned' : 'Unassigned')}>
            <option value="">Unassigned</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        ) : d.assigneeName && <span className="shrink-0 text-muted">Assigned to {d.assigneeName}</span>}
        {actions.length > 0 && <span className="shrink-0 @2xl:hidden"><Menu trigger={<IconButton label="More actions"><MoreHorizontal className="size-4" /></IconButton>} items={actions} /></span>}
      </div>
      <LinkDialog open={linking} onOpenChange={setLinking} conversationId={d.id} onLinked={refresh} />
    </header>
  );
}
