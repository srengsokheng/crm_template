import { useState, type ReactNode } from 'react';
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent, type KeyboardCoordinateGetter } from '@dnd-kit/core';

/**
 * Keyboard moving: each arrow key jumps to the nearest drop area (stage column, Won / Lost) in that direction, instead
 * of dnd-kit's default 25px nudge, which never reached the next column.
 */
export const jumpToDropArea: KeyboardCoordinateGetter = (event, { context: { droppableRects, droppableContainers, collisionRect } }) => {
  const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, [number, number]>)[event.code];
  if (!dir || !collisionRect) return undefined;
  event.preventDefault();
  const cx = collisionRect.left + collisionRect.width / 2;
  const cy = collisionRect.top + collisionRect.height / 2;
  let best: { x: number; y: number; d: number } | null = null;
  for (const c of droppableContainers.getEnabled()) {
    const r = droppableRects.get(c.id);
    if (!r) continue;
    const tx = r.left + r.width / 2, ty = r.top + Math.min(r.height / 2, 60);
    const along = (tx - cx) * dir[0] + (ty - cy) * dir[1];
    const inside = cx >= r.left && cx <= r.left + r.width && cy >= r.top && cy <= r.top + r.height;
    if (along <= 1 || inside) continue; // only areas ahead in the arrow's direction
    const across = Math.abs((tx - cx) * dir[1]) + Math.abs((ty - cy) * dir[0]);
    const d = along + across * 2;
    if (!best || d < best.d) best = { x: tx - collisionRect.width / 2, y: ty - collisionRect.height / 2, d };
  }
  return best ? { x: best.x, y: best.y } : undefined;
};
import { Link } from 'react-router';
import { ArrowRight, Plus, CheckCircle2, XCircle, Clock, AlertTriangle, GripVertical } from 'lucide-react';
import { cn } from '../../lib/cn.ts';
import { dueLabel, money, plural } from '../../lib/format.ts';
import { useMediaQuery } from '../../lib/hooks.ts';
import type { NextActivity, Stage } from '../../lib/types.ts';
import { Avatar, Button, Skeleton } from '../../components/ui/primitives.tsx';
import { Tabs } from '../../components/ui/controls.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { STAGE_SOLID } from '../../components/ui/stageColors.ts';

/**
 * A mouse drags at once, a finger after holding still for a moment (moving straight away scrolls), the keyboard from the
 * grip button. Not dnd-kit's PointerSensor: it takes fingers too, starts at once, and the browser then scrolls and cancels it.
 */
export function useDragSensors() {
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: jumpToDropArea }),
  );
}

export interface BoardCard {
  id: number; title: string; amount: string | null; currency: string; stageId: number; ownerName: string | null; ownerId: number;
  subtitle?: string | null; nextActivity: NextActivity | null; stageChangedAt: string; rotDays?: number | null; href: string;
  /** Small tag under the title (e.g. the lead score). */
  badge?: ReactNode;
}
export interface BoardStat { stageId: number; count: number; sum: string; /** Deals: each amount × its chance to win. */ weighted?: string }

const daysSince = (at: string) => Math.floor((Date.now() - new Date(at).getTime()) / 864e5);
/** "12 days" in its stage; red from the number of days the stage allows (Settings → Pipelines). */
export function InStage({ since, limit }: { since: string; limit?: number | null }) {
  const days = daysSince(since);
  return <span className={cn('tabular', limit && days >= limit ? 'font-medium text-rose-600' : '')}>{days < 1 ? 'Today' : plural(days, 'day')}</span>;
}

/** "Call about the delivery", or "Rita: Call …" when it is somebody else's than the record's owner. */
export function NextStep({ of: a, ownerId }: { of: NextActivity; ownerId: number }) {
  const other = a.assigneeId !== ownerId ? a.assigneeName : null;
  return <span className="truncate" title={other ? `${a.subject} — ${other}` : a.subject}>{other && <span className="font-medium">{other.split(' ')[0]}: </span>}{a.subject}</span>;
}

export const WEIGHTED_HINT = 'Each amount × the deal’s chance to win';
/** "$3K weighted" next to a sum; nothing without a value to weigh. */
function Weighted({ stat, currency, compact, before, className }: { stat?: BoardStat; currency: string; compact?: boolean; before?: string; className?: string }) {
  if (stat?.weighted === undefined || !Number(stat.sum)) return null;
  return <>{before}<span className={className} title={WEIGHTED_HINT}>{money(stat.weighted, currency, { compact })} weighted</span></>;
}

