import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CalendarClock, ChevronRight, Circle, MessageCircle, Plus, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { cn } from '../../lib/cn.ts';
import { dueLabel, money, plural, relative } from '../../lib/format.ts';
import { useCan, useLocalStorage, useMe, useMediaQuery, usePipelines } from '../../lib/hooks.ts';
import { Button, Card, ErrorState, Input, Segmented, Select, Skeleton } from '../../components/ui/primitives.tsx';
import { PERIODS, PERIOD_LABEL, periodRange, type PeriodKind } from '@crm/shared';
import { useCreate } from '../../app/create.tsx';
import { MissingRates } from '../settings/MissingRates.tsx';
import { useIsDark } from '../../app/theme.ts';
import { ACTIVITY_ICON } from '../records/Timeline.tsx';
import { TargetsCard } from '../targets/Targets.tsx';
import { FeedbackCard } from '../feedback/Feedback.tsx';
import { GetStarted } from './GetStarted.tsx';
import { TimeZoneHint } from './TimeZoneHint.tsx';
import { PageTitle } from '../../components/ui/PageTitle.tsx';

interface Dashboard {
  period: { from: string; to: string };
  kpis: { openAmount: string; openCount: number; weightedAmount: string; wonAmount: string; wonCount: number; lostCount: number; winRate: number | null; overdueDeals: number; overdueActivities: number; openLeads: number | null; newLeads: number | null };
  byStage: { id: number; name: string; count: number; amount: string }[];
  trend: { month: string; won: string; lost: string }[];
  myDay: { id: number; kind: keyof typeof ACTIVITY_ICON; subject: string; dueAt: string | null; link: { entityType: string; entityId: number } | null }[];
  recent: { id: number; action: string; changes: Record<string, unknown>; createdAt: string; actorName: string | null; title: string; entityId: number }[];
  baseCurrency?: string; missingRates?: string[];
}

// Validated categorical slots 1–2 (see dataviz palette): light / dark variants.
const SERIES = { won: { light: '#2a78d6', dark: '#3987e5' }, lost: { light: '#eb6834', dark: '#d95926' } };

