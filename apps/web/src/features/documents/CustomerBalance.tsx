import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, FileText, Mail } from 'lucide-react';
import { ct, type CustomerLanguage } from '@crm/shared';
import { api, qsOf } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, Card, Field, Input, Select } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { dateOnly } from './common.tsx';
import { MailDialog } from './MailDialog.tsx';

type Party = 'company' | 'contact';
interface Balance {
  currencies: { currency: string; invoiced: string; paid: string; balance: string; overdue: string; unpaidCount: number; invoiceCount: number }[];
  unpaid: { id: number; number: string; currency: string; balance: string; dueDate: string | null; overdue: boolean }[];
  hidden: boolean; canEmail: boolean; lang: CustomerLanguage; suggestedRecipients: string[];
}
const path = (party: Party, id: number) => `/${party === 'company' ? 'companies' : 'contacts'}/${id}`;

/** What this customer owes: totals per currency, the invoices to chase first, and a statement to send. Not shown until something was billed. */
export function CustomerBalance({ party, id, name }: { party: Party; id: number; name: string }) {
  const [statement, setStatement] = useState(false);
  const q = useQuery({ queryKey: ['balance', party, id], queryFn: () => api.get<Balance>(`${path(party, id)}/balance`) });
  const b = q.data;
  if (!b || (!b.currencies.length && !b.hidden)) return null;
  const count = b.currencies.reduce((n, c) => n + c.invoiceCount, 0);
  const unpaid = b.currencies.reduce((n, c) => n + c.unpaidCount, 0);
  return (
    <Card title={`Invoices (${count})`} padded={false}
      actions={!b.hidden && <Button size="sm" variant="ghost" icon={<FileText className="size-3.5" />} onClick={() => setStatement(true)}>Statement</Button>}>
      <ul className="divide-y divide-[var(--border)]">
        {b.currencies.map((c) => (
          <li key={c.currency} className="px-4 py-2.5 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-muted">{Number(c.balance) > 0 ? 'Owes' : 'Nothing owed'}{b.currencies.length > 1 ? ` in ${c.currency}` : ''}</span>
              {Number(c.balance) > 0 && <span className="text-base font-semibold tabular">{money(c.balance, c.currency)}</span>}
            </div>
            <div className="flex flex-wrap justify-between gap-x-2 text-xs text-muted">
              <span>{money(c.invoiced, c.currency)} billed · {money(c.paid, c.currency)} paid</span>
              {Number(c.overdue) > 0 && <span className="font-medium text-rose-600 dark:text-rose-300">{money(c.overdue, c.currency)} overdue</span>}
            </div>
          </li>
        ))}
        {b.unpaid.map((i) => (
          <li key={i.id}>
            <Link to={`/documents/${i.id}`} className="flex items-center justify-between gap-2 px-4 py-2 text-sm hover:bg-[var(--surface-2)]/60">
              <span className="min-w-0"><span className="block truncate font-medium">Invoice {i.number}</span>
                <span className={i.overdue ? 'text-xs text-rose-600 dark:text-rose-300' : 'text-xs text-muted'}>{i.overdue ? 'was due' : 'due'} {dateOnly(i.dueDate)}</span></span>
              <span className="tabular">{money(i.balance, i.currency)}</span>
            </Link>
          </li>
        ))}
        {count > 0 && (
          <li className="px-4 py-2 text-xs"><Link className="text-brand-600 hover:underline dark:text-brand-200" to={`/documents${qsOf({ [`${party}Id`]: id, view: unpaid > b.unpaid.length ? 'unpaid' : undefined })}`}>
            {unpaid > b.unpaid.length ? `All ${unpaid} unpaid invoices` : 'All quotes and invoices'}</Link></li>
        )}
        {b.hidden && <li className="px-4 py-2.5 text-xs text-muted">{count ? 'More' : 'This customer has'} invoices are on deals you can’t open, so {count ? 'these amounts aren’t complete' : 'they aren’t shown'}. Someone who can see all of them can send a statement.</li>}
      </ul>
      {statement && <StatementDialog party={party} id={id} name={name} balance={b} onClose={() => setStatement(false)} />}
    </Card>
  );
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Periods offered for a statement: the first day (none: from the beginning), until today. */
const PERIODS: Record<string, { label: string; from: () => string }> = {
  all: { label: 'Everything so far', from: () => '' },
  month: { label: 'This month', from: () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 1)); } },
  'this-quarter': { label: 'This quarter', from: () => { const d = new Date(); return iso(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1)); } },
  quarter: { label: 'Last 3 months', from: () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() - 2, 1)); } },
  year: { label: 'This year', from: () => `${new Date().getFullYear()}-01-01` },
  custom: { label: 'Other dates…', from: () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)); } },
};

/** Pick a period, then look at the statement, download it, or email it. */
function StatementDialog({ party, id, name, balance, onClose }: { party: Party; id: number; name: string; balance: Balance; onClose: () => void }) {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [period, setPeriod] = useState('all');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState(() => iso(new Date()));
  const [mailing, setMailing] = useState(false);
  const choose = (p: string) => { setPeriod(p); setFrom(PERIODS[p].from()); setUntil(iso(new Date())); };
  const wrong = { until: until ? undefined : 'Choose the last day', from: until && from > until ? 'Must be on or before the last day' : undefined }, problem = wrong.until ?? wrong.from;
  const url = `/api/v1${path(party, id)}/statement${qsOf({ from, until })}`;
  const link = 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-medium hover:bg-[var(--surface-2)] aria-disabled:pointer-events-none aria-disabled:opacity-50';
  if (mailing) {
    const { lang } = balance;
    const owed = balance.currencies.filter((c) => Number(c.balance) > 0).map((c) => money(c.balance, c.currency));
    return <MailDialog open onOpenChange={(o) => !o && onClose()} title={`Email a statement to ${name}`} to={balance.suggestedRecipients.slice(0, 1)} suggestions={balance.suggestedRecipients}
      suggestedFrom="From this customer:" lang={lang} subject={ct(lang, 'mailSubject', { what: ct(lang, 'statement'), company: me?.workspace.name ?? '' })} greeting={name}
      text={[ct(lang, 'mailStatement'), until >= iso(new Date()) && (owed.length ? ct(lang, 'mailBalance', { amount: owed.join(ct(lang, 'mailAnd')) }) : ct(lang, 'mailNothingDue'))].filter(Boolean).join(' ')} attachment={`Statement ${until}.pdf`}
      onSend={async (mail) => {
        await api.post(`${path(party, id)}/statement/email`, { ...mail, from: from || undefined, until });
        await qc.invalidateQueries({ queryKey: ['timeline', party, id] });
        return 'Statement';
      }} />;
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Statement of account" description={`Everything billed to ${name} and paid, with the balance after each.`}
      footer={<>
        <a className={link} aria-disabled={!!problem} href={problem ? undefined : `${url}&inline=1`} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" />Preview</a>
        <a className={link} aria-disabled={!!problem} href={problem ? undefined : url} download><Download className="size-4" />Download</a>
        {balance.canEmail && <Button variant="primary" icon={<Mail className="size-4" />} disabled={!!problem} onClick={() => setMailing(true)}>Email…</Button>}
      </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Period" htmlFor="st-period"><Select id="st-period" value={period} onChange={(e) => choose(e.target.value)}>
          {Object.entries(PERIODS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}</Select></Field></div>
        {period === 'custom' && <>
          <Field label="From" htmlFor="st-from" error={wrong.from}><Input id="st-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Until" htmlFor="st-until" error={wrong.until}><Input id="st-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        </>}
      </div>
    </Dialog>
  );
}
