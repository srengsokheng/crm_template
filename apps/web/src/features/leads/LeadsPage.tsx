import { LEAD_TIER_LABEL, LEAD_TIER_MIN, LEAD_TIERS } from '@crm/shared';
import { ScoreBadge } from './LeadScore.tsx';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { KanbanSquare, List, Plus, Upload, Zap, CopyCheck } from 'lucide-react';
import { api, errorMessage, qsOf } from '../../lib/api.ts';
import { money, personName, relative } from '../../lib/format.ts';
import { useCan, useDict, useMe, usePipelines } from '../../lib/hooks.ts';
import { useShortcut } from '../../lib/shortcuts.ts';
import type { ListResponse, NextActivity } from '../../lib/types.ts';
import { Button, EmptyState, ErrorState, PageHeader, Segmented } from '../../components/ui/primitives.tsx';
import { HeaderActions } from '../../components/ui/overlays.tsx';
import { DataTable, Pagination, type Column } from '../../components/ui/DataTable.tsx';
import { StageBadge } from '../../components/ui/StageBadge.tsx';
import { useCreate } from '../../app/create.tsx';
import { RecordFilters } from '../records/RecordFilters.tsx';
import { SavedViews } from '../records/SavedViews.tsx';
import { ExportLink, BulkBar, FilterSelect, Labelled, NoMatches, SearchBox, Toolbar, useColumnChoice, useLayoutChoice, useListParams } from '../records/list.tsx';
import { Board, InStage, BoardSkeleton, useBoardMore, type BoardCard, type BoardStat } from '../deals/Board.tsx';
import { useStageMove } from '../deals/useStageMove.tsx';

interface LeadRow {
  score: number;
  id: number; title: string; firstName: string | null; lastName: string | null; companyName: string | null; amount: string | null; currency: string;
  status: string; stageId: number; stageName: string; stageColor: string; sourceName: string | null; ownerName: string | null; ownerId: number;
  email: string | null; phone: string | null; nextActivity: NextActivity | null; stageChangedAt: string; createdAt: string;
}

const NARROW = ['q', 'ownerId', 'sourceId', 'tier', 'filter'];