/** Cards per column at first, per "Show more" click, and the most one column shows (the API caps it too). */
export const BOARD_PAGE = 50;
export const BOARD_MAX = 500;

/**
 * Per-column "Show more" state for a board query. Returns the `more` query parameter ("stageId:count,…") to send to
 * /deals/board or /leads/board; it resets whenever `resetKey` (pipeline, search, filters) changes.
 */
export function useBoardMore(resetKey: unknown) {
  const key = JSON.stringify(resetKey);
  const [state, setState] = useState<{ key: string; limits: Record<number, number> }>({ key, limits: {} });
  const limits = state.key === key ? state.limits : {};
  const more = Object.entries(limits).map(([id, n]) => `${id}:${n}`).join(',') || undefined;
  const [pending, setPending] = useState<number | null>(null);
  const loadMore = (stageId: number) => {
    setPending(stageId);
    setState({ key, limits: { ...limits, [stageId]: Math.min((limits[stageId] ?? BOARD_PAGE) + BOARD_PAGE, BOARD_MAX) } });
  };
  return { more, loadMore, pending };
}

interface BoardProps {
  stages: Stage[]; cards: BoardCard[]; stats: BoardStat[]; currency: string;
  /** "Show more" in a column that has more cards than it shows. */ onLoadMore?: (stageId: number) => void; loadingStage?: number | null;
  onMove: (card: BoardCard, target: Stage) => void; onQuickAdd?: (stage: Stage) => void;
  closedZones: { won?: Stage; lost?: Stage; wonLabel?: string; lostLabel?: string }; canDrag: (c: BoardCard) => boolean;
  /** Phones show one stage at a time: the one picked (kept in the URL, so "back" from a record returns to it). */
  shownStage: number | null; onShowStage: (stageId: number) => void;
}

/** Generic pipeline board used for deals and leads: columns to drag cards between, or on phones one stage at a time. */
export function Board(props: BoardProps) {
  return useMediaQuery('(max-width: 767.98px)') ? <PhoneBoard {...props} /> : <WideBoard {...props} />;
}

export function BoardSkeleton() {
  return <div className="flex gap-3 max-md:flex-col">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-96 w-[17rem] max-md:h-28 max-md:w-full" />)}</div>;
}

/** Tabs for the stages, the cards of one stage under each other, and a "Move" button on each card instead of dragging. */
function PhoneBoard({ stages, cards, stats, currency, onMove, onQuickAdd, closedZones, canDrag, onLoadMore, loadingStage, shownStage, onShowStage }: BoardProps) {
  const [moving, setMoving] = useState<BoardCard | null>(null);
  const open = stages.filter((s) => s.kind === 'open');
  const stat = (s: Stage) => stats.find((x) => x.stageId === s.id);
  // Until somebody picks one: the first stage with something in it.
  const stage = open.find((s) => s.id === shownStage) ?? open.find((s) => stat(s)?.count) ?? open[0];
  if (!stage) return null;
  const list = cards.filter((c) => c.stageId === stage.id);
  // A search can find cards in other stages only: say where, or it looks as if nothing was found.
  const elsewhere = open.filter((s) => s.id !== stage.id && stat(s)?.count);
  const moveTo = (to: Stage) => {
    onShowStage(stage.id); // stay here, also when this was its last card
    setMoving(null);
    onMove(moving!, to);
  };
  return (
    <>
      <Tabs label="Stages" value={String(stage.id)} onChange={(v) => onShowStage(Number(v))}
        items={open.map((s) => ({
          value: String(s.id), label: <span className="max-w-48 truncate">{s.name}</span>,
          badge: <span className="rounded-full bg-[var(--surface-2)] px-1.5 text-xs font-medium text-muted">{stat(s)?.count ?? 0}</span>,
        }))} />
      <section aria-label={`${stage.name} stage`} className="pt-3">
        <div className="mb-3 flex min-h-9 items-center gap-2 text-[13px] text-muted">
          <span className={cn('h-4 w-1 shrink-0 rounded-full', STAGE_SOLID[stage.color] ?? 'bg-slate-400')} />
          <span className="min-w-0 flex-1 tabular">{money(stat(stage)?.sum ?? 0, currency)}{stage.probability != null && ` · ${stage.probability}%`}<Weighted stat={stat(stage)} currency={currency} before=" · " className="whitespace-nowrap" /></span>
          {onQuickAdd && <Button icon={<Plus className="size-4" />} onClick={() => { onShowStage(stage.id); onQuickAdd(stage); }}>Add</Button>}
        </div>
        <div className="flex flex-col gap-2">
          {list.map((c) => (
            <CardBody key={c.id} card={c} wholeCard handle={canDrag(c) && (
              <Button size="sm" variant="ghost" className="relative z-10 -mr-2 -mt-1.5 shrink-0" icon={<ArrowRight className="size-3.5" />} aria-label={`Move ${c.title}`} onClick={() => setMoving(c)}>Move</Button>
            )} />
          ))}
          <MoreCards stage={stage} count={stat(stage)?.count ?? 0} shown={list.length} onLoadMore={onLoadMore} loadingStage={loadingStage} />
          {!list.length && !stat(stage)?.count && (
            <div className="flex flex-col items-center gap-3 py-10 text-center text-sm text-muted">
              <p className="max-w-full break-words">Nothing in {stage.name}.</p>
              {elsewhere[0] && <Button className="max-w-full" onClick={() => onShowStage(elsewhere[0]!.id)}><span className="truncate">Show {elsewhere[0].name} ({stat(elsewhere[0])!.count})</span></Button>}
            </div>
          )}
        </div>
      </section>
      <MoveDialog card={moving} stages={open} closedZones={closedZones} onClose={() => setMoving(null)} onPick={moveTo} />
    </>
  );
}

