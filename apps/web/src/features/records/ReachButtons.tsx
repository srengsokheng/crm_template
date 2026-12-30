import { Link } from 'react-router';
import { Mail, MessageCircle, Phone } from 'lucide-react';
import type { Method } from '../../lib/types.ts';
import { cn } from '../../lib/cn.ts';
import { useCan } from '../../lib/hooks.ts';
import { useFeed } from '../../components/ui/FeedList.tsx';
import type { LinkedConversation } from '../inbox/LinkedConversations.tsx';

export const callHref = (number: string) => `tel:${number.replace(/[^\d+]/g, '')}`;

/**
 * Phones: call, chat and email with one tap, straight under the name. Chat opens the latest conversation in the Inbox;
 * it isn't there when nobody has written yet (channels only let us answer).
 */
export function ReachButtons({ methods, linked }: { methods: Method[]; linked?: { contactId: number } | { leadId: number } }) {
  const can = useCan();
  // The same request as the "Conversations" card on the page.
  const chats = useFeed<LinkedConversation>(['inbox', 'linked'], '/inbox/conversations', { status: 'all', ...linked }, { enabled: !!linked && can('conversation', 'view'), limit: 10 });
  const phone = methods.find((m) => m.kind === 'phone')?.value;
  const email = methods.find((m) => m.kind === 'email')?.value;
  const chat = chats.items[0];
  if (!phone && !email && !chat) return null;
  const look = 'surface flex h-11 flex-1 items-center justify-center gap-2 rounded-[var(--radius-control)] border border-base text-sm font-medium';
  return (
    <div className="flex gap-2 md:hidden">
      {phone && <a href={callHref(phone)} className={look}><Phone className="size-4 text-brand-600" />Call</a>}
      {chat && <Link to={`/inbox/${chat.id}`} className={cn(look, 'relative')}><MessageCircle className="size-4 text-brand-600" />Chat{chat.unread > 0 && <span className="rounded-full bg-rose-500 px-1.5 text-[11px] font-semibold text-white">{chat.unread}<span className="sr-only"> unread</span></span>}</Link>}
      {email && <a href={`mailto:${email}`} className={look}><Mail className="size-4 text-brand-600" />Email</a>}
    </div>
  );
}
