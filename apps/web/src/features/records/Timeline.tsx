import { useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRightLeft, Bot, CalendarClock, CheckCircle2, Circle, Mail, MessageSquare, Phone, Pin, PinOff, Trash2, Users, Flag, CheckSquare, History, Video, CircleDollarSign } from 'lucide-react';
import { CHANNEL_LABELS, type ChannelKind } from '@crm/shared';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { stepLabel } from '../documents/Reminders.tsx';
import { cn } from '../../lib/cn.ts';
import { Tabs } from '../../components/ui/controls.tsx';
import { dateTime, dueLabel, fromLocalInput, money, relative, toLocalInput } from '../../lib/format.ts';
import { useCan, useMe } from '../../lib/hooks.ts';
import type { Activity, RecordType } from '../../lib/types.ts';
import { Avatar, Button, Card, ErrorState, IconButton, Input, Segmented, Select, Skeleton, Textarea } from '../../components/ui/primitives.tsx';
import { DeleteButton } from '../../components/ui/overlays.tsx';
import { ChatDay, type ChatDayData } from '../inbox/ChatDay.tsx';
import { changesInWords, describeThing, FIELD_LABELS, isRecord, readChanges, useNames, type Names } from './changes.ts';
import { UserSelect } from './form.tsx';

export const ACTIVITY_ICON = { task: CheckSquare, call: Phone, meeting: Users, email: Mail, deadline: Flag } as const;
const KINDS = ['task', 'call', 'meeting', 'email', 'deadline'] as const;

interface TimelineItem { type: 'note' | 'activity' | 'event' | 'chat' | 'call' | 'comment'; at: string; data: Record<string, any> }
interface TimelineData { upcoming?: Activity[]; items: TimelineItem[]; nextCursor: string | null }

/** The filters, and what each says when it is empty. */
const NOTHING = { all: 'Nothing here yet.', chat: 'No chats yet.', note: 'No notes yet.', activity: 'No finished activities yet.', event: 'No changes recorded yet.' };

/** A link inside a line of text: underlined, so it doesn't stand out by colour alone. */
const IN_TEXT = 'text-brand-600 underline decoration-from-font underline-offset-2 dark:text-brand-200';

const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.toISOString(); };

