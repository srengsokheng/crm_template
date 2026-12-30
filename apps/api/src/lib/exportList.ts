/**
 * CSV export of a list with exactly the filters, search and sort the list uses (`?format=csv`).
 * Needs the role's Export permission; rows are limited to the export scope as well as the view scope.
 * Custom fields are added as columns (option labels, user names, yes/no). Times are in the reader's time zone, written
 * so that a spreadsheet takes them as dates (2026-12-31 08:30). Max 50,000 rows. Audited as `exported`.
 */
import type { FastifyReply } from 'fastify';
import { toCsv, type ListQuery } from '@crm/shared';
import { and, pool, q, q1, raw, sql } from '../db/index.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { loadDefs, type FieldDef } from './customFields.ts';
import { hiddenCustomKeys } from './fieldAccess.ts';
import type { FieldEntity } from '@crm/shared';
import { forbidden } from './errors.ts';
import { parseSort, type ListSpec } from './list.ts';
import { scopeOf, scopeWhere } from './permissions.ts';
import { todayText } from './day.ts';
import { readerTimeZone } from './readerTime.ts';

export const EXPORT_LIMIT = 50_000;
type CustomEntity = 'contact' | 'company' | 'lead' | 'deal';
type Entity = CustomEntity | 'product' | 'document' | 'activity';
type Row = Record<string, unknown>;
export type ExportColumn = [header: string, value: string | ((row: Row) => unknown)];

const HAS_CUSTOM = new Set<Entity>(['contact', 'company', 'lead', 'deal']);
/** Quotes and invoices are exported by those who may export their deals. */
const rightsOf = (entity: Entity) => (entity === 'document' ? 'deal' : entity);

/** SQL: the rows this person may export; `alias` is the table that has the owner. */
function exportScope(ctx: Ctx, entity: Entity, alias: string) {
  if (entity === 'product') return null; // the catalog belongs to nobody: who may export it, may export all of it
  return scopeWhere(ctx, rightsOf(entity), 'export', alias, entity === 'activity' ? 'assignee_id' : 'owner_id');
}

type Clock = (d: Date) => string;
/** "2026-12-31 08:30" on the reader's clock. */
async function readerClock(ctx: Ctx): Promise<Clock> {
  const { zone } = (await q1<{ zone: string }>(sql`SELECT ${readerTimeZone(ctx)} AS zone`))!;
  const f = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: zone });
  return (d) => f.format(d);
}

const cell = (v: unknown, clock: Clock): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return clock(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

function customCell(def: FieldDef, v: unknown, users: Map<number, string>, clock: Clock): string {
  if (v === null || v === undefined || v === '') return '';
  const label = (id: unknown) => def.options.find((o) => o.id === id)?.label ?? String(id);
  switch (def.type) {
    case 'select': return label(v);
    case 'multiselect': return Array.isArray(v) ? v.map(label).join('; ') : '';
    case 'boolean': return v ? 'Yes' : 'No';
    case 'user': return users.get(Number(v)) ?? '';
    case 'datetime': return Number.isNaN(Date.parse(String(v))) ? String(v) : clock(new Date(String(v)));
    default: return cell(v, clock);
  }
}

export async function exportCsv(reply: FastifyReply, ctx: Ctx, entity: Entity, spec: ListSpec, query: ListQuery, alias: string,
  columns: ExportColumn[], fileName: string) {
  if (scopeOf(ctx, rightsOf(entity), 'export') === 'none') throw forbidden('Your role cannot export data');
  const where = and([...spec.where, exportScope(ctx, entity, alias), query.q ? spec.search?.(query.q) : null]);
  const custom = HAS_CUSTOM.has(entity);
  const rows = await q<Row>(sql`SELECT ${spec.select}, ${custom ? raw(`${alias}.custom`) : sql`NULL`} AS __custom
    FROM ${spec.from} WHERE ${where} ORDER BY ${parseSort(query.sort, spec)} LIMIT ${EXPORT_LIMIT}`);
  const hidden = hiddenCustomKeys(ctx, entity as FieldEntity);
  const defs = custom ? (await loadDefs(ctx.workspaceId, entity as CustomEntity)).filter((d) => !hidden.includes(d.key)) : [];
  const users = new Map((await q<{ id: number; name: string }>(sql`SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${ctx.workspaceId}`)).map((u) => [Number(u.id), u.name]));
  const clock = await readerClock(ctx);
  const csv = toCsv([
    [...columns.map(([h]) => h), ...defs.map((d) => d.label)],
    ...rows.map((r) => [
      ...columns.map(([, k]) => cell(typeof k === 'function' ? k(r) : r[k], clock)),
      ...defs.map((d) => customCell(d, (r.__custom as Record<string, unknown> | null)?.[d.key], users, clock)),
    ]),
  ]);
  const filters = Object.fromEntries(Object.entries(query).filter(([k, v]) => !['page', 'pageSize', 'format'].includes(k) && v !== undefined && v !== ''));
  await audit(pool, ctx, 'export', 0, 'exported', { entity, count: rows.length, truncated: rows.length === EXPORT_LIMIT, filters });
  const stamp = await todayText(ctx.workspaceId);
  reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${fileName}-${stamp}.csv"`);
  return reply.send('﻿' + csv);
}
