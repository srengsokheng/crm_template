import { useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, Download, ExternalLink, Mail, Plus, Trash2 } from 'lucide-react';
import { ct, customerDate, paymentSchema } from '@crm/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, Card, Checkbox, Field, IconButton, Input } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, Dialog, Menu } from '../../components/ui/overlays.tsx';
import { check, useForm } from '../records/form.tsx';
import { dateOnly, docTitle, kindLabel, type DocFull, type Payment } from './common.tsx';
import { MailDialog } from './MailDialog.tsx';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Payments received on an invoice: list, add, remove, and the receipt of each. */
export function PaymentsCard({ doc, onChange, onRecord, onEmailReceipt }: { doc: DocFull; onChange: () => Promise<void>; onRecord: () => void; onEmailReceipt: (p: Payment) => void }) {
  const [removing, setRemoving] = useState<Payment | null>(null);
  const canAdd = doc.canEdit && doc.status === 'sent';
  const remove = async (pid: number) => {
    try { await api.del(`/documents/${doc.id}/payments/${pid}`); await onChange(); toast.success('Payment removed'); }
    catch (e) { toast.error(errorMessage(e)); } finally { setRemoving(null); }
  };
  return (
    <Card padded={false} title={`Payments (${doc.payments.length})`}
      actions={canAdd && <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={onRecord}>Record payment</Button>}>
      {doc.payments.length ? (
        <ul className="divide-y divide-[var(--border)]">
          {doc.payments.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-medium tabular">{money(p.amount, doc.currency)}</div>
                <div className="truncate text-xs text-muted">{dateOnly(p.paidOn)}{p.method ? ` · ${p.method}` : ''}{p.note ? ` · ${p.note}` : ''}{p.createdByName ? ` · ${p.createdByName}` : ''}</div>
              </div>
              <ReceiptMenu doc={doc} payment={p} onEmail={() => onEmailReceipt(p)} />
              {doc.canEdit && doc.status !== 'void' && <IconButton size="sm" label={`Remove payment of ${money(p.amount, doc.currency)}`} onClick={() => setRemoving(p)}><Trash2 className="size-3.5" /></IconButton>}
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-3 text-sm text-muted">No payments yet.</p>}
      <div className="flex justify-between border-t border-[var(--border)] px-4 py-2.5 text-sm">
        <span className="text-muted">Balance due</span>
        <span className="font-semibold tabular">{money(doc.balance, doc.currency)}</span>
      </div>
      <ConfirmDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)} danger title="Remove this payment?"
        description={`Use this when a payment was recorded by mistake. The balance goes back up and receipt ${removing?.receiptNo ?? ''} stops existing; its number isn’t used again.`}
        confirmLabel="Remove payment" onConfirm={() => removing !== null && remove(removing.id)} />
    </Card>
  );
}

/** "R-0001 ▾": open, download or email the receipt of a payment. */
function ReceiptMenu({ doc, payment, onEmail }: { doc: DocFull; payment: Payment; onEmail: () => void }) {
  const url = `/api/v1/documents/${doc.id}/payments/${payment.id}/receipt`;
  return (
    <Menu trigger={<Button size="sm" variant="ghost" aria-label={`Receipt ${payment.receiptNo}`}>{payment.receiptNo}<ChevronDown className="size-3.5" /></Button>} items={[
      { label: 'Email receipt…', icon: <Mail className="size-4" />, onSelect: onEmail, hidden: !doc.canEdit },
      { label: 'Download receipt', icon: <Download className="size-4" />, onSelect: () => { const a = document.createElement('a'); a.href = url; a.download = ''; a.click(); } },
      { label: 'Preview receipt', icon: <ExternalLink className="size-4" />, onSelect: () => { window.open(`${url}?inline=1`, '_blank', 'noopener'); } },
    ]} />
  );
}

export function PaymentDialog({ doc, open, onOpenChange, onSaved, onEmailReceipt }: { doc: DocFull; open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => Promise<void>; onEmailReceipt: (p: Payment) => void }) {
  const f = useForm({ amount: doc.balance, paidOn: today(), method: '', note: '' }, (x) => {
    const wrong = check(paymentSchema, x);
    return wrong.amount || Number(x.amount) <= Number(doc.balance) ? wrong : { ...wrong, amount: `More than the balance due (${money(doc.balance, doc.currency)})` };
  });
  const v = f.values;
  const [thenEmail, setThenEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); f.setErrors({});
    try {
      const r = await api.post<DocFull>(`/documents/${doc.id}/payments`, v);
      await onSaved();
      toast.success(r.status === 'paid' ? `Invoice ${doc.number} is paid in full` : `Payment recorded — ${money(r.balance, doc.currency)} still due`);
      // The new payment is the one recorded last, whatever day it was paid on.
      if (thenEmail) onEmailReceipt(r.payments.reduce((a, b) => (b.id > a.id ? b : a)));
      else onOpenChange(false);
    } catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Record a payment on ${docTitle(doc)}`} description={`Balance due: ${money(doc.balance, doc.currency)}`}
      footer={<><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Record payment</Button></>}>
      <form {...f.bind} className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
        <Field label={`Amount (${doc.currency})`} htmlFor="pay-amount" required name="amount" error={f.errors.amount}>
          <Input id="pay-amount" inputMode="decimal" autoFocus onFocus={(e) => e.target.select()} value={v.amount} onChange={(e) => f.set('amount', e.target.value)} />
        </Field>
        <Field label="Paid on" htmlFor="pay-date" required name="paidOn" error={f.errors.paidOn}><Input id="pay-date" type="date" value={v.paidOn} onChange={(e) => f.set('paidOn', e.target.value)} /></Field>
        <Field label="Method" htmlFor="pay-method" name="method" error={f.errors.method} hint="Pick one or type your own"><Input id="pay-method" list="pay-methods" value={v.method} onChange={(e) => f.set('method', e.target.value)} />
          <datalist id="pay-methods">{['KHQR', 'ABA', 'ACLEDA', 'Wing', 'Bank transfer', 'Cash', 'Card', 'Cheque'].map((m) => <option key={m} value={m} />)}</datalist></Field>
        <Field label="Note" htmlFor="pay-note" name="note" error={f.errors.note}><Input id="pay-note" value={v.note} onChange={(e) => f.set('note', e.target.value)} placeholder="Reference number…" /></Field>
        <div className="sm:col-span-2"><Checkbox checked={thenEmail} onChange={setThenEmail} label="Then email the receipt to the customer" /></div>
        <button type="submit" className="hidden" />
      </form>
    </Dialog>
  );
}

/** Send the quote/invoice (or the receipt of a payment) as a PDF attachment. A draft is issued (numbered) when it is sent. */
export function EmailDialog({ doc, receipt, open, onOpenChange, onSent }: { doc: DocFull; receipt?: Payment; open: boolean; onOpenChange: (v: boolean) => void; onSent: () => Promise<void> }) {
  const { data: me } = useMe();
  const label = kindLabel(doc.kind).toLowerCase();
  const what = receipt ? `Receipt ${receipt.receiptNo}` : `${kindLabel(doc.kind)}${doc.number ? ` ${doc.number}` : ''}`;
  const { lang } = doc;
  const text = receipt ? ct(lang, 'mailReceipt', { amount: money(receipt.amount, doc.currency), number: doc.number ?? '' })
    : [ct(lang, doc.kind === 'quote' ? 'mailQuote' : 'mailInvoice'), doc.kind === 'invoice' && doc.dueDate && ct(lang, 'mailDue', { date: customerDate(lang, doc.dueDate) })].filter(Boolean).join(' ');
  const subject = ct(lang, 'mailSubject', { what: [ct(lang, receipt ? 'receipt' : doc.kind), receipt?.receiptNo ?? doc.number].filter(Boolean).join(' '), company: me?.workspace.name ?? '' });
  return (
    <MailDialog open={open} onOpenChange={onOpenChange} title={`Email ${receipt ? `receipt ${receipt.receiptNo}` : docTitle(doc)}`}
      description={doc.status === 'draft' ? `Sending gives the ${label} its number and marks it as sent.` : undefined}
      // A receipt goes to whoever got the invoice.
      to={receipt && doc.emailTo?.length ? doc.emailTo : doc.suggestedRecipients.slice(0, 1)} suggestions={doc.suggestedRecipients} suggestedFrom="From this deal:"
      lang={lang} subject={subject} greeting={doc.billToName} text={text} attachment={`${receipt ? what : doc.number ?? kindLabel(doc.kind)}.pdf`}
      onSend={async (mail) => {
        const r = await api.post<{ number?: string }>(receipt ? `/documents/${doc.id}/payments/${receipt.id}/email` : `/documents/${doc.id}/email`, mail);
        await onSent();
        return receipt ? what : `${kindLabel(doc.kind)} ${r.number}`;
      }} />
  );
}