/** Every stage as a button: for phones, and for whoever would rather tap than drag. */
function MoveDialog({ card, stages, closedZones, onClose, onPick }: { card: BoardCard | null; stages: Stage[]; closedZones: BoardProps['closedZones']; onClose: () => void; onPick: (to: Stage) => void }) {
  return (
    <Dialog open={!!card} onOpenChange={(v) => !v && onClose()} title="Move to" description={<span className="line-clamp-2 break-words">{card?.title}</span>} size="sm">
      <div className="-mx-2 flex flex-col gap-1">
        {stages.map((s) => (
          <MoveOption key={s.id} current={s.id === card?.stageId} onClick={() => onPick(s)} icon={<span className={cn('m-0.5 block size-3 rounded-full', STAGE_SOLID[s.color] ?? 'bg-slate-400')} />}>{s.name}</MoveOption>
        ))}
        <div className="my-1 h-px bg-[var(--border)]" />
        {closedZones.won && <MoveOption onClick={() => onPick(closedZones.won!)} className="text-emerald-600" icon={<CheckCircle2 className="size-4" />}>{closedZones.wonLabel ?? 'Won'}</MoveOption>}
        {closedZones.lost && <MoveOption onClick={() => onPick(closedZones.lost!)} className="text-rose-600" icon={<XCircle className="size-4" />}>{closedZones.lostLabel ?? 'Lost'}</MoveOption>}
      </div>
    </Dialog>
  );
}

function MoveOption({ icon, children, current, className, onClick }: { icon: ReactNode; children: ReactNode; current?: boolean; className?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={current}
      className={cn('flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm font-medium', current ? 'bg-[var(--surface-2)]' : 'hover:bg-[var(--surface-2)]', className)}>
      <span className="shrink-0">{icon}</span><span className="min-w-0 flex-1 break-words">{children}</span>{current && <span className="shrink-0 text-xs font-normal text-muted">Now here</span>}
    </button>
  );
}

/** "Show 50 more" under the cards of a stage that has more than it shows. */
function MoreCards({ stage, count, shown, onLoadMore, loadingStage }: { stage: Stage; count: number; shown: number; onLoadMore?: (stageId: number) => void; loadingStage?: number | null }) {
  const left = count - shown;
  if (left <= 0) return null;
  if (!onLoadMore || shown >= BOARD_MAX) return <p className="py-2 text-center text-xs text-muted">+{left} more — use the list view or search</p>;
  return (
    <Button size="sm" variant="ghost" className="w-full" loading={loadingStage === stage.id} onClick={() => onLoadMore(stage.id)}
      aria-label={`Show more in ${stage.name} (${left} not shown)`}>
      Show {Math.min(BOARD_PAGE, left)} more <span className="text-muted">· {left} left</span>
    </Button>
  );
}

