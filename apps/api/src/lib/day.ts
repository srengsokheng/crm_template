/**
 * Days are the shop's: "today", "overdue", an invoice's date and the days of a report follow the workspace's time zone.
 * The database and the server run in UTC, where in Phnom Penh it is still yesterday until 7 in the morning; so never use
 * `current_date`, `now()::date` or `some_time::date`. What concerns one person (My day, "Today" in Activities) follows
 * their own zone (lib/readerTime.ts).
 */
import { pool, q1, raw, sql, type Db, type Fragment } from '../db/index.ts';
import type { Ctx } from './context.ts';
import { readerTimeZone } from './readerTime.ts';

const zone = (workspaceId: number) => sql`(SELECT timezone FROM workspaces WHERE id = ${workspaceId})`;

/** SQL: today in the workspace. */
export const today = (workspaceId: number): Fragment => sql`(now() AT TIME ZONE ${zone(workspaceId)})::date`;
/** The same as text, YYYY-MM-DD. */
export const todayText = async (workspaceId: number, db: Db = pool): Promise<string> =>
  (await q1<{ day: string }>(sql`SELECT to_char(${today(workspaceId)}, 'YYYY-MM-DD') AS day`, db))!.day;

/** SQL: a moment on the workspace's clock. `moment` is a trusted expression of type timestamptz. */
export const onItsClock = (workspaceId: number, moment: string): Fragment => sql`(${raw(moment)} AT TIME ZONE ${zone(workspaceId)})`;
/** SQL condition: the moment is on `day` (YYYY-MM-DD) or later / earlier; an index on the time can be used. */
export const fromDay = (workspaceId: number, moment: string, day: string): Fragment => sql`${raw(moment)} >= (${day}::date::timestamp AT TIME ZONE ${zone(workspaceId)})`;
export const untilDay = (workspaceId: number, moment: string, day: string): Fragment => sql`${raw(moment)} < ((${day}::date + 1)::timestamp AT TIME ZONE ${zone(workspaceId)})`;
export const inDays = (workspaceId: number, moment: string, from: string, to: string): Fragment =>
  sql`(${fromDay(workspaceId, moment, from)} AND ${untilDay(workspaceId, moment, to)})`;

/** SQL: when the reader's today began, or (`days` later) another of their days. */
export const readersDay = (ctx: Ctx, days = 0): Fragment =>
  sql`((date_trunc('day', now() AT TIME ZONE ${readerTimeZone(ctx)}) + make_interval(days => ${days})) AT TIME ZONE ${readerTimeZone(ctx)})`;
