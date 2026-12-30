import { Globe, Mail, MessageCircle, Phone } from 'lucide-react';
import { cn } from '../../lib/cn.ts';
import type { Method } from '../../lib/types.ts';
import { callHref } from './ReachButtons.tsx';

const ICON = { email: Mail, phone: Phone, website: Globe, messenger: MessageCircle };
export function MethodsView({ methods }: { methods: Method[] }) {
  if (!methods.length) return <span className="text-muted">—</span>;
  return (
    <ul className="space-y-1">
      {methods.map((m, i) => {
        const Icon = ICON[m.kind];
        const href = m.kind === 'email' ? `mailto:${m.value}` : m.kind === 'phone' ? callHref(m.value) : m.kind === 'website' ? (m.value.startsWith('http') ? m.value : `https://${m.value}`) : undefined;
        return (
          <li key={m.id ?? i} className="flex items-baseline gap-2">
            <Icon className="size-3.5 shrink-0 translate-y-0.5 text-muted" />
            {href ? <a href={href} target={m.kind === 'website' ? '_blank' : undefined} rel="noreferrer" className={cn('min-w-0 text-brand-600 hover:underline', m.kind === 'phone' ? 'whitespace-nowrap' : 'wrap-anywhere')}>{m.value}</a> : <span className="min-w-0 wrap-anywhere">{m.value}</span>}
            <span className="shrink-0 text-xs text-muted">{m.label}</span>
          </li>
        );
      })}
    </ul>
  );
}
