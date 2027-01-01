import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { Button, Card, Checkbox, ErrorState, Field, Input, Select, Skeleton, Textarea } from '../../components/ui/primitives.tsx';
import { check, useForm } from '../records/form.tsx';
import { LogoCard } from './LogoCard.tsx';
import { AdminOnly } from './SettingsLayout.tsx';
import { WhatsAppTemplateField } from './WhatsAppTemplateField.tsx';
import { documentSettingsSchema, WA_REMINDER_FIELDS, type WaTemplateSetting } from '@crm/shared';

interface K { enabled: boolean; accountId: string; merchantName: string; city: string; accountType: 'individual' | 'merchant'; merchantId: string; acquiringBank: string; validDays: number | string }
interface R { enabled: boolean; beforeDays: number | null; onDue: boolean; afterDays: number[]; telegram: boolean; whatsapp: WaTemplateSetting }
interface S { companyDetails: string; footer: string; quotePrefix: string; invoicePrefix: string; receiptPrefix: string; quoteValidDays: number | string; paymentTermsDays: number | string; khqr: K; customerLanguage: 'en' | 'km' | 'both'; reminders: R; requireSignature: boolean }

/** What appears on quote and invoice PDFs, and how they are numbered. */
export function DocumentSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['document-settings'], queryFn: () => api.get<S>('/settings/documents') });
  return (
    <AdminOnly>
      <LogoCard />
      <Card title="Quotes & invoices">
        {q.isLoading ? <div className="space-y-3"><Skeleton className="h-20" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div>
          : !q.data ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} />
          : <SettingsForm saved={q.data} onSaved={(s) => qc.setQueryData(['document-settings'], s)} />}
      </Card>
    </AdminOnly>
  );
}

/** The days after the due date are one text to type in: "7, 14, 30". */
const valuesOf = (s: S) => ({ ...s, reminders: { ...s.reminders, afterDays: s.reminders.afterDays.join(', ') } });
type Values = ReturnType<typeof valuesOf>;
const payload = (v: Values) => ({ ...v, reminders: { ...v.reminders, afterDays: v.reminders.afterDays.split(/[\s,;]+/).filter(Boolean) } });

