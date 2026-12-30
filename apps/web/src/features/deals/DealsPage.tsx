import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Menu } from '../../components/ui/overlays.tsx';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Handshake, KanbanSquare, List, MoreHorizontal, Plus, Upload } from 'lucide-react';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { date, localDay, money, relative } from '../../lib/format.ts';
import { useCan, useMe, usePipelines } from '../../lib/hooks.ts';
import { useShortcut } from '../../lib/shortcuts.ts';
import type { ListResponse, NextActivity } from '../../lib/types.ts';
import { Avatar, Badge, Button, EmptyState, ErrorState, IconButton, PageHeader, Segmented, Select } from '../../components/ui/primitives.tsx';
import { DataTable, Pagination, type Column } from '../../components/ui/DataTable.tsx';
import { StageBadge } from '../../components/ui/StageBadge.tsx';
import { useCreate } from '../../app/create.tsx';
import { RecordFilters } from '../records/RecordFilters.tsx';
import { SavedViews } from '../records/SavedViews.tsx';
import { ExportLink, BulkBar, FilterSelect, Labelled, SearchBox, Toolbar, useColumnChoice, useLayoutChoice, useListParams } from '../records/list.tsx';
import { Board, BoardSkeleton, InStage, NextStep, useBoardMore, WEIGHTED_HINT, type BoardCard, type BoardStat } from './Board.tsx';
import { useStageMove } from './useStageMove.tsx';

interface DealRow {
  id: number; title: string; amount: string; currency: string; status: string; stageId: number; stageName: string; stageColor: string; rotDays: number | null; lostReason: string | null; lostNote: string | null; custom?: Record<string, unknown> | null;
  ownerName: string | null; ownerId: number; companyName: string | null; contactName: string | null; expectedCloseDate: string | null;
  nextActivity: NextActivity | null; stageChangedAt: string; createdAt: string;
}

