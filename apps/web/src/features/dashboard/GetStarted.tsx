import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Circle, CircleCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { Button, Card } from '../../components/ui/primitives.tsx';
import { useCreate } from '../../app/create.tsx';

type Key = 'customers' | 'deal' | 'details' | 'team' | 'chat';
const STEPS: Record<Key, { title: string; text: string; to?: string }> = {
  customers: { title: 'Bring in your customers', text: 'Import them from Excel or a CSV file, or add the first one by hand.', to: '/import/contact' },
  deal: { title: 'Add your first deal', text: 'Then move it from stage to stage as it goes on.' },
  details: { title: 'Fill in your company details', text: 'They are printed on quotes and invoices. Set up KHQR there too, so customers can pay by scanning.', to: '/settings/documents' },
  team: { title: 'Invite your team', text: 'Everyone gets a role that decides what they can see and change.', to: '/settings/users' },
  chat: { title: 'Connect your chats', text: 'Answer Telegram, Messenger, Instagram and WhatsApp from one inbox.', to: '/settings/channels' },
};

/** Home, for admins of a new workspace: what to do first. Steps tick themselves; it goes away when all are done or on "Hide". */
export function GetStarted() {
  const qc = useQueryClient();
  const create = useCreate();
  const q = useQuery({ queryKey: ['dashboard', 'get-started'], refetchOnMount: 'always', queryFn: () => api.get<{ show: boolean; steps: { key: Key; done: boolean }[] }>('/get-started') });
  if (!q.data?.show) return null; // only a help: no placeholder while loading, no error in the way
  const { steps } = q.data;
  const hide = async () => {
    try { await api.post('/get-started/hide'); await qc.invalidateQueries({ queryKey: ['dashboard', 'get-started'] }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const row = 'flex w-full items-center gap-3 px-4 py-3 text-left';
  const inside = (s: { key: Key; done: boolean }): ReactNode => (
    <>
      {s.done ? <CircleCheck className="size-5 shrink-0 text-emerald-600" aria-hidden /> : <Circle className="size-5 shrink-0 text-muted" aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className={s.done ? 'text-muted' : 'font-medium'}>{STEPS[s.key].title}{s.done && <span className="sr-only"> (done)</span>}</span>
        {!s.done && <span className="block text-[13px] text-muted">{STEPS[s.key].text}</span>}
      </span>
      {!s.done && <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />}
    </>
  );
  return (
    <Card padded={false} title={<>Get started <span className="ml-1 text-xs font-normal text-muted">{steps.filter((s) => s.done).length} of {steps.length} done</span></>}
      actions={<Button size="sm" variant="ghost" onClick={hide}>Hide</Button>}>
      <ul className="divide-y divide-[var(--border)] text-sm">
        {steps.map((s) => {
          const to = STEPS[s.key].to;
          const open = `${row} hover:bg-[var(--surface-2)]/70`;
          return <li key={s.key}>{s.done ? <div className={row}>{inside(s)}</div> : to ? <Link to={to} className={open}>{inside(s)}</Link> : <button type="button" className={open} onClick={() => create.open('deal')}>{inside(s)}</button>}</li>;
        })}
      </ul>
    </Card>
  );
}