function WideBoard({ stages, cards, stats, currency, onMove, onQuickAdd, closedZones, canDrag, onLoadMore, loadingStage }: BoardProps) {
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  const [moving, setMoving] = useState<BoardCard | null>(null);
  const sensors = useDragSensors();
  const open = stages.filter((s) => s.kind === 'open');
  const onStart = (e: DragStartEvent) => setDragging(cards.find((c) => c.id === e.active.id) ?? null);
  const onEnd = (e: DragEndEvent) => {
    const card = cards.find((c) => c.id === e.active.id);
    setDragging(null);
    if (!card || !e.over) return;
    const target = stages.find((s) => `stage-${s.id}` === e.over!.id);
    if (target && target.id !== card.stageId) onMove(card, target);
  };
  return (
    <DndContext sensors={sensors} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setDragging(null)}>
      <div className="-mx-4 overflow-x-auto px-4 pb-4 md:-mx-6 md:px-6">
        <div className="flex min-h-[60vh] gap-3">
          {open.map((s) => {
            const st = stats.find((x) => x.stageId === s.id);
            const list = cards.filter((c) => c.stageId === s.id);
            return (
              <Column key={s.id} stage={s} count={st?.count ?? 0} sum={money(st?.sum ?? 0, currency, { compact: true })} weighted={<Weighted stat={st} currency={currency} compact className="truncate" />} onQuickAdd={onQuickAdd}>
                {list.map((c) => <DraggableCard key={c.id} card={c} disabled={!canDrag(c)} onChoose={() => setMoving(c)} />)}
                <MoreCards stage={s} count={st?.count ?? 0} shown={list.length} onLoadMore={onLoadMore} loadingStage={loadingStage} />
                {!list.length && <p className="py-6 text-center text-xs text-muted">Drop here</p>}
              </Column>
            );
          })}
        </div>
      </div>
      {/* Won / Lost drop zones appear while dragging */}
      <div className={cn('pointer-events-none fixed inset-x-0 bottom-0 z-40 grid grid-cols-2 gap-3 p-4 transition-all md:left-16 lg:left-60',
        dragging ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0')}>
        {closedZones.won && <DropZone stage={closedZones.won} label={closedZones.wonLabel ?? 'Won'} tone="won" active={!!dragging} />}
        {closedZones.lost && <DropZone stage={closedZones.lost} label={closedZones.lostLabel ?? 'Lost'} tone="lost" active={!!dragging} />}
      </div>
      <DragOverlay>{dragging && <CardBody card={dragging} overlay />}</DragOverlay>
      <MoveDialog card={moving} stages={open} closedZones={closedZones} onClose={() => setMoving(null)} onPick={(to) => { const c = moving!; setMoving(null); onMove(c, to); }} />
    </DndContext>
  );
}

function Column({ stage, count, sum, weighted, children, onQuickAdd }: { stage: Stage; count: number; sum: string; weighted: ReactNode; children: ReactNode; onQuickAdd?: (s: Stage) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage-${stage.id}` });
  return (
    <section ref={setNodeRef} aria-label={`${stage.name} stage`}
      className={cn('flex w-[17rem] shrink-0 flex-col rounded-[var(--radius-card)] border border-base bg-[var(--surface-2)]/50 transition-colors', isOver && 'border-brand-400 bg-brand-50/70 dark:bg-brand-600/10')}>
      <header className="sticky top-0 px-3 pb-2 pt-3">
        <div className={cn('mb-2 h-1 rounded-full', STAGE_SOLID[stage.color] ?? 'bg-slate-400')} />
        <div className="flex items-center justify-between gap-2">
          <h2 className="truncate text-[13px] font-semibold">{stage.name}</h2>
          <span className="rounded-full bg-[var(--surface)] px-1.5 text-xs font-medium text-muted">{count}</span>
        </div>
        <div className="mt-0.5 flex justify-between gap-2 text-xs text-muted tabular"><span className="shrink-0">{sum}{stage.probability != null && <span> · {stage.probability}%</span>}</span>{weighted}</div>
      </header>
      {onQuickAdd && (
        <button type="button" onClick={() => onQuickAdd(stage)} className="mx-3 mb-2 inline-flex items-center justify-center gap-1 rounded-md border border-dashed border-base py-1.5 text-xs font-medium text-muted hover:bg-[var(--surface)] hover:text-[var(--text)]">
          <Plus className="size-3.5" />Add
        </button>
      )}
      <div className="flex flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3">{children}</div>
    </section>
  );
}

function DropZone({ stage, label, tone, active }: { stage: Stage; label: string; tone: 'won' | 'lost'; active: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage-${stage.id}`, disabled: !active });
  return (
    <div ref={setNodeRef} className={cn('pointer-events-auto flex h-16 items-center justify-center gap-2 rounded-xl border-2 border-dashed text-sm font-semibold shadow-lg backdrop-blur',
      tone === 'won' ? 'border-emerald-400 bg-emerald-50/95 text-emerald-700 dark:bg-emerald-900/80 dark:text-emerald-100' : 'border-rose-400 bg-rose-50/95 text-rose-700 dark:bg-rose-900/80 dark:text-rose-100',
      isOver && 'scale-[1.02] border-solid')}>
      {tone === 'won' ? <CheckCircle2 className="size-5" /> : <XCircle className="size-5" />}{label}
    </div>
  );
}