export function DealsPage() {
  const nav = useNavigate();
  const can = useCan();
  const create = useCreate();
  const { data: me } = useMe();
  const pipelines = usePipelines('deal');
  const lp = useListParams({ sort: '-createdAt' });
  const [view, setView] = useLayoutChoice('deal', lp);
  const pipelineId = Number(lp.get('pipelineId')) || pipelines.find((p) => p.isDefault)?.id || pipelines[0]?.id;
  const pipeline = pipelines.find((p) => p.id === pipelineId);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useShortcut('n', can('deal', 'create') && (() => create.open('deal', { pipelineId })));
  const qc = useQueryClient();
  const baseFilters = { q: lp.get('q'), ownerId: lp.get('ownerId'), filter: lp.get('filter'), pipelineId };
  const boardMore = useBoardMore(baseFilters);
  const filters = { ...baseFilters, more: boardMore.more };
  const boardKey = ['deals-board', filters];
  const board = useQuery({
    queryKey: boardKey, enabled: view === 'board' && !!pipelineId, placeholderData: keepPreviousData,
    queryFn: () => api.get<{ stats: BoardStat[]; total: { sum: string; weighted: string }; deals: DealRow[] }>(`/deals/board${qsOf(filters)}`),
  });
  const cols: Column<DealRow>[] = [
    { key: 'title', header: 'Deal', sortKey: 'title', cell: (r) => <div className="min-w-0 md:max-lg:max-w-[11rem]"><div className="truncate font-medium" title={r.title}>{r.title}</div><div className="truncate text-xs text-muted">{[r.companyName, r.contactName].filter(Boolean).join(' · ')}</div></div> },
    { key: 'stage', header: 'Stage', sortKey: 'stage', cell: (r) => <StageBadge name={r.stageName} color={r.stageColor} /> },
    { key: 'amount', header: 'Amount', sortKey: 'amount', align: 'right', cell: (r) => money(r.amount, r.currency) },
    { key: 'next', header: 'Next step', hideOnMobile: true, className: 'max-w-[16rem] md:max-lg:max-w-[8.5rem]', cell: (r) => r.nextActivity ? <span className="flex gap-1 text-[13px] md:max-lg:flex-col md:max-lg:gap-0"><NextStep of={r.nextActivity} ownerId={r.ownerId} /> <span className="shrink-0 text-muted"><span className="md:max-lg:hidden">· </span>{relative(r.nextActivity.dueAt)}</span></span> : r.status === 'open' ? <Badge tone="amber">None</Badge> : <span className="text-muted">—</span> },
    { key: 'close', header: 'Expected close', sortKey: 'expectedCloseDate', hideOnMobile: true, cell: (r) => <span className={r.status === 'open' && r.expectedCloseDate && r.expectedCloseDate < localDay() ? 'text-rose-600' : ''}>{date(r.expectedCloseDate)}</span> },
    { key: 'owner', header: 'Owner', sortKey: 'owner', hideOnMobile: true, className: 'whitespace-nowrap', cell: (r) => <><span className="lg:hidden"><Avatar size="sm" name={r.ownerName} /></span><span className="max-lg:hidden">{r.ownerName ?? '—'}</span></> },
    { key: 'inStage', header: 'In stage', sortKey: 'inStage', extra: true, className: 'whitespace-nowrap', onPhone: (r) => r.status === 'open' && <Labelled label="In stage"><InStage since={r.stageChangedAt} limit={r.rotDays} /></Labelled>, cell: (r) => (r.status === 'open' ? <InStage since={r.stageChangedAt} limit={r.rotDays} /> : <span className="text-muted">—</span>) },
    { key: 'lostReason', header: 'Lost reason', sortKey: 'lostReason', extra: lp.get('status') !== 'lost', className: 'max-w-[14rem]', onPhone: (r) => r.lostReason ?? r.lostNote,
      cell: (r) => (r.lostReason || r.lostNote ? <span className="block truncate" title={[r.lostReason, r.lostNote].filter(Boolean).join(' — ')}>{r.lostReason ?? r.lostNote}</span> : <span className="text-muted">—</span>) },
  ];
  const colChoice = useColumnChoice('deal', lp, cols);
  const listParams = { ...lp.params, ...colChoice.ask, pipelineId };
  const list = useQuery({
    queryKey: ['deals', listParams], enabled: view === 'list', placeholderData: keepPreviousData,
    queryFn: () => api.get<ListResponse<DealRow>>(`/deals${qsOf(listParams)}`),
  });
  const mover = useStageMove('deal', {
    onOptimistic: (id, stageId) => qc.setQueryData<NonNullable<typeof board.data>>(boardKey, (old) => old && ({
      ...old, deals: old.deals.map((d) => (d.id === id ? { ...d, stageId } : d)).filter((d) => pipeline?.stages.find((s) => s.id === d.stageId)?.kind === 'open'),
    })),
  });
  const currency = me?.workspace.baseCurrency ?? 'USD';
  const cards: BoardCard[] = (board.data?.deals ?? []).map((d) => ({
    id: d.id, title: d.title, amount: d.amount, currency: d.currency, stageId: d.stageId, ownerName: d.ownerName, ownerId: d.ownerId,
    subtitle: [d.companyName, d.contactName].filter(Boolean).join(' · ') || null, nextActivity: d.nextActivity, stageChangedAt: d.stageChangedAt, rotDays: d.rotDays, href: `/deals/${d.id}`,
  }));
  const statusOptions = [{ value: 'open', label: 'Open' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }];
  return (
    <div>
      <PageHeader title="Deals" actions={<>
        <Segmented value={view} onChange={setView} options={[{ value: 'board', label: 'Board', icon: <KanbanSquare className="size-4" /> }, { value: 'list', label: 'List', icon: <List className="size-4" /> }]} />
        {can('deal', 'import') && <>
          <span className="max-sm:hidden"><Menu trigger={<Button icon={<Upload className="size-4" />}>Import</Button>}
            items={[{ label: 'Deals', onSelect: () => nav('/import/deal') }, { label: 'Products on existing deals', onSelect: () => nav('/import/deal_line') }]} /></span>
          <span className="sm:hidden"><Menu trigger={<IconButton label="More actions"><MoreHorizontal className="size-4" /></IconButton>}
            items={[{ label: 'Import deals', icon: <Upload className="size-4" />, onSelect: () => nav('/import/deal') }, { label: 'Import products on existing deals', icon: <Upload className="size-4" />, onSelect: () => nav('/import/deal_line') }]} /></span>
        </>}
        {can('deal', 'create') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => create.open('deal', { pipelineId })}>New deal</Button>}
      </>} />
      <SavedViews entity="deal" tab={{ view }} before={{ view: 'board' }} onKept={colChoice.forget} />
      <Toolbar right={<>
        {view === 'list' && colChoice.picker}
        {view === 'list' && list.data?.aggregates && <span className="text-[13px] text-muted">{{ open: 'Open deals', won: 'Won deals', lost: 'Lost deals' }[lp.get('status')] ?? 'Open, won and lost'} <span className="font-semibold text-[var(--text)] tabular">{money(list.data.aggregates.amountSum, currency)}</span></span>}
        {view === 'board' && !!Number(board.data?.total.sum) && (
          <span className="text-[13px] text-muted">Open deals <span className="font-semibold text-[var(--text)] tabular">{money(board.data!.total.sum, currency)}</span>
            <span className="tabular" title={WEIGHTED_HINT}> · {money(board.data!.total.weighted, currency)} weighted</span></span>
        )}
        {can('deal', 'export') && <ExportLink path="/deals" params={lp.params} />}
      </>}>
        {pipelines.length > 1 && (
          <Select aria-label="Pipeline" className="w-auto min-w-40" value={pipelineId ?? ''} onChange={(e) => lp.set({ pipelineId: e.target.value })}>
            {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
        <SearchBox value={lp.get('q')} onChange={(v) => lp.set({ q: v })} placeholder="Search deals, companies, contacts" />
        <FilterSelect label="Owner" value={lp.get('ownerId')} onChange={(v) => lp.set({ ownerId: v })} options={[{ value: 'me', label: 'Me' }]} />
        {view === 'list' && <FilterSelect label="Status" value={lp.get('status')} onChange={(v) => lp.set({ status: v })} options={statusOptions} />}
        <RecordFilters entity="deal" value={lp.get('filter')} onChange={(v) => lp.set({ filter: v })} pipelineId={pipelineId} />
      </Toolbar>
      {view === 'board' ? (
        board.isLoading || !pipeline ? <BoardSkeleton />
          : board.error ? <ErrorState message={errorMessage(board.error)} onRetry={() => board.refetch()} />
          : (
            <>
              {cards.length === 0 && !lp.get('q') && !lp.get('filter') && (
                <div className="mb-3 rounded-lg border border-dashed border-base p-4 text-sm text-muted">No open deals in this pipeline yet. Use <b>Add</b> on a stage or <b>New deal</b> to create one.</div>
              )}
              <Board stages={pipeline.stages} cards={cards} stats={board.data?.stats ?? []} currency={currency}
                canDrag={(c) => can('deal', 'edit', c.ownerId)} shownStage={Number(lp.get('stage')) || null} onShowStage={(id) => lp.set({ stage: id }, false)}
                onLoadMore={boardMore.loadMore} loadingStage={board.isFetching ? boardMore.pending : null}
                onMove={(card, to) => mover.move(card.id, card.title, pipeline.stages.find((s) => s.id === card.stageId), to)}
                onQuickAdd={can('deal', 'create') ? (s) => create.open('deal', { pipelineId, stageId: s.id, stay: true }) : undefined}
                closedZones={{ won: pipeline.stages.find((s) => s.kind === 'won'), lost: pipeline.stages.find((s) => s.kind === 'lost'), wonLabel: 'Won', lostLabel: 'Lost' }} />
            </>
          )
      ) : (
        <>
          <BulkBar entityPath="deals" selected={selected} clear={() => setSelected(new Set())} canDelete={can('deal', 'delete')} canEdit={can('deal', 'edit')} />
          <DataTable columns={colChoice.visible} rows={list.data?.data ?? []} loading={list.isLoading} error={list.error ? errorMessage(list.error) : null} onRetry={() => list.refetch()}
            sort={lp.sort} onSort={(s) => lp.set({ sort: s })} href={(r) => `/deals/${r.id}`} selected={selected} onSelect={setSelected}
            empty={<EmptyState icon={<Handshake className="size-5" />} title="No deals found" description="Try clearing filters, or create a new deal." />}
            footer={<Pagination page={lp.page} pageSize={lp.pageSize} total={list.data?.total ?? 0} onPage={(p) => lp.set({ page: p }, false)} onPageSize={(n) => lp.set({ pageSize: n })} />} />
        </>
      )}
      {mover.dialogs}
    </div>
  );
}