export function LeadsPage() {
  const nav = useNavigate();
  const can = useCan();
  const create = useCreate();
  useShortcut('n', can('lead', 'create') && (() => create.open('lead')));
  const qc = useQueryClient();
  const { data: me } = useMe();
  const sources = useDict('lead_source');
  const pipeline = usePipelines('lead')[0];
  const lp = useListParams({ sort: '-createdAt' });
  const [view, setView] = useLayoutChoice('lead', lp);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const baseFilters = { q: lp.get('q'), ownerId: lp.get('ownerId'), sourceId: lp.get('sourceId'), filter: lp.get('filter') };
  const boardMore = useBoardMore(baseFilters);
  const filters = { ...baseFilters, more: boardMore.more };
  const boardKey = ['leads-board', filters];
  const board = useQuery({ queryKey: boardKey, enabled: view === 'board', placeholderData: keepPreviousData, queryFn: () => api.get<{ stats: BoardStat[]; leads: LeadRow[] }>(`/leads/board${qsOf(filters)}`) });
  const cols: Column<LeadRow>[] = [
    { key: 'title', header: 'Lead', sortKey: 'title', cell: (r) => <div className="min-w-0"><div className="truncate font-medium">{r.title}</div><div className="truncate text-xs text-muted">{[personName(r.firstName, r.lastName) !== 'Unnamed' && personName(r.firstName, r.lastName), r.email ?? r.phone].filter(Boolean).join(' · ')}</div></div> },
    { key: 'score', header: 'Score', sortKey: 'score', cell: (r) => <ScoreBadge score={r.score} /> },
    { key: 'stage', header: 'Stage', sortKey: 'stage', cell: (r) => <StageBadge name={r.stageName} color={r.stageColor} /> },
    { key: 'source', header: 'Source', sortKey: 'source', hideOnMobile: true, cell: (r) => r.sourceName ?? <span className="text-muted">—</span> },
    { key: 'amount', header: 'Value', sortKey: 'amount', align: 'right', hideOnMobile: true, cell: (r) => money(r.amount, r.currency) },
    { key: 'owner', header: 'Owner', sortKey: 'owner', hideOnMobile: true, cell: (r) => r.ownerName ?? '—' },
    { key: 'created', header: 'Created', sortKey: 'createdAt', cell: (r) => <span className="text-muted">{relative(r.createdAt)}</span> },
    { key: 'inStage', header: 'In stage', sortKey: 'inStage', extra: true, className: 'whitespace-nowrap', onPhone: (r) => <Labelled label="In stage"><InStage since={r.stageChangedAt} /></Labelled>, cell: (r) => <InStage since={r.stageChangedAt} /> },
  ];
  const colChoice = useColumnChoice('lead', lp, cols);
  const listParams = { status: 'open', ...lp.params, ...colChoice.ask };
  const list = useQuery({ queryKey: ['leads', listParams], enabled: view === 'list', placeholderData: keepPreviousData, queryFn: () => api.get<ListResponse<LeadRow>>(`/leads${qsOf(listParams)}`) });
  const mover = useStageMove('lead', {
    onOptimistic: (id, stageId) => qc.setQueryData<{ stats: BoardStat[]; leads: LeadRow[] }>(boardKey, (old) => old && ({ ...old, leads: old.leads.map((l) => (l.id === id ? { ...l, stageId } : l)) })),
  });
  if (me && !me.workspace.useLeads) {
    return <EmptyState icon={<Zap className="size-5" />} title="Leads are turned off" description="Your workspace creates deals directly. An admin can turn leads on in Settings → Workspace." />;
  }
  const cards: BoardCard[] = (board.data?.leads ?? []).map((l) => ({
    id: l.id, title: l.title, amount: l.amount, currency: l.currency, stageId: l.stageId, ownerName: l.ownerName, ownerId: l.ownerId,
    subtitle: [personName(l.firstName, l.lastName) !== 'Unnamed' ? personName(l.firstName, l.lastName) : null, l.sourceName].filter(Boolean).join(' · ') || null,
    nextActivity: l.nextActivity, stageChangedAt: l.stageChangedAt, href: `/leads/${l.id}`, badge: <ScoreBadge score={l.score} />,
  }));
  return (
    <div>
      <PageHeader title="Leads" subtitle="New interest to qualify before it becomes a deal" actions={<>
        <Segmented value={view} onChange={setView} options={[{ value: 'board', label: 'Board', icon: <KanbanSquare className="size-4" /> }, { value: 'list', label: 'List', icon: <List className="size-4" /> }]} />
        <HeaderActions secondary={[
          { label: 'Find duplicates', variant: 'ghost', icon: <CopyCheck className="size-4" />, onSelect: () => nav('/duplicates/lead'), hidden: !can('lead', 'edit') },
          { label: 'Import', icon: <Upload className="size-4" />, onSelect: () => nav('/import/lead'), hidden: !can('lead', 'import') },
        ]} />
        {can('lead', 'create') && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => create.open('lead')}>New lead</Button>}
      </>} />
      <SavedViews entity="lead" tab={{ view }} before={{ view: 'board' }} onKept={colChoice.forget} />
      <Toolbar right={<>{view === 'list' && colChoice.picker}{can('lead', 'export') && <ExportLink path="/leads" params={lp.params} />}</>}>
        <SearchBox value={lp.get('q')} onChange={(v) => lp.set({ q: v })} placeholder="Search name, company, email, phone" />
        <FilterSelect label="Owner" value={lp.get('ownerId')} onChange={(v) => lp.set({ ownerId: v })} options={[{ value: 'me', label: 'Me' }]} />
        <FilterSelect label="Source" value={lp.get('sourceId')} onChange={(v) => lp.set({ sourceId: v })} options={sources.map((s) => ({ value: String(s.id), label: s.label }))} />
        <FilterSelect label="Score" value={lp.get('tier')} onChange={(v) => lp.set({ tier: v })} options={LEAD_TIERS.map((t) => ({ value: t, label: `${LEAD_TIER_LABEL[t]} (${LEAD_TIER_MIN[t]}+)` }))} />
        <RecordFilters entity="lead" value={lp.get('filter')} onChange={(v) => lp.set({ filter: v })} />
      </Toolbar>
      {view === 'board' ? (
        board.isLoading || !pipeline ? <BoardSkeleton />
          : board.error ? <ErrorState message={errorMessage(board.error)} onRetry={() => board.refetch()} />
          : <Board stages={pipeline.stages} cards={cards} stats={board.data?.stats ?? []} currency={me?.workspace.baseCurrency ?? 'USD'}
              canDrag={(c) => can('lead', 'edit', c.ownerId)} shownStage={Number(lp.get('stage')) || null} onShowStage={(id) => lp.set({ stage: id }, false)}
                onLoadMore={boardMore.loadMore} loadingStage={board.isFetching ? boardMore.pending : null}
              onMove={(card, to) => mover.move(card.id, card.title, pipeline.stages.find((s) => s.id === card.stageId), to)}
              onQuickAdd={can('lead', 'create') ? (s) => create.open('lead', { stageId: s.id, stay: true }) : undefined}
              closedZones={{ lost: pipeline.stages.find((s) => s.kind === 'lost'), lostLabel: 'Disqualify' }} />
      ) : (
        <>
          <BulkBar entityPath="leads" selected={selected} clear={() => setSelected(new Set())} canDelete={can('lead', 'delete')} canEdit={can('lead', 'edit')} />
          <DataTable columns={colChoice.visible} rows={list.data?.data ?? []} loading={list.isLoading} error={list.error ? errorMessage(list.error) : null} onRetry={() => list.refetch()}
            sort={lp.sort} onSort={(s) => lp.set({ sort: s })} href={(r) => `/leads/${r.id}`} selected={selected} onSelect={setSelected}
            empty={lp.any(...NARROW) ? <NoMatches what="open leads" icon={<Zap className="size-5" />} lp={lp} keys={NARROW} /> : <EmptyState icon={<Zap className="size-5" />} title="No open leads" description="New inquiries show up here. Converted and disqualified leads are hidden." />}
            footer={<Pagination page={lp.page} pageSize={lp.pageSize} total={list.data?.total ?? 0} onPage={(p) => lp.set({ page: p }, false)} onPageSize={(n) => lp.set({ pageSize: n })} />} />
        </>
      )}
      {mover.dialogs}
    </div>
  );
}
