import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { documentUpdateSchema } from '@crm/shared';
import { Banknote, Download, ExternalLink, FileText, Mail, Trash2, MoreHorizontal, Repeat } from 'lucide-react';
import { api, errorMessage } from '../../lib/api.ts';
import { localDay, money } from '../../lib/format.ts';
import { Button, Card, Field, Input, Textarea, IconButton } from '../../components/ui/primitives.tsx';
import { ConfirmDialog, Menu } from '../../components/ui/overlays.tsx';
import { useMeta } from '../../lib/hooks.ts';
import { discardUnsaved, useUnsaved } from '../../lib/unsaved.ts';
import { useStageMove } from '../deals/useStageMove.tsx';
import { check, useForm } from '../records/form.tsx';
import { RecordError, RecordShell, RecordSkeleton } from '../records/record.tsx';
import { itemsPayload, LineItemsEditor } from '../products/LineItemsEditor.tsx';
import { dateOnly, DocStatus, docTitle, kindLabel, type DocFull, type Payment } from './common.tsx';
import { EmailDialog, PaymentDialog, PaymentsCard } from './DocumentExtras.tsx';
import { KhqrCard } from './Khqr.tsx';
import { CustomerLinkCard } from './CustomerPage.tsx';
import { RepeatDialog, RepeatsCard } from './Recurring.tsx';
import { RemindersCard } from './Reminders.tsx';

/** The next steps offered for each status (the server enforces the same rules). */
const ACTIONS: Record<string, Record<string, { status: string; label: string; primary?: boolean; danger?: boolean }[]>> = {
  quote: { draft: [{ status: 'sent', label: 'Mark as sent', primary: true }], sent: [{ status: 'accepted', label: 'Accepted', primary: true }, { status: 'declined', label: 'Declined' }], declined: [{ status: 'sent', label: 'Send again' }] },
  invoice: { draft: [{ status: 'sent', label: 'Mark as sent' }], sent: [{ status: 'void', label: 'Void', danger: true }] },
};

const textsOf = (d?: DocFull) => ({ billToName: d?.billToName ?? '', billToDetails: d?.billToDetails ?? '', notes: d?.notes ?? '', dueDate: d?.dueDate ?? '' });
/** Today for the person at the screen, as YYYY-MM-DD. */
const textsPayload = (t: ReturnType<typeof textsOf>) => ({ ...t, dueDate: t.dueDate || null });