/** A number; `to` opens the list or report that makes it up (only where that one shows the same number). */
function Kpi({ label, value, sub, tone, to }: { label: string; value: string; sub?: string; tone?: 'warn'; to?: string | false | null }) {
  return (
    <div className={cn('surface relative rounded-[var(--radius-card)] border border-base p-4', to && 'hover:border-brand-500')}>
      <div className="text-[13px] text-muted">{to ? <Link to={to} className="after:absolute after:inset-0 after:rounded-[var(--radius-card)]">{label}</Link> : label}</div>
      <div className={cn('mt-1 text-2xl font-semibold tracking-tight tabular', tone === 'warn' && 'text-rose-600')}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** Today in the browser's time zone, as YYYY-MM-DD. */
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const rangeText = (from: string, to: string) => {
  const f = (x: string) => new Date(`${x}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return from && to ? `${f(from)} – ${f(to)}` : '';
};

export function HomePage() {
  const { data: me } = useMe();
  const can = useCan();
  const create = useCreate();
  const qc = useQueryClient();
  const pipelines = usePipelines('deal');
  const [scope, setScope] = useLocalStorage<'me' | 'team' | 'all'>('dash-scope', me?.role.isAdmin ? 'all' : 'me');
  const [pipelineId, setPipelineId] = useLocalStorage<number | null>('dash-pipeline', null);
  const pid = pipelines.some((p) => p.id === pipelineId) ? pipelineId : null;
  const [periodKind, setPeriodKind] = useLocalStorage<PeriodKind>('dash-period', 'month');
  const [custom, setCustom] = useLocalStorage<{ from: string; to: string }>('dash-period-custom', periodRange('month', localToday())!);
  const kind = PERIODS.includes(periodKind) ? periodKind : 'month';
  const range = kind === 'custom' ? custom : periodRange(kind, localToday())!;
  const badRange = !range.from || !range.to || range.from > range.to;
  const periodText = kind === 'custom' ? 'in this period' : PERIOD_LABEL[kind].toLowerCase();
  const q = useQuery({
    queryKey: ['dashboard', scope, pid, range.from, range.to], enabled: !badRange,
    queryFn: () => api.get<Dashboard>(`/dashboard${qsOf({ scope, pipelineId: pid, from: range.from, to: range.to })}`),
  });
  const cur = me?.workspace.baseCurrency ?? 'USD';
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const complete = async (id: number) => {
    try { await api.patch(`/activities/${id}`, { status: 'done' }); qc.invalidateQueries({ queryKey: ['dashboard'] }); qc.invalidateQueries({ queryKey: ['activity-counts'] }); toast.success('Marked as done'); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const k = q.data?.kpis;
  const dark = useIsDark();
  // The same numbers, one by one: the reports know "my team", the lists only me and everyone.
  const report = (key: string) => `/reports${qsOf({ report: key, period: 'custom', from: range.from, to: range.to, scope: scope === 'all' ? undefined : scope })}`;
  const list = scope === 'team' ? null : { ownerId: scope === 'me' ? 'me' : undefined, assigneeId: scope === 'all' ? 'all' : undefined };
  const maxStage = Math.max(1, ...(q.data?.byStage ?? []).map((s) => Number(s.amount)));
  const { data: chats } = useQuery<{ waiting: number }>({ queryKey: ['inbox-summary'], queryFn: () => api.get('/inbox/summary'), enabled: can('conversation', 'view') });
  // Phones and tablets: first what has to be done, then the numbers.
  const wide = useMediaQuery('(min-width: 1024px)');
  const myDay = (
    <Card title={<span className="flex items-center gap-1.5"><CalendarClock className="size-4 text-brand-600" />My day</span>} padded={false}
      actions={can('activity', 'create') && <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => create.open('activity')}>Add</Button>}>
      {!!chats?.waiting && (
        <Link to="/inbox?show=waiting" className="flex items-center gap-3 border-b border-base px-4 py-2.5 text-sm font-medium hover:bg-[var(--surface-2)]">
          <MessageCircle className="size-[18px] shrink-0 text-amber-800 dark:text-amber-300" />
          <span className="min-w-0 flex-1">{chats.waiting === 1 ? '1 customer waits' : `${chats.waiting} customers wait`} for an answer</span><ChevronRight className="size-4 shrink-0 text-muted" />
        </Link>
      )}
      {!q.data ? <div className="p-4"><Skeleton className="h-24" /></div> : q.data.myDay.length ? (
        <ul className="divide-y divide-[var(--border)]">
          {q.data.myDay.slice(0, wide ? undefined : 5).map((a) => {
            const due = dueLabel(a.dueAt);
            const Icon = ACTIVITY_ICON[a.kind];
            const href = a.link ? `/${a.link.entityType === 'company' ? 'companies' : a.link.entityType + 's'}/${a.link.entityId}` : '/activities';
            return (
              <li key={a.id} className="flex items-start gap-3 px-4 py-2.5">
                <button type="button" aria-label={`Complete ${a.subject}`} onClick={() => complete(a.id)} className="mt-0.5 text-muted hover:text-emerald-600"><Circle className="size-[18px]" /></button>
                <Link to={href} className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-sm font-medium"><Icon className="size-3.5 shrink-0 text-muted" /><span className="truncate">{a.subject}</span></div>
                  <div className={cn('text-xs', due.tone === 'overdue' ? 'text-rose-600' : 'text-muted')}>{due.tone === 'overdue' ? `Overdue · ${due.text}` : due.text}</div>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : <p className="px-4 py-6 text-center text-sm text-muted">Nothing due today. 🎉</p>}
      {(q.data?.myDay.length ?? 0) > (wide ? 9 : 5) && <Link to="/activities" className="block border-t border-base px-4 py-2.5 text-center text-[13px] font-medium text-brand-600 hover:underline">All activities</Link>}
    </Card>
  );
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <PageTitle text="Home" />
          <h1 className="text-xl font-semibold tracking-tight">{greet}, {me?.user.name.split(' ')[0]}</h1>
          <p className="text-sm text-muted">Here’s where things stand · {rangeText(range.from, range.to)}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Period" className="w-auto" value={kind} onChange={(e) => setPeriodKind(e.target.value as PeriodKind)}>
            {PERIODS.map((p) => <option key={p} value={p}>{PERIOD_LABEL[p]}</option>)}
          </Select>
          {kind === 'custom' && <>
            <Input type="date" aria-label="From" className="w-auto" value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <Input type="date" aria-label="To" className="w-auto" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>}
          <Segmented value={scope} onChange={setScope} options={[{ value: 'me', label: 'Me' }, { value: 'team', label: 'My team' }, { value: 'all', label: 'Everyone' }]} />
        </div>
      </div>
      {badRange && <p role="alert" className="text-sm text-rose-600">Pick a start date on or before the end date.</p>}

      <TimeZoneHint />
      {me?.role.isAdmin && <GetStarted />}
      {!wide && myDay}
      <MissingRates currencies={q.data?.missingRates} base={q.data?.baseCurrency} />
      {q.error ? <Card><ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /></Card> : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {!k ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />) : <>
            <Kpi label="Open pipeline" value={money(k.openAmount, cur, { compact: true })} sub={`${plural(k.openCount, 'deal')} · ${money(k.weightedAmount, cur, { compact: true })} weighted`} to={list && pipelines.length === 1 && `/deals${qsOf({ ownerId: list.ownerId })}`} />
            <Kpi label={`Won ${periodText}`} value={money(k.wonAmount, cur, { compact: true })} sub={plural(k.wonCount, 'deal')} to={report('won-deals')} />
            <Kpi label="Win rate" value={k.winRate === null ? '—' : `${k.winRate}%`} sub={`${k.wonCount} won · ${k.lostCount} lost ${periodText}`} to={report('deals-by-owner')} />
            <Kpi label="Overdue" value={String(k.overdueActivities)} sub={`${k.overdueActivities === 1 ? 'activity' : 'activities'} · ${plural(k.overdueDeals, 'deal')} past close date`} tone={k.overdueActivities ? 'warn' : undefined}
              to={list && `/activities${qsOf({ bucket: 'overdue', assigneeId: list.assigneeId })}`} />
          </>}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="min-w-0 space-y-4">
          <Card title="Pipeline by stage" actions={pipelines.length > 1 && (
            <Select aria-label="Pipeline" className="h-8 w-auto text-xs" value={pid ?? ''} onChange={(e) => setPipelineId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Default pipeline</option>{pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}>
            {!q.data ? <Skeleton className="h-40" /> : q.data.byStage.every((s) => s.count === 0) ? (
              <div className="py-8 text-center text-sm text-muted">No open deals yet. {can('deal', 'create') && <button type="button" className="font-medium text-brand-600" onClick={() => create.open('deal')}>Create one</button>}</div>
            ) : (
              <ul className="space-y-2.5" aria-label="Open deal value by stage">
                {q.data.byStage.map((s) => (
                  <li key={s.id} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3 text-sm sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
                    <span className="truncate text-muted">{s.name}</span>
                    <div className="h-5 rounded-r-[4px] bg-[var(--surface-2)]" title={`${s.name}: ${money(s.amount, cur)} across ${plural(s.count, 'deal')}`}>
                      <div className="h-full rounded-r-[4px]" style={{ width: `${(Number(s.amount) / maxStage) * 100}%`, minWidth: Number(s.amount) > 0 ? 4 : 0, background: dark ? SERIES.won.dark : SERIES.won.light }} />
                    </div>
                    <span className="w-24 whitespace-nowrap text-right tabular sm:w-28"><span className="font-medium">{money(s.amount, cur, { compact: true })}</span> <span className="text-xs text-muted">· {s.count}</span></span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={<span className="flex items-center gap-1.5"><TrendingUp className="size-4 text-muted" />Won vs lost — last 6 months</span>}>
            {!q.data ? <Skeleton className="h-56" /> : (
              <>
                <div className="h-56" role="img" aria-label="Bar chart of won and lost deal value per month">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart accessibilityLayer={false} data={q.data.trend.map((t) => ({ month: new Date(`${t.month}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short' }), Won: Number(t.won), Lost: Number(t.lost) }))} barGap={2} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
                      <YAxis tickLine={false} axisLine={false} width={56} tick={{ fill: 'var(--muted)', fontSize: 12 }} tickFormatter={(v: number) => money(v, cur, { compact: true })} />
                      <Tooltip cursor={{ fill: 'var(--surface-2)' }} formatter={(v) => money(Number(v), cur)} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }} />
                      <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} formatter={(v) => <span style={{ color: 'var(--muted)' }}>{v}</span>} />
                      <Bar dataKey="Won" fill={dark ? SERIES.won.dark : SERIES.won.light} radius={[4, 4, 0, 0]} maxBarSize={28} />
                      <Bar dataKey="Lost" fill={dark ? SERIES.lost.dark : SERIES.lost.light} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <table className="sr-only"><caption>Won and lost value per month</caption><thead><tr><th>Month</th><th>Won</th><th>Lost</th></tr></thead>
                  <tbody>{q.data.trend.map((t) => <tr key={t.month}><td>{t.month}</td><td>{money(t.won, cur)}</td><td>{money(t.lost, cur)}</td></tr>)}</tbody></table>
              </>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          {wide && myDay}
          <TargetsCard scope={scope} />
          <FeedbackCard />
          <Card title="Recent deal activity" padded={false}>
            {!q.data ? <div className="p-4"><Skeleton className="h-24" /></div> : q.data.recent.length ? (
              <ul className="divide-y divide-[var(--border)]">
                {q.data.recent.map((r) => {
                  const stage = r.changes?.stage as [string | null, string] | undefined;
                  const text = r.action === 'created' ? 'created' : r.action === 'won' ? 'won 🎉' : r.action === 'lost' ? 'lost' : r.action === 'reopened' ? 'reopened' : `moved to ${stage?.[1] ?? 'a new stage'}`;
                  return (
                    <li key={r.id} className="px-4 py-2.5 text-sm">
                      <Link to={`/deals/${r.entityId}`} className="font-medium hover:underline">{r.title}</Link> <span className="text-muted">{text}</span>
                      <div className="text-xs text-muted">{r.actorName ?? 'Automation'} · {relative(r.createdAt)}</div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="px-4 py-6 text-center text-sm text-muted">No deal activity yet.</p>}
          </Card>
          {k && k.openLeads !== null && me?.workspace.useLeads && (
            <Card>
              <div className="flex items-center justify-between text-sm">
                <div><div className="text-muted">Open leads</div><div className="text-xl font-semibold tabular">{k.openLeads}</div></div>
                <div className="text-right"><div className="text-muted">New {periodText}</div><div className="text-xl font-semibold tabular">{k.newLeads}</div></div>
              </div>
              {k.openLeads > 0 && <Link to="/leads" className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-brand-600 hover:underline"><AlertTriangle className="size-3.5" />Review leads</Link>}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
