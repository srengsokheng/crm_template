/** Change sets hold ids. Users, list choices, fields and pipelines are in /meta; companies and contacts get their names here. */
import { q, sql } from '../db/index.ts';
import type { Ctx } from './context.ts';
import { scopeWhere } from './permissions.ts';

const COMPANY = ['company_id', 'primary_company_id'], CONTACT = ['contact_id', 'contacts'];
type Event = Record<string, unknown>;

const idsIn = (events: Event[], keys: string[]) => [...new Set(events.flatMap((e) => keys.flatMap((k) => {
  const v = (e.changes as Record<string, unknown> | null)?.[k];
  return Array.isArray(v) ? v.flat() : [];
})).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];

/** Adds `names: { company: { 12: 'Mekong Mart' }, contact: … }`. Records the reader may not see stay without a name. */
export async function withNames<T extends Event>(ctx: Ctx, events: T[]): Promise<T[]> {
  const companies = idsIn(events, COMPANY), contacts = idsIn(events, CONTACT);
  if (!companies.length && !contacts.length) return events;
  const [a, b] = await Promise.all([
    companies.length ? q<{ id: number; name: string }>(sql`SELECT c.id, c.name FROM companies c WHERE c.workspace_id = ${ctx.workspaceId} AND c.id = ANY(${companies}) AND ${scopeWhere(ctx, 'company', 'view', 'c')}`) : [],
    contacts.length ? q<{ id: number; name: string }>(sql`SELECT c.id, trim(concat_ws(' ', c.first_name, c.last_name)) AS name FROM contacts c WHERE c.workspace_id = ${ctx.workspaceId} AND c.id = ANY(${contacts}) AND ${scopeWhere(ctx, 'contact', 'view', 'c')}`) : [],
  ]);
  const names = { company: Object.fromEntries(a.map((r) => [r.id, r.name])), contact: Object.fromEntries(b.map((r) => [r.id, r.name])) };
  return events.map((e) => (idsIn([e], [...COMPANY, ...CONTACT]).length ? { ...e, names } : e));
}
