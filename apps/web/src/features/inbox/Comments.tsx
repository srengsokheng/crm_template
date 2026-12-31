import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Lock, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { dateTime, relative } from '../../lib/format.ts';
import { useMe, useMediaQuery } from '../../lib/hooks.ts';
import { Button, IconButton, Select, Textarea } from '../../components/ui/primitives.tsx';
import { DeleteButton } from '../../components/ui/overlays.tsx';
import { NO_COMMENT, rest, useDraft } from './drafts.ts';

/** A comment between colleagues inside a conversation; the customer never sees it. */
export interface ThreadComment { comment: true; id: number; body: string; authorName: string | null; notifiedNames: string[]; createdAt: string; canDelete: boolean }

/** Looks unlike any message, so nobody takes it for something the customer has read. */
export function CommentBubble({ c, conversationId, onDeleted }: { c: ThreadComment; conversationId: number; onDeleted: () => void }) {
  const del = async () => {
    try { await api.del(`/inbox/conversations/${conversationId}/comments/${c.id}`); onDeleted(); toast.success('Comment deleted'); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <li className="flex justify-end">
      <div className="w-fit max-w-[85%] rounded-lg border border-dashed border-amber-400 bg-amber-50 px-3 py-2 text-amber-950 md:max-w-[70%] dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-50">
        <div className="flex items-start gap-1.5 text-[11px]">
          <Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words"><span className="font-semibold">{c.authorName ?? 'A former colleague'}</span> · Team comment{c.notifiedNames.length > 0 && ` · asked ${c.notifiedNames.join(', ')}`} · <span title={dateTime(c.createdAt)}>{relative(c.createdAt)}</span></span>
          {c.canDelete && <DeleteButton label="Delete comment" className="-my-1.5 -mr-1.5" title="Delete this comment?" onDelete={del} />}
        </div>
        <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">{c.body}</p>
      </div>
    </li>
  );
}

interface Person { id: number; name: string }
/** Writes a comment and picks who should look at it. `active`: it is on screen (it stays mounted, to keep its draft). */
/** The box for a reply or a comment: one line that grows with the text, where the browser can do that. */
export const CHAT_BOX = 'field-sizing-content max-h-40 min-h-[2.5rem] min-w-0 flex-1 resize-none! short:max-h-20';

export function CommentForm({ conversationId, assignee, active, onSent }: { conversationId: number; assignee: Person | null; active: boolean; onSent: () => void }) {
  const { data: me } = useMe();
  const wide = useMediaQuery('(min-width: 1200px)');
  const [{ body, asked }, setDraft] = useDraft(conversationId, 'comment', NO_COMMENT);
  const setAsked = (change: (l: Person[]) => Person[]) => setDraft((d) => ({ asked: change(d.asked) }));
  const [saving, setSaving] = useState(false);
  const people = useQuery({ queryKey: ['conversation-colleagues', conversationId, assignee?.id ?? null], enabled: active, queryFn: () => api.get<{ data: Person[] }>(`/inbox/conversations/${conversationId}/colleagues`) });
  const left = (people.data?.data ?? []).filter((p) => !asked.some((a) => a.id === p.id));
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!body.trim() || saving) return;
    setSaving(true);
    try { await api.post(`/inbox/conversations/${conversationId}/comments`, { body: body.trim(), notify: asked.map((a) => a.id) }); setDraft((now) => ({ body: rest(now.body, body.trim()), asked: [] })); onSent(); }
    catch (err) { toast.error(errorMessage(err)); }
    finally { setSaving(false); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } };
  return (
    <form onSubmit={save} className="space-y-2 p-3 short:py-1.5">
      <div className="flex items-end gap-2">
        <Textarea aria-label="Comment for your team" rows={2} maxLength={4000} value={body} onChange={(e) => { const text = e.target.value; setDraft(() => ({ body: text })); }} onKeyDown={onKey}
          placeholder={wide ? 'Write to your team… (Enter to add, Shift+Enter for a new line)' : 'Write to your team…'} className={CHAT_BOX} />
        <Button type="submit" variant="primary" disabled={!body.trim() || saving}>Add comment</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {asked.map((a) => (
          <span key={a.id} className="inline-flex items-center gap-1 rounded-full border border-base surface py-0.5 pl-2.5 pr-1 font-medium">{a.name}
            <IconButton size="sm" label={`Don’t ask ${a.name}`} onClick={() => setAsked((l) => l.filter((x) => x.id !== a.id))}><X className="size-3" /></IconButton></span>
        ))}
        {(left.length > 0 || people.isLoading) && (
          <Select aria-label="Ask a colleague to look at it" className="h-8 w-44 text-xs" value="" disabled={people.isLoading}
            onChange={(e) => { const p = left.find((x) => x.id === Number(e.target.value)); if (p) setAsked((l) => [...l, p]); }}>
            <option value="">Ask a colleague…</option>
            {left.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
        {people.isError && <button type="button" className="font-medium text-rose-700 underline dark:text-rose-300" onClick={() => people.refetch()}>Couldn’t load your colleagues. Try again</button>}
        {assignee && assignee.id !== me?.user.id && !asked.some((a) => a.id === assignee.id) && <span>{assignee.name} (assigned) will be told.</span>}
      </div>
    </form>
  );
}
