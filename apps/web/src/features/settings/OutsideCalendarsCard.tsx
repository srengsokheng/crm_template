import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { relative } from '../../lib/format.ts';
import { Button, Card, ErrorState, Field, Input, Skeleton } from '../../components/ui/primitives.tsx';
import { DeleteButton } from '../../components/ui/overlays.tsx';

interface Calendar { id: number; name: string; host: string; readAt: string | null; checkedAt: string | null; error: string | null; skipped: number; busyWeek: number }
interface State { most: number; data: Calendar[] }

/** Your account → Calendars that block bookings: when you are busy in Google, Outlook or Apple Calendar, nobody can book you. */
export function OutsideCalendarsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['outside-calendars'], queryFn: () => api.get<State>('/account/outside-calendars') });
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'add' | number | null>(null);
  const list = q.data?.data ?? [], open = adding || !list.length;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('add'); setError('');
    try {
      qc.setQueryData(['outside-calendars'], await api.post<State>('/account/outside-calendars', { url }));
      setUrl(''); setAdding(false); toast.success('Calendar added');
    } catch (err) { setError(err instanceof ApiError ? err.fields?.url ?? err.message : errorMessage(err)); } finally { setBusy(null); }
  };
  const check = async (c: Calendar) => {
    setBusy(c.id);
    try {
      const now = await api.post<State>(`/account/outside-calendars/${c.id}/check`);
      qc.setQueryData(['outside-calendars'], now);
      if (!now.data.find((x) => x.id === c.id)?.error) toast.success('Calendar is up to date');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const remove = async (c: Calendar) => {
    try { qc.setQueryData(['outside-calendars'], await api.del<State>(`/account/outside-calendars/${c.id}`)); toast.success('Calendar removed'); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <Card title={<span className="flex items-center gap-1.5"><CalendarClock className="size-4 text-muted" />Calendars that block bookings</span>}>
      {q.isLoading ? <Skeleton className="h-24" /> : q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="space-y-4 text-sm">
          <p className="max-w-prose text-muted">Customers can’t book you while you are busy in your Google, Outlook or Apple calendar. The CRM only keeps when you are busy, not what for.</p>
          {!!list.length && (
            <ul className="divide-y divide-[var(--border)] rounded-lg border border-base">
              {list.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 p-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-medium">{c.name}</p>
                    <p className="text-xs text-muted">
                      {c.name === c.host ? '' : `${c.host} · `}{c.busyWeek ? `busy ${c.busyWeek} ${c.busyWeek === 1 ? 'time' : 'times'} in the next 7 days` : 'nothing in the next 7 days'}
                      {c.readAt && ` · read ${relative(c.readAt)}`}
                    </p>
                    {c.error && <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">{c.error.replace(/\.?$/, '.')} Until this works again, new appointments there don’t block booking times.</p>}
                    {!!c.skipped && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{c.skipped === 1 ? 'One event repeats in a way we can’t read: only its first date blocks bookings.' : `${c.skipped} events repeat in a way we can’t read: only their first date blocks bookings.`}</p>}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button size="sm" loading={busy === c.id} icon={<RefreshCw className="size-3.5" />} onClick={() => void check(c)}>Check now</Button>
                    <DeleteButton label={`Remove ${c.name}`} title={`Remove “${c.name}”?`} confirmLabel="Remove" description="Customers can then book you at times you are busy there." onDelete={() => remove(c)} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {open ? (
            <form onSubmit={(e) => void add(e)} className="space-y-3" noValidate>
              <Field label="Secret address of your calendar" htmlFor="oc-url" error={error} hint="It is stored encrypted and not shown again.">
                <Input id="oc-url" type="url" invalid={!!error} inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://… or webcal://…" value={url} onChange={(e) => { setUrl(e.target.value); setError(''); }} />
              </Field>
              <ul className="list-disc space-y-1.5 pl-5 text-muted">
                <li><span className="font-medium text-[var(--text)]">Google Calendar,</span> on a computer: Settings, choose your calendar on the left, then copy “Secret address in iCal format”.</li>
                <li><span className="font-medium text-[var(--text)]">Outlook</span> on the web: Settings, Calendar, Shared calendars. Publish your calendar with “Can view when I’m busy” and copy the ICS link.</li>
                <li><span className="font-medium text-[var(--text)]">Apple:</span> on iCloud.com or in the Calendar app, share the calendar as a “Public Calendar” and copy the link.</li>
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" loading={busy === 'add'} disabled={!url.trim()}>Add calendar</Button>
                {!!list.length && <Button onClick={() => { setAdding(false); setUrl(''); setError(''); }}>Cancel</Button>}
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              {list.length < q.data!.most && <Button onClick={() => setAdding(true)}>Add another calendar</Button>}
              <p className="text-xs text-muted">Read about every 10 minutes.</p>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
