import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarSync, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { relative } from '../../lib/format.ts';
import { Button, Card, Checkbox, ErrorState, Input, Skeleton } from '../../components/ui/primitives.tsx';
import { ConfirmDialog } from '../../components/ui/overlays.tsx';

interface State { link: { url: string | null; tasks: boolean; createdAt: string; readAt: string | null } | null }

/** Your account → Calendar link: your meetings and calls in Google Calendar, Outlook or Apple Calendar. */
export function CalendarLinkCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['calendar-link'], queryFn: () => api.get<State>('/account/calendar') });
  const [busy, setBusy] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const link = q.data?.link;
  const run = async (fn: () => Promise<State | void>, ok: string) => {
    setBusy(true);
    try { qc.setQueryData(['calendar-link'], (await fn()) ?? { link: null }); toast.success(ok); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const make = () => run(() => api.post<State>('/account/calendar'), link ? 'New link made. The old one no longer works.' : 'Calendar link made');
  /** Ticks at once; back again if it can't be saved. */
  const setTasks = async (tasks: boolean) => {
    const before = q.data;
    qc.setQueryData(['calendar-link'], { link: { ...link!, tasks } });
    try { await api.patch('/account/calendar', { tasks }); toast.success(tasks ? 'Tasks are included' : 'Only meetings and calls'); }
    catch (e) { qc.setQueryData(['calendar-link'], before); toast.error(errorMessage(e)); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(link!.url!); toast.success('Link copied'); } catch { toast.error('Copy failed — select the link and copy it'); } };
  return (
    <Card title={<span className="flex items-center gap-1.5"><CalendarSync className="size-4 text-muted" />Calendar link</span>}>
      {q.isLoading ? <Skeleton className="h-16" /> : q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !link ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="max-w-prose text-muted">See your CRM meetings and calls in Google Calendar, Outlook or Apple Calendar. They stay up to date there; you change them here.</p>
          <Button variant="primary" disabled={busy} onClick={make}>Make a link</Button>
        </div>
      ) : (
        <div className="space-y-4 text-sm">
          {link.url ? (
            <div className="space-y-1.5">
              <div className="flex gap-2">
                <Input aria-label="Your calendar link" readOnly value={link.url} className="min-w-0 flex-1 font-mono text-[13px]" onFocus={(e) => e.target.select()} />
                <Button icon={<Copy className="size-4" />} onClick={copy}>Copy</Button>
              </div>
              <p className="text-xs text-muted">Whoever has this link can see these entries, so don’t share it. {link.readAt ? `A calendar app last read it ${relative(link.readAt)}.` : 'No calendar app has read it yet.'}</p>
            </div>
          ) : <p className="text-amber-700 dark:text-amber-300">Your link still works, but it can’t be shown any more. Make a new one to add it to another app.</p>}
          {link.url && (
            <ul className="list-disc space-y-1.5 pl-5 text-muted">
              <li><span className="font-medium text-[var(--text)]">iPhone, iPad, Mac:</span> <a className="font-medium text-brand-600 hover:underline dark:text-brand-200" href={link.url.replace(/^https?:/, 'webcal:')}>open it in Apple Calendar</a> and confirm.</li>
              <li><span className="font-medium text-[var(--text)]">Google Calendar,</span> on a computer: next to “Other calendars” press +, then “From URL”, and paste the link. It then shows on your phone too.</li>
              <li><span className="font-medium text-[var(--text)]">Outlook:</span> “Add calendar”, then “Subscribe from web”, and paste the link.</li>
              <li>Google and Outlook look for changes only a few times a day, so a new meeting can take hours to appear.</li>
            </ul>
          )}
          <Checkbox checked={link.tasks} disabled={busy} onChange={setTasks} label="Also show tasks, emails and deadlines (they don’t mark you as busy)" />
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => setRenewing(true)}>New link</Button>
            <Button disabled={busy} onClick={() => run(() => api.del('/account/calendar'), 'Calendar link turned off')}>Turn off</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={renewing} onOpenChange={setRenewing} title="Make a new link?" confirmLabel="Make new link" loading={busy}
        description="Do this if someone else got the old one. It stops working at once, and you add the new one to your calendar apps again."
        onConfirm={async () => { await make(); setRenewing(false); }} />
    </Card>
  );
}