export function DocumentPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const key = ['document', id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<DocFull>(`/documents/${id}`) });
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'delete' | 'void' | null>(null);
  const [repeat, setRepeat] = useState(false);
  const [dialog, setDialog] = useState<'email' | 'payment' | { receipt: Payment } | null>(null);
  const d = q.data;
  const rules = (x: ReturnType<typeof textsOf>) => ({ ...(d?.kind === 'quote' && x.dueDate && x.dueDate < localDay() ? { dueDate: 'Choose today or later' } : {}), ...check(documentUpdateSchema, textsPayload(x)) });
  const f = useForm(textsOf(d), rules);
  const { setValues, setErrors } = f, v = f.values;
  const dirty = !!d && d.status === 'draft' && Object.entries(textsOf(d)).some(([k, x]) => v[k as keyof typeof v] !== x);
  useUnsaved(dirty);
  const [itemsDirty, setItemsDirty] = useState(false);
  const { data: meta } = useMeta();
  const mover = useStageMove('deal', { onSettled: () => void qc.invalidateQueries({ queryKey: key }) });
  /** What the server had last. A field nobody typed in follows it; saving the items must not take away an address half typed. */
  const shown = useRef({ id, texts: textsOf(d) });
  useEffect(() => {
    if (!d) return;
    const old = shown.current.id === d.id ? shown.current.texts : null, next = textsOf(d);
    shown.current = { id: d.id, texts: next };
    if (!old) setErrors({});
    setValues((now) => (old ? { ...next, ...Object.fromEntries(Object.entries(now).filter(([k, x]) => x !== old[k as keyof typeof old])) } : next));
  }, [d, setValues, setErrors]);

  if (q.isLoading) return <RecordSkeleton />;
  if (q.error || !d) return <RecordError error={q.error} back="/deals" />;
  const draft = d.status === 'draft';
  const editable = draft && d.canEdit;
  const canRepeat = d.kind === 'invoice' && d.canEdit && d.status !== 'void' && d.items.length > 0;
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: key });
    await qc.invalidateQueries({ queryKey: ['documents', d.dealId] });
    await qc.invalidateQueries({ queryKey: ['timeline', 'deal', d.dealId] }); // the deal's history lists document events
    await qc.invalidateQueries({ queryKey: ['documents-list'] });
    await qc.invalidateQueries({ queryKey: ['balance'] }); // what the customer owes, on their page
  };
  const overdue = d.kind === 'invoice' && d.status === 'sent' && !!d.dueDate && d.dueDate < localDay();

  const saveTexts = async () => { setValues(textsOf(await api.patch<DocFull>(`/documents/${id}`, textsPayload(v)))); setErrors({}); };
  const save = async () => {
    setBusy('save');
    try { await saveTexts(); await refresh(); toast.success('Saved'); }
    catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  /** The rows have their own Save: sending must not leave out what is still being changed there. */
  const rowsOpen = () => { if (itemsDirty) toast.error('Save the items first, or cancel your changes to them.'); return itemsDirty; };
  /** For what works with the document as it is saved: what was typed goes in first. */
  const savedFirst = async (name: string, then: () => void) => {
    if (rowsOpen()) return;
    if (draft) { const wrong = rules(v); if (Object.keys(wrong).length) { f.refuse(wrong); return; } }
    if (!dirty) { then(); return; }
    setBusy(name);
    try { await saveTexts(); await refresh(); then(); }
    catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const setStatus = async (status: string) => {
    if (rowsOpen()) return;
    setBusy(status);
    try {
      if (dirty) await saveTexts();
      const r = await api.post<DocFull>(`/documents/${id}/status`, { status });
      await refresh();
      toast.success(status === 'sent' ? `${kindLabel(d.kind)} ${r.number} is ready to send` : `Marked as ${status}`);
    } catch (e) { if (!f.fromError(e)) toast.error(errorMessage(e)); } finally { setBusy(null); setConfirm(null); }
  };
  const remove = async () => {
    try { await api.del(`/documents/${id}`); await qc.invalidateQueries({ queryKey: ['documents', d.dealId] }); await qc.invalidateQueries({ queryKey: ['timeline', 'deal', d.dealId] }); toast.success('Draft deleted'); discardUnsaved(); navigate(`/deals/${d.dealId}`); }
    catch (e) { toast.error(errorMessage(e)); setConfirm(null); }
  };
  const toInvoice = async () => {
    setBusy('invoice');
    // The same page component shows the new invoice, so local state must be reset after navigating.
    try { const inv = await api.post<{ id: number }>(`/deals/${d.dealId}/documents`, { kind: 'invoice', fromQuoteId: d.id }); await refresh(); navigate(`/documents/${inv.id}`); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); setConfirm(null); }
  };
  const pdf = `/api/v1/documents/${id}/pdf`;
  const agreed = d.status === 'accepted' || d.status === 'paid';
  const stages = meta?.pipelines.find((p) => p.stages.some((s) => s.id === d.dealStageId))?.stages ?? [];
  const won = agreed && d.canEdit && d.dealStatus === 'open' ? stages.find((s) => s.kind === 'won') : undefined;

  return (
    <RecordShell oneColumn back={{ to: `/deals/${d.dealId}`, label: d.dealTitle }}
      tabTitle={docTitle(d)} title={<span className="flex flex-wrap items-center gap-2">{docTitle(d)} <DocStatus status={d.status} paidAmount={d.paidAmount} overdue={overdue} /></span>}
      subtitle={<span className="text-muted">{money(d.total, d.currency)}{d.kind === 'invoice' && Number(d.paidAmount) > 0 && d.status === 'sent' ? ` · ${money(d.balance, d.currency)} due` : ''} · {d.issueDate ? `issued ${dateOnly(d.issueDate)}` : 'not sent yet'}{d.lastEmailedAt ? ` · emailed ${dateOnly(d.lastEmailedAt)}` : ''}</span>}
      actions={<div className="flex flex-wrap gap-2">
        {d.canEdit && d.status !== 'void' && <Button variant="primary" icon={<Mail className="size-4" />} loading={busy === 'email'} onClick={() => void savedFirst('email', () => setDialog('email'))}>{draft ? 'Send by email' : 'Email'}</Button>}
        {d.canEdit && d.kind === 'invoice' && d.status === 'sent' && <Button variant="primary" icon={<Banknote className="size-4" />} onClick={() => setDialog('payment')}>Record payment</Button>}
        {d.canEdit && (ACTIONS[d.kind][d.status] ?? []).map((a) => (
          <Button key={a.status} variant={a.primary ? 'primary' : a.danger ? 'danger' : 'secondary'} loading={busy === a.status} disabled={!!busy}
            onClick={() => (a.status === 'void' ? setConfirm('void') : setStatus(a.status))}>{a.label}</Button>
        ))}
        {d.canEdit && d.kind === 'quote' && d.status === 'accepted' && <Button variant="primary" loading={busy === 'invoice'} onClick={toInvoice}>Create invoice</Button>}
        {/* PDF, Preview and Delete draft: buttons from tablet width, one "More actions" menu on phones. */}
        <a href={pdf} download className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-medium hover:bg-[var(--surface-2)] max-sm:hidden"><Download className="size-4" />PDF</a>
        <a href={`${pdf}?inline=1`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-medium hover:bg-[var(--surface-2)] max-sm:hidden"><ExternalLink className="size-4" />Preview</a>
        {canRepeat && <span className="max-sm:hidden"><Button icon={<Repeat className="size-4" />} loading={busy === 'repeat'} onClick={() => void savedFirst('repeat', () => setRepeat(true))}>Repeat…</Button></span>}
        {editable && <span className="max-sm:hidden"><Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm('delete')}>Delete draft</Button></span>}
        <span className="sm:hidden">
          <Menu trigger={<IconButton label="More actions"><MoreHorizontal className="size-4" /></IconButton>} items={[
            { label: 'Download PDF', icon: <Download className="size-4" />, onSelect: () => { const a = document.createElement('a'); a.href = pdf; a.download = ''; a.click(); } },
            { label: 'Preview', icon: <ExternalLink className="size-4" />, onSelect: () => { window.open(`${pdf}?inline=1`, '_blank', 'noopener'); } },
            { label: 'Repeat…', icon: <Repeat className="size-4" />, onSelect: () => void savedFirst('repeat', () => setRepeat(true)), hidden: !canRepeat },
            { label: 'Delete draft', icon: <Trash2 className="size-4" />, danger: true, onSelect: () => setConfirm('delete'), hidden: !editable },
          ]} />
        </span>
      </div>}
      left={<>
        {won && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
            <span>{d.status === 'paid' ? 'This invoice is paid' : 'The customer accepted'}, but the deal is still open.</span>
            <Button size="sm" onClick={() => mover.move(d.dealId, d.dealTitle, stages.find((s) => s.id === d.dealStageId), won)}>Mark deal as won</Button>
          </div>
        )}
        {!draft && <p className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-muted"><FileText className="mt-0.5 size-4 shrink-0" />
          {d.kind === 'invoice' ? 'Sent invoices can’t be changed. Void it and create a new one if something is wrong.' : 'Sent quotes can’t be changed. Create a new quote from the deal for a revised offer.'}</p>}
        <Card title={d.kind === 'quote' ? 'Prepared for' : 'Bill to'}>
          {editable ? (
            <form {...f.bind} className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (dirty) void save(); }}>
              <Field label="Name" htmlFor="doc-name" name="billToName" error={f.errors.billToName}><Input id="doc-name" value={v.billToName} onChange={(e) => f.set('billToName', e.target.value)} /></Field>
              <Field label="Address and details" htmlFor="doc-details" name="billToDetails" error={f.errors.billToDetails}><Textarea id="doc-details" rows={4} value={v.billToDetails} onChange={(e) => f.set('billToDetails', e.target.value)} /></Field>
              <Field label={d.kind === 'quote' ? 'Valid until' : 'Due date'} htmlFor="doc-due" name="dueDate" error={f.errors.dueDate} hint="Leave empty to use the default from settings when it’s sent">
                <Input id="doc-due" type="date" value={v.dueDate} onChange={(e) => f.set('dueDate', e.target.value)} /></Field>
              <Field label="Notes on the document" htmlFor="doc-notes" name="notes" error={f.errors.notes}><Textarea id="doc-notes" rows={3} value={v.notes} onChange={(e) => f.set('notes', e.target.value)} placeholder="Payment details, delivery terms…" /></Field>
              <div className="flex justify-end"><Button type="submit" variant="primary" size="sm" disabled={!dirty} loading={busy === 'save'}>Save</Button></div>
            </form>
          ) : (
            <div className="space-y-3 text-sm">
              <div><div className="font-medium">{d.billToName || '—'}</div>{d.billToDetails && <div className="whitespace-pre-line text-muted">{d.billToDetails}</div>}</div>
              <div className="text-muted">{d.kind === 'quote' ? 'Valid until' : 'Due'} {dateOnly(d.dueDate)}</div>
              {d.notes && <div><div className="text-xs font-medium text-muted">Notes</div><div className="whitespace-pre-line">{d.notes}</div></div>}
            </div>
          )}
        </Card>
      </>}
      right={<>
        {d.kind === 'invoice' && <RepeatsCard docId={d.id} canEdit={d.canEdit} />}
        {d.customerUrl && <CustomerLinkCard url={d.customerUrl} viewedAt={d.viewedAt} kind={d.kind} status={d.status} respondedByName={d.respondedByName} customerNote={d.customerNote} signature={d.signature} signedIp={d.signedIp} />}
        {d.kind === 'invoice' && d.status === 'sent' && <KhqrCard docId={d.id} balance={d.balance} />}
        {d.kind === 'invoice' && d.status !== 'draft' && <PaymentsCard doc={d} onChange={refresh} onRecord={() => setDialog('payment')} onEmailReceipt={(receipt) => setDialog({ receipt })} />}
        {d.kind === 'invoice' && d.status !== 'draft' && <RemindersCard docId={d.id} canEdit={d.canEdit} currency={d.currency} />}
        {mover.dialogs}
        <LineItemsEditor title="Items" onDirty={setItemsDirty} items={d.items} currency={d.currency} canEdit={editable}
          onSave={async (items) => { await api.patch(`/documents/${id}`, { items: itemsPayload(items) }); await refresh(); toast.success('Items saved'); }} />
        {d.sourceQuoteId && <p className="text-sm text-muted">Created from <Link className="text-brand-600 hover:underline dark:text-brand-200" to={`/documents/${d.sourceQuoteId}`}>the accepted quote</Link>.</p>}
        {repeat && <RepeatDialog docId={d.id} open onOpenChange={setRepeat} suggestedTo={d.suggestedRecipients} onSaved={() => qc.invalidateQueries({ queryKey: ['recurring'] })} />}
        <ConfirmDialog open={confirm === 'delete'} onOpenChange={(o) => !o && setConfirm(null)} danger title={`Delete this draft ${d.kind}?`}
          description="It hasn’t been sent and has no number yet. This can’t be undone." confirmLabel="Delete draft" onConfirm={remove} />
        <ConfirmDialog open={confirm === 'void'} onOpenChange={(o) => !o && setConfirm(null)} danger title={`Void invoice ${d.number}?`}
          description="The invoice stays on record with its number but no longer counts as owed. This can’t be undone." confirmLabel="Void invoice" onConfirm={() => setStatus('void')} />
        {dialog === 'email' && <EmailDialog doc={d} open onOpenChange={(o) => !o && setDialog(null)} onSent={refresh} />}
        {dialog === 'payment' && <PaymentDialog doc={d} open onOpenChange={(o) => !o && setDialog(null)} onSaved={refresh} onEmailReceipt={(receipt) => setDialog({ receipt })} />}
        {dialog !== null && typeof dialog === 'object' && <EmailDialog doc={d} receipt={dialog.receipt} open onOpenChange={(o) => !o && setDialog(null)} onSent={refresh} />}
      </>} />
  );
}

