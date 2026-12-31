import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn.ts';
import { useMediaQuery } from '../../lib/hooks.ts';
import { Checkbox, ErrorState, Skeleton } from './primitives.tsx';

export interface Column<T> {
  key: string; header: ReactNode; cell: (row: T) => ReactNode;
  /** Name in the column picker when `header` isn't plain text. */
  label?: string; sortKey?: string; className?: string; align?: 'right'; hideOnMobile?: boolean;
  /** What a phone shows under the name instead of `cell`; nothing when it returns nothing. */
  onPhone?: (row: T) => ReactNode;
  /** Offered under "Columns", but only shown to those who choose it. */
  extra?: boolean;
}

/**
 * On a phone only the first column gets a table cell. The other columns that show on phones (no `hideOnMobile`) go on a
 * line under it, so a deal's stage and amount are visible without scrolling the list sideways.
 */
export function DataTable<T extends { id: number }>({ columns, rows, loading, error, onRetry, sort, onSort, href, onRowClick, selected, onSelect, empty, footer }: {
  columns: Column<T>[]; rows: T[]; loading?: boolean; error?: string | null; onRetry?: () => void;
  sort?: string; onSort?: (s: string) => void;
  /** Where a row leads. The first column becomes the link (keyboard, new tab); a click anywhere on the row works too. */
  href?: (r: T) => string;
  /** For rows that open something on the page instead; the first column becomes a button. */
  onRowClick?: (r: T) => void;
  selected?: Set<number>; onSelect?: (s: Set<number>) => void; empty?: ReactNode; footer?: ReactNode;
}) {
  const nav = useNavigate();
  const open = href ? (r: T) => nav(href(r)) : onRowClick;
  const phone = useMediaQuery('(max-width: 767.98px)');
  const shown = phone ? columns.filter((c) => !c.hideOnMobile) : columns;
  const cells = phone ? shown.slice(0, 1) : shown;
  const sortKey = sort?.replace(/^-/, '');
  const desc = sort?.startsWith('-');
  const allSelected = !!selected && rows.length > 0 && rows.every((r) => selected.has(r.id));
  const heading = (c: Column<T>) => c.sortKey && onSort ? (
    <button type="button" className="inline-flex items-center gap-1 hover:text-[var(--text)]" onClick={() => onSort(sortKey === c.sortKey && !desc ? `-${c.sortKey}` : c.sortKey!)}>
      {c.header}
      {sortKey === c.sortKey && (desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
    </button>
  ) : c.header;
  const main = (r: T) => {
    const name = cells[0].cell(r);
    if (href) return <Link to={href(r)} className="block" onClick={(e) => e.stopPropagation()}>{name}</Link>;
    if (onRowClick) return <button type="button" className="block w-full text-left" onClick={(e) => { e.stopPropagation(); onRowClick(r); }}>{name}</button>;
    return name;
  };
  const underName = (r: T) => {
    const parts = shown.slice(1).map((c) => ({ key: c.key, node: (c.onPhone ?? c.cell)(r) })).filter((p) => p.node);
    return parts.length > 0 && <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] tabular wrap-anywhere">{parts.map((p) => <div key={p.key} className="min-w-0">{p.node}</div>)}</div>;
  };
  const failed = !loading && error ? <ErrorState message={error} onRetry={onRetry} /> : null;
  return (
    <div className="surface overflow-hidden rounded-[var(--radius-card)] border border-base">
      {rows.length > 0 && failed}
      <div className="overflow-x-auto">
        <table className={cn('w-full text-sm', phone ? 'table-fixed' : 'min-w-[640px]')}>
          <thead className="border-b border-base bg-[var(--surface-2)]/60 text-left text-xs font-medium text-muted">
            <tr>
              {onSelect && (
                <th className={cn('px-3 py-2.5', phone ? 'w-12' : 'w-10')}>
                  <Checkbox checked={allSelected} onChange={(v) => onSelect(v ? new Set(rows.map((r) => r.id)) : new Set())} label={<span className="sr-only">Select all</span>} />
                </th>
              )}
              {phone ? (
                <th className="px-3 py-2.5 font-medium"><div className="flex flex-wrap gap-x-4 gap-y-1">{shown.filter((c, i) => i === 0 || (c.sortKey && onSort)).map((c) => <span key={c.key}>{heading(c)}</span>)}</div></th>
              ) : cells.map((c) => <th key={c.key} className={cn('px-3 py-2.5 font-medium whitespace-nowrap md:max-lg:px-2', c.align === 'right' && 'text-right', c.className)}>{heading(c)}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {loading && rows.length === 0 && Array.from({ length: 6 }).map((_, i) => (
              <tr key={i}>{onSelect && <td className="px-3 py-3" />}{cells.map((c) => <td key={c.key} className="px-3 py-3"><Skeleton className="h-4 w-3/4" /></td>)}</tr>
            ))}
            {rows.map((r) => (
              <tr key={r.id} onClick={open ? () => open(r) : undefined}
                className={cn('transition-colors', open && 'cursor-pointer hover:bg-[var(--surface-2)]/70', selected?.has(r.id) && 'bg-brand-50/60 dark:bg-brand-600/10')}>
                {onSelect && (
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <Checkbox checked={!!selected?.has(r.id)} onChange={(v) => { const s = new Set(selected); if (v) s.add(r.id); else s.delete(r.id); onSelect(s); }} label={<span className="sr-only">Select row</span>} />
                  </td>
                )}
                {cells.map((c, i) => <td key={c.key} className={cn('px-3 py-2.5 align-middle md:max-lg:px-2', c.align === 'right' && 'text-right tabular', !phone && c.className, !phone && i === 0 && 'max-w-[26rem]')}>{i === 0 ? main(r) : c.cell(r)}{phone && underName(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Outside the scrolling part: the table is wider than a phone, which would centre these off screen. */}
      {rows.length === 0 && (failed ?? (!loading && empty))}
      {footer}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage, onPageSize, summary }: {
  page: number; pageSize: number; total: number; onPage: (p: number) => void; onPageSize?: (n: number) => void; summary?: ReactNode;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-base px-3 py-2.5 text-[13px] text-muted">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span><span className="font-medium text-[var(--text)]">{total.toLocaleString()}</span> total · {from}–{to}</span>
        {summary}
      </div>
      <div className="flex items-center gap-2">
        {onPageSize && (
          <select aria-label="Rows per page" className="h-8 rounded-md border border-base surface px-2" value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
            {[25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
          </select>
        )}
        <button type="button" className="inline-flex size-8 items-center justify-center rounded-md border border-base disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="size-4" /></button>
        <span className="tabular">{page} / {pages}</span>
        <button type="button" className="inline-flex size-8 items-center justify-center rounded-md border border-base disabled:opacity-40" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="size-4" /></button>
      </div>
    </div>
  );
}