/**
 * Mouse and touch drag the whole card (a finger holds it first). The grip button ("Move …"): a click or tap asks for the
 * stage; from the keyboard Space picks the card up, arrows move it, Space drops it. The card itself isn't a button, so its link isn't nested inside another control (WCAG 4.1.2).
 */
function DraggableCard({ card, disabled, onChoose }: { card: BoardCard; disabled: boolean; onChoose: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: card.id, disabled });
  const { onKeyDown, ...pointer } = (listeners ?? {}) as Record<string, (e: unknown) => void>;
  const handle = disabled ? null : (
    <button type="button" ref={setActivatorNodeRef} {...attributes} onKeyDown={onKeyDown} onClick={onChoose} aria-label={`Move ${card.title}`} title="Click to choose a stage, or drag the card"
      className="-mr-1 -mt-0.5 inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-muted hover:bg-[var(--surface-2)] hover:text-[var(--text)]">
      <GripVertical className="size-3.5" />
    </button>
  );
  return (
    <div ref={setNodeRef} {...pointer} className={cn('touch-manipulation', isDragging && 'opacity-30')}>
      <CardBody card={card} handle={handle} />
    </div>
  );
}

function CardBody({ card, overlay, handle, wholeCard }: {
  card: BoardCard; overlay?: boolean; handle?: ReactNode; /** A tap anywhere on the card opens it (phones, where cards aren't dragged). */ wholeCard?: boolean;
}) {
  const due = card.nextActivity ? dueLabel(card.nextActivity.dueAt) : null;
  const idleDays = daysSince(card.stageChangedAt);
  const rotting = card.rotDays && idleDays >= card.rotDays;
  return (
    <article className={cn('surface rounded-lg border border-base p-3 shadow-xs transition-shadow hover:shadow-md', overlay && 'rotate-1 shadow-xl', wholeCard && 'relative')}>
      <div className="flex items-start gap-1">
        <Link to={card.href} className={cn('block min-w-0 flex-1 text-sm font-medium leading-snug hover:text-brand-700 dark:hover:text-brand-200', wholeCard && 'break-words after:absolute after:inset-0 after:rounded-lg')} onClick={(e) => overlay && e.preventDefault()}>{card.title}</Link>
        {handle}
      </div>
      {card.subtitle && <p className="mt-0.5 truncate text-xs text-muted">{card.subtitle}</p>}
      {card.badge && <div className="mt-1.5">{card.badge}</div>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold tabular">{card.amount && Number(card.amount) > 0 ? money(card.amount, card.currency) : <span className="font-normal text-muted">No value</span>}</span>
        <Avatar size="xs" name={card.ownerName} />
      </div>
      <div className="mt-2 flex items-center gap-1 text-xs">
        {due ? (
          <span className={cn('flex min-w-0 items-center gap-1', due.tone === 'overdue' ? 'text-rose-600' : due.tone === 'today' ? 'text-amber-600' : 'text-muted')}>
            <Clock className="size-3 shrink-0" />
            {/* Only the subject is shortened: when it's due matters most. */}
            <NextStep of={card.nextActivity!} ownerId={card.ownerId} />
            <span className="shrink-0">· {due.text}</span>
          </span>
        ) : <span className="inline-flex items-center gap-1 text-amber-600"><AlertTriangle className="size-3" />No next step</span>}
      </div>
      {rotting && <div className="mt-1 text-[11px] font-medium text-rose-600">Idle for {idleDays} days</div>}
    </article>
  );
}
