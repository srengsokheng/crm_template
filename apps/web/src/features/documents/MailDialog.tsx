import { useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { customerLetter, type CustomerLanguage } from '@crm/shared';
import { errorMessage } from '../../lib/api.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, Field, Input, Textarea } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';

/** The most addresses one email can go to (the server allows no more). */
const MAX_TO = 5;

/** Email a PDF to a customer: recipients with suggestions, subject and message, all filled in. `onSend` returns what was sent, for the message shown. */
export function MailDialog({ open, onOpenChange, title, description, to: firstTo, suggestions: offered, suggestedFrom, lang, subject: firstSubject, greeting, text, attachment, onSend }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description?: string; to: string[]; suggestions: string[]; suggestedFrom: string;
  /** The customer's: what the greeting and signature are in. */ lang: CustomerLanguage; subject: string; /** Who the message greets. */ greeting: string;
  /** The message between the greeting and the signature. */ text: string; attachment: string;
  onSend: (mail: { to: string[]; subject: string; message: string }) => Promise<string>;
}) {
  const { data: me } = useMe();
  const [to, setTo] = useState<string[]>(firstTo.slice(0, MAX_TO));
  const [draftAddr, setDraftAddr] = useState('');
  const [subject, setSubject] = useState(firstSubject);
  const [message, setMessage] = useState(customerLetter(lang, greeting, text, me?.user.name ?? ''));
  const [busy, setBusy] = useState(false);
  const add = (v: string) => {
    const e = v.trim().replace(/[,;]$/, '');
    if (e && !to.includes(e) && to.length < MAX_TO) setTo([...to, e]);
    setDraftAddr('');
  };
  const send = async () => {
    const all = draftAddr.trim() ? [...to, draftAddr.trim()] : to;
    setBusy(true);
    try {
      toast.success(`${await onSend({ to: all, subject, message })} emailed to ${all.join(', ')}`);
      onOpenChange(false);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const suggestions = offered.filter((s) => !to.includes(s));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg" title={title} description={description ?? `The PDF is attached. Replies go to ${me?.user.email ?? 'you'}.`}
      footer={<><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!to.length && !draftAddr.trim()} onClick={send}>Send email</Button></>}>
      <div className="space-y-3">
        <Field label="To" htmlFor="mail-to" hint="Up to 5 addresses. Press Enter after each.">
          <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-base px-2 py-1">
            {to.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] py-0.5 pl-2.5 pr-1 text-xs">
                {t}<button type="button" aria-label={`Remove ${t}`} className="rounded-full p-0.5 hover:bg-[var(--border)]" onClick={() => setTo(to.filter((x) => x !== t))}><X className="size-3" /></button>
              </span>
            ))}
            <input id="mail-to" type="email" className="min-w-[10rem] flex-1 bg-transparent py-1 text-sm outline-none" value={draftAddr} placeholder={to.length ? '' : 'name@company.com'}
              onChange={(e) => setDraftAddr(e.target.value)} onBlur={() => draftAddr && add(draftAddr)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',' || e.key === ';') { e.preventDefault(); add(draftAddr); } else if (e.key === 'Backspace' && !draftAddr) setTo(to.slice(0, -1)); }} />
          </div>
        </Field>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">{suggestedFrom}
            {suggestions.map((s) => <button key={s} type="button" className="rounded-full border border-base px-2 py-0.5 hover:bg-[var(--surface-2)]" onClick={() => add(s)}>+ {s}</button>)}
          </div>
        )}
        <Field label="Subject" htmlFor="mail-subject"><Input id="mail-subject" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label="Message" htmlFor="mail-message"><Textarea id="mail-message" rows={7} value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
        <p className="text-xs text-muted">Attachment: {attachment}</p>
      </div>
    </Dialog>
  );
}
