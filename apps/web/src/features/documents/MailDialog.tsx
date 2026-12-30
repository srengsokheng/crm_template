import { useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { customerLetter, documentEmailSchema, type CustomerLanguage } from '@crm/shared';
import { errorMessage } from '../../lib/api.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, Field, Input, Textarea, useNote } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { cn } from '../../lib/cn.ts';
import { check, useForm } from '../records/form.tsx';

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
  const f = useForm({ to: firstTo.slice(0, MAX_TO), typed: '', subject: firstSubject, message: customerLetter(lang, greeting, text, me?.user.name ?? '') }, (x) => {
    const { to: missing, ...wrong } = check(documentEmailSchema, x);
    return missing && !x.typed.trim() ? { to: missing, ...wrong } : wrong; // what is still in the box has its own message
  });
  const { to, typed, subject, message } = f.values;
  const [busy, setBusy] = useState(false);
  /** Takes over the addresses typed or pasted. One that is wrong stays in the box, with what is wrong. True when all are good. */
  const add = (text: string): string[] | null => {
    const all = [...new Set([...to, ...text.split(/[\s,;]+/).filter(Boolean)])];
    const wrong = check(documentEmailSchema, { to: all, subject: 'x' });
    const bad = all.filter((_, i) => wrong[`to.${i}`]), good = all.filter((x) => !bad.includes(x)).slice(0, MAX_TO), rest = [...bad, ...all.filter((x) => !bad.includes(x)).slice(MAX_TO)];
    f.set('to', good); f.set('typed', rest.join(', '));
    if (rest.length) f.setErrors((e) => ({ ...e, to: bad.length ? wrong[`to.${all.indexOf(bad[0])}`] : wrong.to }));
    return rest.length ? null : good;
  };
  const send = async () => {
    const all = add(typed);
    if (!all) { document.getElementById('mail-to')?.focus(); return; }
    setBusy(true); f.setErrors({});
    try {
      toast.success(`${await onSend({ to: all, subject, message })} emailed to ${all.join(', ')}`);
      onOpenChange(false);
    } catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const suggestions = offered.filter((s) => !to.includes(s));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg" title={title} description={description ?? `The PDF is attached. Replies go to ${me?.user.email ?? 'you'}.`}
      footer={<><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={send}>Send email</Button></>}>
      <div {...f.bind} className="space-y-3">
        <Field label="To" htmlFor="mail-to" required name="to" error={f.errorOf('to')} hint="Up to 5 addresses. Press Enter after each.">
          <div className={cn('flex min-h-9 flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-1 focus-within:ring-2 focus-within:ring-brand-500/20', f.errorOf('to') ? 'border-rose-500' : 'border-base focus-within:border-brand-500')}>
            {to.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] py-0.5 pl-2.5 pr-1 text-xs">
                {t}<button type="button" aria-label={`Remove ${t}`} className="rounded-full p-0.5 hover:bg-[var(--border)]" onClick={() => f.set('to', to.filter((x) => x !== t))}><X className="size-3" /></button>
              </span>
            ))}
            <MailInput value={typed} placeholder={to.length ? '' : 'name@company.com'} onChange={(x) => { f.set('typed', x); if (f.errorOf('to')) f.setErrors(({ to: _, ...rest }) => rest); }}
              onAdd={() => typed.trim() && add(typed)} onBack={() => f.set('to', to.slice(0, -1))} />
          </div>
        </Field>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">{suggestedFrom}
            {suggestions.map((s) => <button key={s} type="button" className="rounded-full border border-base px-2 py-0.5 hover:bg-[var(--surface-2)]" onClick={() => add(`${typed} ${s}`)}>+ {s}</button>)}
          </div>
        )}
        <Field label="Subject" htmlFor="mail-subject" required name="subject" error={f.errors.subject}><Input id="mail-subject" value={subject} onChange={(e) => f.set('subject', e.target.value)} /></Field>
        <Field label="Message" htmlFor="mail-message" name="message" error={f.errors.message}><Textarea id="mail-message" rows={7} value={message} onChange={(e) => f.set('message', e.target.value)} /></Field>
        <p className="text-xs text-muted">Attachment: {attachment}</p>
      </div>
    </Dialog>
  );
}

/** Where an address is typed, among the ones already added. */
function MailInput({ value, placeholder, onChange, onAdd, onBack }: { value: string; placeholder: string; onChange: (v: string) => void; onAdd: () => void; onBack: () => void }) {
  const { aria } = useNote();
  return (
    <input id="mail-to" type="text" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} {...aria} className="min-w-[10rem] flex-1 bg-transparent py-1 text-sm outline-none" value={value} placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)} onBlur={onAdd}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',' || e.key === ';') { e.preventDefault(); onAdd(); } else if (e.key === 'Backspace' && !value) onBack(); }} />
  );
}
