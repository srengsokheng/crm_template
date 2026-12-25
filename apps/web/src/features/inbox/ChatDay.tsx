import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { CHANNEL_LABELS, type ChannelKind } from '@crm/shared';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { date, dateTime } from '../../lib/format.ts';
import { Button, ErrorState, Skeleton } from '../../components/ui/primitives.tsx';
import { Bubble, ChannelIcon, type Message } from './InboxPage.tsx';

/** One day of one Inbox conversation, as GET /timeline returns it. */
export interface ChatDayData {
  id: number; conversationId: number; day: string; title: string; conversationKind: 'direct' | 'group'; channelKind: ChannelKind; channelName: string;
  messages: number; received: number; lastAt: string; lastBody: string; lastDirection: 'in' | 'out'; lastSenderName: string; authorNames: string[]; outside: boolean;
}

/** Who answered that day: the team members, and whether replies were also written outside the CRM. */
function answeredBy(d: ChatDayData): string {
  const names = [...d.authorNames, ...(d.outside ? ['someone outside the CRM'] : [])];
  if (names.length) return `Answered by ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}`;
  return d.received === d.messages ? 'No answer that day' : 'Sent automatically'; // e.g. a confirmation the CRM wrote itself
}

/** A day of chat in a customer's history: who wrote last and who answered; opens to that day's messages in place. */
export function ChatDay({ d }: { d: ChatDayData }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const channel = CHANNEL_LABELS[d.channelKind] ?? 'Chat';
  const last = d.lastDirection === 'in' ? (d.lastSenderName || d.title) : 'Us';
  return (
    <li className="border-b border-base py-3 last:border-0">
      <div className="flex gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700 dark:bg-brand-600/20 dark:text-brand-200"><ChannelIcon kind={d.channelKind} decorative className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted">
            <span className="text-sm font-medium text-[var(--text)]">{channel}</span> · {d.title} · <span title={dateTime(d.lastAt)}>{date(d.day)}</span>
          </div>
          {!open && <p className="mt-0.5 line-clamp-2 break-words text-sm"><span className="text-muted">{last}:</span> {d.lastBody}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}
              className="inline-flex items-center gap-1 font-medium text-brand-600 hover:underline dark:text-brand-200">
              {open ? 'Hide' : 'Show'} {d.messages} message{d.messages === 1 ? '' : 's'}<ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
            </button>
            <span>{answeredBy(d)}</span>
          </div>
        </div>
      </div>
      <div id={panel} hidden={!open}>{open && <DayMessages d={d} />}</div>
    </li>
  );
}

function DayMessages({ d }: { d: ChatDayData }) {
  const q = useInfiniteQuery({
    queryKey: ['inbox', 'day', d.conversationId, d.day], initialPageParam: 0,
    queryFn: ({ pageParam }) => api.get<{ messages: Message[]; hasOlder: boolean }>(`/inbox/conversations/${d.conversationId}/messages${qsOf({ day: d.day, ...(pageParam ? { beforeId: pageParam } : {}) })}`),
    getNextPageParam: (last) => (last.hasOlder ? last.messages[0]?.id : undefined),
  });
  const messages = q.data ? [...q.data.pages].reverse().flatMap((p) => p.messages) : []; // each further page is earlier
  return (
    <div className="mt-2 rounded-lg border border-base p-3 sm:ml-11">
      {q.isLoading ? <div className="space-y-2" role="status" aria-label="Loading messages"><Skeleton className="h-9 w-2/3" /><Skeleton className="ml-auto h-9 w-1/2" /></div>
        : q.isError && !q.data ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
        : (
          <>
            {q.hasNextPage && <div className="mb-2 flex justify-center"><Button size="sm" variant="ghost" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Show earlier messages'}</Button></div>}
            {q.isFetchNextPageError && <p className="mb-2 text-center text-xs text-rose-600" role="alert">Couldn’t load more. {errorMessage(q.error)}</p>}
            <ol className="max-h-[28rem] space-y-2 overflow-y-auto" tabIndex={0} aria-label={`Messages on ${date(d.day)}`}>
              {messages.map((m) => <Bubble key={m.id} m={m} group={d.conversationKind === 'group'} conversationId={d.conversationId} clock />)}
              {!messages.length && <li className="py-2 text-center text-sm text-muted">These messages are no longer here.</li>}
            </ol>
          </>
        )}
      <div className="mt-2 text-right"><Link to={`/inbox/${d.conversationId}`} className="text-xs font-medium text-brand-600 hover:underline dark:text-brand-200">Open in the Inbox</Link></div>
    </div>
  );
}