function SettingsForm({ saved, onSaved }: { saved: S; onSaved: (s: S) => void }) {
  const form = useForm<Values>(valuesOf(saved), (v) => check(documentSettingsSchema, payload(v)));
  const { values: f, errors, errorOf } = form;
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Values>) => { for (const [k, x] of Object.entries(patch)) form.set(k as keyof Values, x as never); };
  const setK = (patch: Partial<K>) => form.set('khqr', { ...f.khqr, ...patch });
  const setR = (patch: Partial<Values['reminders']>) => form.set('reminders', { ...f.reminders, ...patch });
  const save = async () => {
    setSaving(true); form.setErrors({});
    try { const s = await api.put<S>('/settings/documents', payload(f)); form.setValues(valuesOf(s)); onSaved(s); toast.success('Settings saved'); }
    catch (e) { if (!form.fromError(e)) toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  return (
    <form {...form.bind} className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!saving) void save(); }}>
      <p className="text-sm text-muted">The workspace name is printed at the top of every quote and invoice. Numbers are given when a document is first marked as sent, so deleted drafts never leave gaps.</p>
      <Field label="Language for customers" htmlFor="ds-lang" hint="Quote, invoice and receipt PDFs, the customer’s page, the email button, the website chat and video calls. A contact or company can have its own, on its page. The team’s screens stay in English.">
        <Select id="ds-lang" value={f.customerLanguage} onChange={(e) => set({ customerLanguage: e.target.value as S['customerLanguage'] })}>
          <option value="en">English</option>
          <option value="km">ខ្មែរ (Khmer)</option>
          <option value="both">ខ្មែរ + English (bilingual PDFs)</option>
        </Select>
      </Field>
      <Checkbox checked={f.requireSignature} onChange={(v) => set({ requireSignature: v })} label="Customers must sign (draw their signature) to accept a quote online" />
      <p className="-mt-2 text-xs text-muted">Otherwise signing is optional. The signature is printed on the accepted quote’s PDF, with the name they typed and the date.</p>
      <Field label="Your company details" htmlFor="ds-details" hint="Address, tax ID, phone, email — printed under your name" name="companyDetails" error={errors.companyDetails}>
        <Textarea id="ds-details" rows={4} value={f.companyDetails} onChange={(e) => set({ companyDetails: e.target.value })} placeholder={'12 Main Street\nPhnom Penh, Cambodia\nVAT: K001-123456789'} />
      </Field>
      <Field label="Footer" htmlFor="ds-footer" hint="Printed at the bottom of every page, e.g. bank details or a thank-you line" name="footer" error={errors.footer}>
        <Textarea id="ds-footer" rows={2} value={f.footer} onChange={(e) => set({ footer: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Quote number prefix" htmlFor="ds-qp" hint={`Next looks like ${f.quotePrefix}0001`} name="quotePrefix" error={errors.quotePrefix}><Input id="ds-qp" value={f.quotePrefix} onChange={(e) => set({ quotePrefix: e.target.value })} /></Field>
        <Field label="Invoice number prefix" htmlFor="ds-ip" hint={`Next looks like ${f.invoicePrefix}0001`} name="invoicePrefix" error={errors.invoicePrefix}><Input id="ds-ip" value={f.invoicePrefix} onChange={(e) => set({ invoicePrefix: e.target.value })} /></Field>
        <Field label="Receipt number prefix" htmlFor="ds-rp" hint={`Every payment gets one, like ${f.receiptPrefix}0001`} name="receiptPrefix" error={errors.receiptPrefix}><Input id="ds-rp" value={f.receiptPrefix} onChange={(e) => set({ receiptPrefix: e.target.value })} /></Field>
        <Field label="Quotes are valid for (days)" htmlFor="ds-qv" name="quoteValidDays" error={errors.quoteValidDays}><Input id="ds-qv" type="number" min={1} max={365} value={f.quoteValidDays} onChange={(e) => set({ quoteValidDays: e.target.value })} /></Field>
        <Field label="Invoices are due after (days)" htmlFor="ds-pt" name="paymentTermsDays" error={errors.paymentTermsDays}><Input id="ds-pt" type="number" min={0} max={365} value={f.paymentTermsDays} onChange={(e) => set({ paymentTermsDays: e.target.value })} /></Field>
      </div>
      <fieldset className="space-y-3 rounded-md border border-base p-3">
        <legend className="px-1 text-sm font-medium">KHQR payments (Bakong)</legend>
        <Checkbox checked={f.khqr.enabled} onChange={(v) => setK({ enabled: v })} label="Show a KHQR on sent invoices in riel or dollars, for the balance due" />
        <p className="text-xs text-muted">Customers scan it with any Bakong member bank app (ABA, ACLEDA, Wing, …) and the money goes straight to your account. Record the payment here when it arrives.</p>
        {f.khqr.enabled && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bakong account ID" htmlFor="kq-id" required hint="In your bank app, e.g. name@aclb or name@abaa" name="khqr.accountId" error={errors['khqr.accountId']}><Input id="kq-id" autoComplete="off" spellCheck={false} value={f.khqr.accountId} onChange={(e) => setK({ accountId: e.target.value })} /></Field>
            <Field label="Name the payer sees" htmlFor="kq-name" required hint="Up to 25 English letters" name="khqr.merchantName" error={errors['khqr.merchantName']}><Input id="kq-name" maxLength={25} value={f.khqr.merchantName} onChange={(e) => setK({ merchantName: e.target.value })} /></Field>
            <Field label="City" htmlFor="kq-city" name="khqr.city" error={errors['khqr.city']}><Input id="kq-city" maxLength={15} value={f.khqr.city} onChange={(e) => setK({ city: e.target.value })} /></Field>
            <Field label="Account type" htmlFor="kq-type"><Select id="kq-type" value={f.khqr.accountType} onChange={(e) => setK({ accountType: e.target.value as K['accountType'] })}><option value="individual">Personal account</option><option value="merchant">Merchant account</option></Select></Field>
            {f.khqr.accountType === 'merchant' && <>
              <Field label="Merchant ID" htmlFor="kq-mid" hint="From your bank" name="khqr.merchantId" error={errors['khqr.merchantId']}><Input id="kq-mid" value={f.khqr.merchantId} onChange={(e) => setK({ merchantId: e.target.value })} /></Field>
              <Field label="Bank" htmlFor="kq-bank" hint="e.g. ABA Bank" name="khqr.acquiringBank" error={errors['khqr.acquiringBank']}><Input id="kq-bank" value={f.khqr.acquiringBank} onChange={(e) => setK({ acquiringBank: e.target.value })} /></Field>
            </>}
            <Field label="A QR stays valid for (days)" htmlFor="kq-days" hint="Banks refuse expired ones; each view or PDF makes a fresh one" name="khqr.validDays" error={errors['khqr.validDays']}><Input id="kq-days" type="number" min={1} max={90} value={f.khqr.validDays} onChange={(e) => setK({ validDays: e.target.value })} /></Field>
          </div>
        )}
      </fieldset>
      <fieldset className="space-y-3 rounded-md border border-base p-3">
        <legend className="px-1 text-sm font-medium">Payment reminders</legend>
        <Checkbox checked={f.reminders.enabled} onChange={(v) => setR({ enabled: v })} label="Remind customers automatically about sent invoices that aren’t paid yet" />
        <p className="text-xs text-muted">By email to whoever the invoice was emailed to (with the PDF and the pay link), in the language for customers, after 9:00 your time. Paid and void invoices get none; you can turn them off for one invoice.</p>
        {f.reminders.enabled && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Before the due date" htmlFor="rm-before" name="reminders.beforeDays" error={errors['reminders.beforeDays']}>
              <Select id="rm-before" value={f.reminders.beforeDays ?? ''} onChange={(e) => setR({ beforeDays: e.target.value ? Number(e.target.value) : null })}>
                <option value="">No reminder</option>
                {[1, 2, 3, 5, 7, 14].map((n) => <option key={n} value={n}>{n} day{n === 1 ? '' : 's'} before</option>)}
              </Select>
            </Field>
            <Field label="After the due date (days)" htmlFor="rm-after" hint="Up to three, e.g. 7, 14, 30 — empty for none" name="reminders.afterDays" error={errorOf('reminders.afterDays')}>
              <Input id="rm-after" inputMode="numeric" value={f.reminders.afterDays} onChange={(e) => setR({ afterDays: e.target.value })} />
            </Field>
            <Checkbox checked={f.reminders.onDue} onChange={(v) => setR({ onDue: v })} label="On the due date" />
            <Checkbox checked={f.reminders.telegram} onChange={(v) => setR({ telegram: v })} label="Also in the Telegram chats of the deal’s contacts" />
            <div className="sm:col-span-2">
              <WhatsAppTemplateField id="rm-wa" fields={WA_REMINDER_FIELDS} name="reminders.whatsapp" error={errorOf('reminders.whatsapp')}
                value={f.reminders.whatsapp.channelId ? f.reminders.whatsapp : null}
                onChange={(v) => setR({ whatsapp: v ?? { channelId: null, name: '', language: '', params: [] } })}
                samples={{ name: 'Umbrella Foods', number: 'INV-0042', amount: '$1,250.00', dueDate: 'Dec 15, 2026', link: 'https://…/d/…', company: 'Acme Robotics' }} />
            </div>
          </div>
        )}
      </fieldset>
      <div className="flex justify-end"><Button type="submit" variant="primary" loading={saving}>Save</Button></div>
    </form>
  );
}