export function Timeline({ type, id }: { type: RecordType; id: number }) {
  const qc = useQueryClient();
  const key = ['timeline', type, id];
  const [filter, setFilter] = useState<keyof typeof NOTHING>('all');
  const hasChats = useCan()('conversation', 'view') && type !== 'deal'; // a deal shows no chats: they may be about other deals
  const filters: { value: typeof filter; label: string }[] = [{ value: 'all', label: 'All' }, ...(hasChats ? [{ value: 'chat' as const, label: 'Chats' }] : []), { value: 'note', label: 'Notes' }, { value: 'activity', label: 'Activities' }, { value: 'event', label: 'Changes' }];
  // History is paged ("Load more"); the filter is applied by the server so every page is full.
  const feed = useInfiniteQuery({
    queryKey: [...key, filter], initialPageParam: '',
    queryFn: ({ pageParam }) => api.get<TimelineData>(`/timeline/${type}/${id}${qsOf({ kind: filter, ...(pageParam ? { before: pageParam } : {}) })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const isLoading = feed.isLoading;
  const upcoming = feed.data?.pages[0]?.upcoming ?? [];
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['activity-counts'] }); qc.invalidateQueries({ queryKey: [type + 's'] }); };
  const items = feed.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-4">
      <Composer type={type} id={id} onDone={refresh} />
      <Card title={<span className="flex items-center gap-1.5"><CalendarClock className="size-4 text-brand-600" />Up next</span>} padded={false}>
        {isLoading ? <div className="p-4"><Skeleton className="h-10" /></div>
          : feed.isError && !feed.data ? <ErrorState message={errorMessage(feed.error)} onRetry={() => feed.refetch()} />
          : upcoming.length ? <ul className="divide-y divide-[var(--border)]">{upcoming.map((a) => <UpcomingRow key={a.id} a={a} onChange={refresh} />)}</ul>
          : <p className="px-4 py-5 text-sm text-muted">No open activities. Plan the next step so nothing slips.</p>}
      </Card>
      <Card title="History" padded={false} actions={<>
        <div className="max-sm:hidden"><Segmented size="sm" value={filter} onChange={setFilter} options={filters} /></div>
        <Select aria-label="Show in the history" className="h-8 w-auto text-xs sm:hidden" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>{filters.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</Select>
      </>}>
        {isLoading ? <div className="space-y-3 p-4"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
          : feed.isError && !feed.data ? <ErrorState message={errorMessage(feed.error)} onRetry={() => feed.refetch()} />
          : (
            <>
              <ol className="relative space-y-0 px-4 py-2">
                {items.map((it) => <FeedItem key={`${it.type}-${it.data.id}-${it.data.day ?? ''}`} it={it} recordType={type} recordId={id} onChange={refresh} />)}
                {!items.length && <li className="py-6 text-center text-sm text-muted">{NOTHING[filter]}</li>}
              </ol>
              {feed.hasNextPage && (
                <div className="flex justify-center border-t border-base p-2">
                  <Button size="sm" variant="ghost" disabled={feed.isFetchingNextPage} onClick={() => feed.fetchNextPage()}>{feed.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>
                </div>
              )}
              {feed.isFetchNextPageError && <p className="px-4 pb-2 text-center text-xs text-rose-600" role="alert">Couldn’t load more. {errorMessage(feed.error)}</p>}
            </>
          )}
      </Card>
    </div>
  );
}

function Composer({ type, id, onDone }: { type: RecordType; id: number; onDone: () => void }) {
  const { data: me } = useMe();
  const [tab, setTab] = useState<'note' | 'activity' | 'call'>('note');
  const [note, setNote] = useState('');
  const [act, setAct] = useState({ kind: 'task' as Activity['kind'], subject: '', dueAt: tomorrow9(), assigneeId: me?.user.id ?? null as number | null, reminder: '15' });
  const [call, setCall] = useState({ subject: 'Call', outcome: '', direction: 'outbound', description: '' });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const link = [{ entityType: type, entityId: id }];
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setSaving(true); setErr(null);
    try { await fn(); toast.success(ok); onDone(); return true; } catch (e) { setErr(errorMessage(e)); return false; } finally { setSaving(false); }
  };
  return (
    <Card padded={false}>
      <Tabs label="Add to the record" className="px-3 pt-2" value={tab} onChange={(k) => { setTab(k); setErr(null); }}
        items={[{ value: 'note', label: 'Note', icon: <MessageSquare className="size-4" /> }, { value: 'activity', label: 'Activity', icon: <CalendarClock className="size-4" /> },
          { value: 'call', label: 'Log call', icon: <Phone className="size-4" /> }]} />
      <div className="space-y-3 p-3">
        {tab === 'note' && (
          <>
            <Textarea aria-label="Note" placeholder="Write a note…" value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
            <div className="flex justify-end"><Button variant="primary" size="sm" loading={saving} disabled={!note.trim()}
              onClick={async () => { if (await run(() => api.post('/notes', { entityType: type, entityId: id, body: note }), 'Note added')) setNote(''); }}>Add note</Button></div>
          </>
        )}
        {tab === 'activity' && (
          <>
            <div className="flex flex-wrap gap-1.5">
              {KINDS.map((k) => {
                const Icon = ACTIVITY_ICON[k];
                return (
                  <button key={k} type="button" onClick={() => setAct((s) => ({ ...s, kind: k }))} aria-pressed={act.kind === k}
                    className={cn('inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium capitalize', act.kind === k ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-600/20 dark:text-brand-100' : 'border-base text-muted')}>
                    <Icon className="size-3.5" />{k}
                  </button>
                );
              })}
            </div>
            <Input aria-label="Subject" placeholder={act.kind === 'call' ? 'Call to confirm requirements' : 'What needs to happen?'} value={act.subject} onChange={(e) => setAct((s) => ({ ...s, subject: e.target.value }))} />
            <div className="grid gap-2 sm:grid-cols-3">
              <Input aria-label="Due" type="datetime-local" value={toLocalInput(act.dueAt)} onChange={(e) => setAct((s) => ({ ...s, dueAt: fromLocalInput(e.target.value) ?? '' }))} />
              <UserSelect value={act.assigneeId} onChange={(v) => setAct((s) => ({ ...s, assigneeId: v }))} />
              <Select aria-label="Reminder" value={act.reminder} onChange={(e) => setAct((s) => ({ ...s, reminder: e.target.value }))}>
                <option value="">No reminder</option><option value="0">At due time</option><option value="15">15 min before</option><option value="60">1 hour before</option><option value="1440">1 day before</option>
              </Select>
            </div>
            <div className="flex justify-end"><Button variant="primary" size="sm" loading={saving} disabled={!act.subject.trim()}
              onClick={async () => {
                const ok = await run(() => api.post('/activities', {
                  kind: act.kind, subject: act.subject, dueAt: act.dueAt || null, assigneeId: act.assigneeId,
                  reminderMinutesBefore: act.reminder === '' || !act.dueAt ? null : Number(act.reminder), links: link,
                }), 'Activity scheduled');
                if (ok) setAct((s) => ({ ...s, subject: '', dueAt: tomorrow9() }));
              }}>Schedule</Button></div>
          </>
        )}
        {tab === 'call' && (
          <>
            <div className="grid gap-2 sm:grid-cols-[1fr_140px]">
              <Input aria-label="Subject" value={call.subject} onChange={(e) => setCall((s) => ({ ...s, subject: e.target.value }))} />
              <Select aria-label="Direction" value={call.direction} onChange={(e) => setCall((s) => ({ ...s, direction: e.target.value }))}>
                <option value="outbound">Outgoing</option><option value="inbound">Incoming</option>
              </Select>
            </div>
            <Select aria-label="Outcome" value={call.outcome} onChange={(e) => setCall((s) => ({ ...s, outcome: e.target.value }))}>
              <option value="">Outcome…</option>
              {['Connected', 'Left voicemail', 'No answer', 'Wrong number', 'Busy'].map((o) => <option key={o}>{o}</option>)}
            </Select>
            <Textarea aria-label="Call notes" placeholder="What was discussed?" value={call.description} onChange={(e) => setCall((s) => ({ ...s, description: e.target.value }))} rows={2} />
            <div className="flex justify-end"><Button variant="primary" size="sm" loading={saving} disabled={!call.subject.trim()}
              onClick={async () => {
                const ok = await run(() => api.post('/activities', {
                  kind: 'call', subject: call.subject, outcome: call.outcome || null, direction: call.direction, description: call.description || null,
                  status: 'done', dueAt: new Date().toISOString(), links: link,
                }), 'Call logged');
                if (ok) setCall({ subject: 'Call', outcome: '', direction: 'outbound', description: '' });
              }}>Log call</Button></div>
          </>
        )}
        {err && <p className="text-sm text-rose-600" role="alert">{err}</p>}
      </div>
    </Card>
  );
}

/** What deleting this activity asks and does. */
export const deleteTexts = (a: Activity) => (a.booking ? {
  title: 'Delete this booked meeting?', confirmLabel: 'Delete and email', description: `${a.booking.name} booked it online and gets an email that it is canceled. This can’t be undone.`,
} : {
  title: 'Delete this activity?', description: `“${a.subject}” disappears from the lists, the calendar and the history of its records. This can’t be undone.`,
});

export function UpcomingRow({ a, onChange, showLinks }: { a: Activity; onChange: () => void; showLinks?: boolean }) {
  const due = dueLabel(a.dueAt);
  const Icon = ACTIVITY_ICON[a.kind] ?? CheckSquare;
  const [busy, setBusy] = useState(false);
  const complete = async () => {
    setBusy(true);
    try {
      await api.patch(`/activities/${a.id}`, { status: 'done' });
      onChange();
      toast.success('Marked as done', { action: { label: 'Undo', onClick: async () => { await api.patch(`/activities/${a.id}`, { status: 'open' }); onChange(); } } });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    try { await api.del(`/activities/${a.id}`); onChange(); toast.success(a.booking ? `Canceled — ${a.booking.name} gets an email` : 'Activity deleted'); } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <button type="button" disabled={busy} onClick={complete} aria-label={`Complete ${a.subject}`} className="mt-0.5 text-muted hover:text-emerald-600"><Circle className="size-[18px]" /></button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-sm font-medium"><Icon className="size-3.5 shrink-0 text-muted" /><span className="truncate">{a.subject}</span></div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
          <span className={cn(due.tone === 'overdue' ? 'font-medium text-rose-600' : due.tone === 'today' ? 'font-medium text-amber-600' : 'text-muted')}>{due.tone === 'overdue' ? `Overdue · ${due.text}` : due.text}</span>
          {a.assigneeName && <span className="text-muted">· {a.assigneeName}</span>}
          {showLinks && a.links.map((l) => <span key={`${l.entityType}${l.entityId}`} className="text-muted">· {l.title}</span>)}
        </div>
      </div>
      <DeleteButton label="Delete activity" {...deleteTexts(a)} onDelete={remove} />
    </li>
  );
}

const CHAT_CHANNEL: Record<string, string> = { telegram_bot: 'Telegram', whatsapp: 'WhatsApp' };

/** What the team did with an Inbox conversation: taken, assigned, closed, reopened, linked. */
function describeChatEvent(d: Record<string, any>, userName: Names['user']): { icon: typeof History; text: string } {
  const ch = d.changes ?? {};
  const chat = d.channelKind ? `the ${CHANNEL_LABELS[d.channelKind as ChannelKind] ?? ''} conversation` : 'the conversation';
  // One change can do several things: "Reopened and assigned the WhatsApp conversation to Rita".
  const did: string[] = [];
  let end = '';
  if (ch.status) did.push(ch.status[1] === 'closed' ? 'closed' : 'reopened');
  if (ch.contact_id || ch.lead_id) did.push((ch.contact_id ?? ch.lead_id)[1] === null ? 'unlinked' : 'linked');
  if (ch.assignee_id) {
    const to = ch.assignee_id[1];
    if (to === null) did.push('unassigned');
    else if (Number(to) === Number(d.actorId)) { did.push('took'); if (ch.via === 'reply') end = ' by answering'; }
    else { did.push('assigned'); end = ` to ${userName(Number(to))}`; }
  }
  if (ch.needs_answer && !did.length) return { icon: MessageSquare, text: ch.needs_answer[1] ? 'Said that the customer still waits for an answer' : 'Said that no answer is needed' };
  const text = `${did.join(' and ') || 'changed'} ${chat}${end}`;
  return { icon: MessageSquare, text: text[0].toUpperCase() + text.slice(1) };
}

/** `full` is the same with nothing cut, when something was. */
export function describeEvent(d: Record<string, any>, names: Names): { icon: typeof History; text: string; full?: string; tone?: string } {
  const ch = d.changes ?? {}, userName = names.user;
  /** What else changed with it, for example the answers to what a stage asks. */
  const also = (max?: number) => { const t = changesInWords(readChanges({ ...d, changes: { custom: ch.custom } }, names), max); return t && `\n${t}`; };
  const cut = (say: (max?: number) => string) => {
    const lines = say(80).split('\n'), full = say(), text = (lines.length > 5 ? lines.slice(0, 4) : lines).join('\n');
    return full === text ? { text } : { text, full };
  };
  const stage = Array.isArray(ch.stage) ? ch.stage : null;
  const imp = ch._import as { id: number; file: string; undo?: boolean } | undefined;
  const viaImport = imp ? ` by import of ${imp.file}` : '';
  if (d.entityType === 'conversation') return describeChatEvent(d, userName);
  if (!isRecord(d.entityType) && ['created', 'updated', 'deleted', 'scheduled', 'sent', 'canceled'].includes(d.action)) return { icon: History, ...cut((max) => describeThing(d, names, max)) };
  switch (d.action) {
    case 'created': return { icon: Flag, text: `${d.entityType[0].toUpperCase()}${d.entityType.slice(1)} created${ch.fromLead ? ' from a lead' : ''}${viaImport}${stage?.[1] ? ` in ${stage[1]}` : ''}` };
    case 'stage_changed': {
      const to = ch.pipeline && names.pipeline(Number(ch.pipeline[1]));
      return { icon: ArrowRightLeft, ...cut((max) => `Stage: ${stage?.[0]} → ${stage?.[1]}${to ? ` in ${to}` : ''}${also(max)}`) };
    }
    case 'won': return { icon: CheckCircle2, ...cut((max) => `Deal won${stage?.[1] ? ` (${stage[1]})` : ''}${also(max)}`), tone: 'text-emerald-600' };
    case 'lost': return { icon: Flag, ...cut((max) => `Deal lost${ch.lostReason?.[1] ? ` — ${ch.lostReason[1]}` : ''}${also(max)}`), tone: 'text-rose-600' };
    case 'converted': return { icon: CheckCircle2, text: 'Lead converted', tone: 'text-emerald-600' };
    case 'disqualified': return { icon: Flag, text: 'Lead disqualified', tone: 'text-rose-600' };
    case 'reopened': return { icon: ArrowRightLeft, text: `Reopened in ${stage?.[1]}` };
    case 'deleted': return { icon: Trash2, text: imp?.undo ? `Moved to recycle bin (import of ${imp.file} undone)` : 'Moved to recycle bin' };
    case 'restored': return { icon: History, text: 'Restored from recycle bin' };
    case 'document_created': return { icon: History, text: `Created a draft ${ch.document?.kind ?? 'document'}` };
    case 'document_deleted': return { icon: Trash2, text: `Deleted a draft ${ch.document?.kind ?? 'document'}` };
    case 'quote_sent': case 'quote_accepted': case 'quote_declined': case 'invoice_sent': case 'invoice_paid': case 'invoice_void': {
      const [kind, st] = String(d.action).split('_');
      const label = { sent: 'sent', accepted: 'accepted', declined: 'declined', paid: 'paid', void: 'voided' }[st] ?? st;
      // Answered by the customer on their link: say so, with who accepted and their note or reason.
      const online = ch.via === 'online' ? (st === 'accepted' ? ` online by ${ch.by}${ch.note ? ` — “${ch.note}”` : ''}` : ` online${ch.reason ? ` — “${ch.reason}”` : ''}`) : '';
      return { icon: History, text: `${kind === 'quote' ? 'Quote' : 'Invoice'} ${ch.document?.number ?? ''} ${label}${online}`, tone: st === 'paid' || st === 'accepted' ? 'text-emerald-600' : undefined };
    }
    case 'quote_viewed': case 'invoice_viewed':
      return { icon: History, text: `The customer opened ${d.action === 'quote_viewed' ? 'quote' : 'invoice'} ${ch.document?.number ?? ''} from the link` };
    case 'invoice_payment': return { icon: CircleDollarSign, text: `Received ${money(String(ch.amount), ch.document?.currency)} for invoice ${ch.document?.number ?? ''}${ch.paidInFull ? ' — paid in full' : ''}`, tone: 'text-emerald-600' };
    case 'invoice_payment_removed': return { icon: CircleDollarSign, text: `Removed a payment of ${money(String(ch.amount), ch.document?.currency)} from invoice ${ch.document?.number ?? ''}` };
    case 'statement_emailed': return { icon: Mail, text: `Emailed a statement of account${ch.to ? ` to ${[ch.to].flat().join(', ')}` : ''}` };
    case 'receipt_emailed':
      return { icon: Mail, text: `Emailed receipt ${ch.receipt ?? ''} for ${money(String(ch.amount), ch.document?.currency)}${ch.to ? ` to ${[ch.to].flat().join(', ')}` : ''}` };
    case 'quote_emailed': case 'invoice_emailed':
      return { icon: Mail, text: `Emailed ${d.action === 'quote_emailed' ? 'quote' : 'invoice'} ${ch.document?.number ?? ''}${ch.to ? ` to ${[ch.to].flat().join(', ')}` : ''}` };
    case 'invoice_recurring': return { icon: History, text: `${ch.sent ? 'Sent' : 'Prepared'} recurring invoice ${ch.document?.number ?? ''}` };
    case 'webhook_sent': return { icon: History, text: `Automation called a webhook${ch.host ? ` on ${ch.host}` : ''} (HTTP ${ch.status ?? '?'})` };
    case 'file_added': return { icon: History, text: `Added file ${ch.file?.name ?? ''}` };
    case 'file_removed': return { icon: Trash2, text: `Deleted file ${ch.file?.name ?? ''}` };
    case 'merged_into': return { icon: History, text: `Merged into ${ch.into?.name ?? 'another record'} (#${ch.into?.id})` };
    case 'merge_undone': return ch.restored
      ? { icon: History, text: `Merge undone — ${(ch.restored as { name: string | null }[]).map((r) => r.name ?? 'a record').join(', ')} separate again` }
      : { icon: History, text: `Restored: the merge into ${ch.from?.name ?? 'another record'} was undone` };
    case 'merged': {
      const chosen = Object.keys(ch).filter((k) => !['merged', 'movedMethods'].includes(k) && !k.startsWith('_')).map((k) => FIELD_LABELS[k] ?? k.replace(/^custom\./, ''));
      return { icon: History, text: `Merged with ${ch.merged?.name ?? 'a duplicate'} (#${ch.merged?.id})${chosen.length ? ` — took ${[...new Set(chosen)].join(', ')}` : ''}` };
    }
    case 'invoice_reminder': {
      const to = [...((ch.to as string[] | undefined) ?? []), ...(ch.chats ? [`${ch.chats} Telegram chat${ch.chats === 1 ? '' : 's'}`] : [])].join(', ');
      const step = String(ch.step);
      return { icon: History, text: `Payment reminder for ${ch.document?.number ?? 'an invoice'}${step.startsWith('manual:') ? '' : ` (${stepLabel(step).toLowerCase()})`}${to ? ` to ${to}` : ''}` };
    }
    case 'booked': return { icon: CheckCircle2, text: `Booked “${ch.page ?? 'a meeting'}” online for ${ch.start ? dateTime(String(ch.start)) : 'a time'}` };
    case 'booking_moved': return { icon: History, text: `Moved ${ch.by === 'team' ? 'the' : 'their'} online booking “${ch.title ?? ''}” from ${ch.from ? dateTime(String(ch.from)) : '?'} to ${ch.to ? dateTime(String(ch.to)) : '?'}${ch.host ? `, now with ${userName(Number(ch.host))}` : ''}` };
    case 'booking_changed': {
      const now = [ch.host && `with ${userName(Number(ch.host))}`, ch.place && `at ${ch.place}`, ch.minutes && `${ch.minutes} minutes long`].filter(Boolean).join(', ');
      return { icon: History, text: `Changed the online booking “${ch.title ?? ''}”${now ? `: now ${now}` : ''}` };
    }
    case 'booking_canceled': if (ch.by === 'team') return { icon: Trash2, text: `Canceled the online booking “${ch.title ?? ''}” for ${ch.start ? dateTime(String(ch.start)) : 'a time'}${ch.reason ? `: “${ch.reason}”` : ''}` };
      return { icon: Trash2, text: `Canceled their online booking “${ch.title ?? ''}” for ${ch.start ? dateTime(String(ch.start)) : 'a time'}` };
    case 'feedback_requested': return { icon: History, text: `Asked ${ch.to ?? 'the customer'} for feedback` };
    case 'feedback_received': return { icon: CheckCircle2, text: `Customer rated ${ch.rating}/5${ch.comment ? `: “${ch.comment}”` : ''}`, tone: Number(ch.rating) <= 2 ? 'text-rose-600' : undefined };
    case 'feedback_changed': return { icon: History, text: `Customer changed their rating to ${ch.rating}/5${ch.comment ? `: “${ch.comment}”` : ''}` };
    case 'invoice_reminders_off': return { icon: History, text: `Turned off payment reminders for ${ch.document?.number ?? 'an invoice'}` };
    case 'invoice_reminders_on': return { icon: History, text: `Turned payment reminders back on for ${ch.document?.number ?? 'an invoice'}` };
    case 'email_unsubscribed': return { icon: Flag, text: ch.via === 'link' ? 'Unsubscribed from broadcast emails (their unsubscribe link)' : 'Opted out of broadcast emails' };
    case 'email_resubscribed': return { icon: History, text: ch.via === 'link' ? 'Subscribed to broadcast emails again (their link)' : 'Opted back in to broadcast emails' };
    case 'chat_opted_out': return { icon: Flag, text: `${ch.via === 'customer' ? 'Replied STOP: no more broadcasts' : 'Opted out of broadcasts'} on ${CHAT_CHANNEL[String(ch.channel)] ?? 'chat'}${ch.channelName ? ` (${ch.channelName})` : ''}` };
    case 'chat_opted_in': return { icon: History, text: `${ch.via === 'customer' ? 'Replied START: broadcasts again' : 'Opted back in to broadcasts'} on ${CHAT_CHANNEL[String(ch.channel)] ?? 'chat'}${ch.channelName ? ` (${ch.channelName})` : ''}` };
    case 'joined': return { icon: History, text: 'Accepted the invitation' };
    case 'password_changed': return { icon: History, text: 'Changed their password' };
    case 'password_reset': return { icon: History, text: 'Set a new password with the link from the email' };
    case 'email_changed': return { icon: History, text: `Sign-in email: ${ch.Email?.[0]} → ${ch.Email?.[1]}` };
    case 'field_rules_changed': return { icon: History, text: 'Changed which fields the role can see and edit' };
    case 'two_step_turned_on': return { icon: History, text: 'Turned on their two-step sign-in' };
    case 'two_step_turned_off': return { icon: History, text: 'Turned off their two-step sign-in' };
    case 'two_step_required': return { icon: History, text: 'Made two-step sign-in compulsory' };
    case 'two_step_optional': return { icon: History, text: 'Made two-step sign-in optional' };
    case 'owner_changed': return { icon: Users, text: `Owner: ${ch.owner?.[0] ? userName(Number(ch.owner[0])) : 'nobody'} → ${userName(Number(ch.owner?.[1]))}` };
    case 'calendar_link_made': return { icon: History, text: 'Made a calendar link for themselves' };
    case 'calendar_link_removed': return { icon: History, text: 'Turned off their calendar link' };
    case 'outside_calendar_added': return { icon: History, text: `Added a calendar that blocks bookings (${ch.host})` };
    case 'outside_calendar_removed': return { icon: History, text: `Removed a calendar that blocks bookings (${ch.host})` };
    case 'updated': return { icon: History, ...cut((max) => `${changesInWords(readChanges(d, names), max) || 'Updated'}${viaImport}`) };
    default: return { icon: History, text: describeThing(d, names) };
  }
}

/** One line for each change. Long values and long lists are cut; one click shows all of it. */
export function EventText({ text, full, className }: { text: string; full?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={cn('whitespace-pre-line', className)}>{open ? full : text}
      {full && <>{' '}<button type="button" aria-expanded={open} className="whitespace-nowrap text-xs font-medium text-brand-600 hover:underline dark:text-brand-200" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button></>}
    </span>
  );
}

function FeedItem({ it, recordType, recordId, onChange }: { it: TimelineItem; recordType: string; recordId: number; onChange: () => void }) {
  const names = useNames();
  const d = it.data;
  // Which deal or lead it belongs to, when not to this record itself (an activity: when it isn't linked to it).
  const links: { entityType: string; entityId: number; title: string }[] = d.links ?? [];
  const isThis = (l: { entityType: string; entityId: number }) => l.entityType === recordType && Number(l.entityId) === recordId;
  const from = it.type === 'activity' ? (links.some(isThis) ? undefined : links.find((l) => l.entityType === 'deal' || l.entityType === 'lead'))
    : d.entityType && !isThis(d as never) ? { entityType: d.entityType as string, entityId: d.entityId as number, title: d.entityTitle as string | null } : undefined;
  const via = !from ? null : !from.title || from.title === `Restricted ${from.entityType}` ? <span className="text-muted"> · on a related {from.entityType}</span>
    : from.entityType === 'conversation' ? <span className="text-muted"> · <Link className={IN_TEXT} to={`/inbox/${from.entityId}`}>{from.title}</Link></span>
    : <span className="text-muted"> · on {from.entityType} <Link className={IN_TEXT} to={`/${from.entityType}s/${from.entityId}`}>{from.title}</Link></span>;
  if (it.type === 'chat') return <ChatDay d={d as ChatDayData} />;
  if (it.type === 'call') {
    return (
      <li className="flex gap-3 border-b border-base py-3 last:border-0">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"><Video className="size-4" /></span>
        <div className="min-w-0 flex-1 text-sm">
          <div><span className="font-medium">Video call, {d.minutes} min</span> <span className="text-xs text-muted">· {relative(d.startedAt)} · from <Link className={IN_TEXT} to={`/inbox/${d.conversationId}`}>{CHANNEL_LABELS[d.channelKind as ChannelKind] ?? 'the Inbox'}</Link></span></div>
          {d.people.length > 0 && <p className="mt-0.5 break-words text-[13px] text-muted">With {d.people.join(', ')}</p>}
          {d.createdByName && <div className="text-xs text-muted">Started by {d.createdByName}</div>}
        </div>
      </li>
    );
  }
  if (it.type === 'comment') {
    return (
      <li className="flex gap-3 border-b border-base py-3 last:border-0">
        <Avatar name={d.authorName ?? '?'} />
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted"><span className="font-medium text-[var(--text)]">{d.authorName ?? 'A former colleague'}</span> · {relative(d.createdAt)} · comment in <Link className={IN_TEXT} to={`/inbox/${d.conversationId}`}>{CHANNEL_LABELS[d.channelKind as ChannelKind] ?? 'the Inbox'}</Link>{d.notifiedNames.length > 0 && ` · asked ${d.notifiedNames.join(', ')}`}</div>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2 text-sm dark:border-amber-500/50 dark:bg-amber-500/10">{d.body}</p>
        </div>
      </li>
    );
  }
  if (it.type === 'note') {
    const toggle = async () => { try { await api.patch(`/notes/${d.id}`, { isPinned: !d.isPinned }); onChange(); } catch (e) { toast.error(errorMessage(e)); } };
    const del = async () => { try { await api.del(`/notes/${d.id}`); onChange(); toast.success('Note deleted'); } catch (e) { toast.error(errorMessage(e)); } };
    return (
      <li className="group flex gap-3 border-b border-base py-3 last:border-0">
        {d.authorType === 'automation' ? <span className="flex size-8 items-center justify-center rounded-full bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-200"><Bot className="size-4" /></span> : <Avatar name={d.authorName} />}
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted"><span className="font-medium text-[var(--text)]">{d.authorType === 'automation' ? 'Automation' : d.authorName}</span> · {relative(d.createdAt)}{via}{d.isPinned && <span className="ml-1 text-amber-600">· pinned</span>}</div>
          <p className={cn('mt-1 whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm', d.isPinned ? 'bg-amber-50 dark:bg-amber-500/10' : 'bg-[var(--surface-2)]')}>{d.body}</p>
        </div>
        <div className="flex flex-col opacity-60 group-hover:opacity-100 max-md:opacity-100">
          <IconButton size="sm" label={d.isPinned ? 'Unpin' : 'Pin'} onClick={toggle}>{d.isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}</IconButton>
          <DeleteButton label="Delete note" title="Delete this note?" onDelete={del} />
        </div>
      </li>
    );
  }
  if (it.type === 'activity') {
    const Icon = ACTIVITY_ICON[d.kind as keyof typeof ACTIVITY_ICON] ?? CheckSquare;
    return (
      <li className="flex gap-3 border-b border-base py-3 last:border-0">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"><Icon className="size-4" /></span>
        <div className="min-w-0 flex-1 text-sm">
          <div><span className="font-medium">{d.subject}</span> <span className="text-xs text-muted">· {d.status === 'done' ? `completed${d.completedByName ? ` by ${d.completedByName}` : ''}` : d.status} {relative(d.completedAt ?? d.updatedAt)}{via}</span></div>
          {(d.outcome || d.description) && <p className="mt-0.5 whitespace-pre-wrap text-[13px] text-muted">{[d.outcome, d.description].filter(Boolean).join(' — ')}</p>}
          <div className="text-xs text-muted">{[d.assigneeName && d.assigneeName !== d.completedByName && `Assigned to ${d.assigneeName}`, d.dueAt && `Due ${dateTime(d.dueAt)}`].filter(Boolean).join(' · ')}</div>
        </div>
      </li>
    );
  }
  const ev = describeEvent(d, names);
  const Icon = ev.icon;
  return (
    <li className="flex gap-3 border-b border-base py-2.5 last:border-0">
      <span className="flex size-8 shrink-0 items-center justify-center"><Icon className={cn('size-4 text-muted', ev.tone)} /></span>
      <div className="min-w-0 flex-1 pt-1.5 text-[13px]">
        <EventText className={cn('break-words', ev.tone)} text={ev.text} full={ev.full} />
        {d.changes?._from && <span className="text-xs text-muted"> · from merged {d.changes._from.name} #{d.changes._from.id}</span>}
        <span className="text-xs text-muted"> · {d.actorType === 'automation' ? 'Automation' : d.actorName ?? 'System'} · {relative(d.createdAt)}</span>{via}
      </div>
    </li>
  );
}
