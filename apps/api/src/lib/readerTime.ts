import { sql } from '../db/index.ts';
import type { Ctx } from './context.ts';

/** SQL: the reader's time zone (their own, else the workspace's), which decides where a day starts and ends. */
export const readerTimeZone = (ctx: Ctx) => sql`(SELECT coalesce((SELECT timezone FROM users WHERE id = ${ctx.userId}), timezone) FROM workspaces WHERE id = ${ctx.workspaceId})`;
