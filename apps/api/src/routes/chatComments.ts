/** Comments between colleagues inside an Inbox conversation. Customers never see them (see migration 0048). */
import type { FastifyInstance } from 'fastify';
import { conversationCommentSchema } from '@crm/shared';
import { pool, q, q1, sql, tx, type Db } from '../db/index.ts';
import type { Ctx } from '../lib/context.ts';
import { AppError, forbidden, notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { requireAny } from '../lib/permissions.ts';
import { parse } from '../lib/validate.ts';
import { notifyInbox } from '../inbox/events.ts';
import { preview } from '../inbox/store.ts';
import { loadConversation } from './inbox.ts';

type IdParams = { Params: { id: string } };

/** The names of the colleagues a comment asks to look at it, as JSON (alias cc = conversation_comments). */
export const notifiedNames = sql`(SELECT coalesce(json_agg(u.name ORDER BY u.name), '[]'::json) FROM users u WHERE u.id = ANY(cc.notified_ids)) AS notified_names`;

/** Everyone who may open a conversation with this assignee: canOnConversation(…, 'view', …) for the whole workspace at once. */
export function conversationViewers(workspaceId: number, assigneeId: number | null, db: Db = pool): Promise<{ id: number; name: string }[]> {
  return q(sql`SELECT u.id, u.name FROM memberships ms JOIN users u ON u.id = ms.user_id AND u.is_active JOIN roles r ON r.id = ms.role_id
      LEFT JOIN role_grants g ON g.role_id = r.id AND g.entity = 'conversation' AND g.action = 'view'
    WHERE ms.workspace_id = ${workspaceId} AND ms.status = 'active' AND (r.is_admin OR g.scope = 'all'
      OR g.scope IN ('team', 'own') AND (${assigneeId}::bigint IS NULL OR u.id = ${assigneeId}::bigint)
      OR g.scope = 'team' AND EXISTS (SELECT 1 FROM team_members a JOIN team_members b ON b.team_id = a.team_id
        JOIN teams t ON t.id = a.team_id AND t.workspace_id = ${workspaceId} WHERE a.user_id = u.id AND b.user_id = ${assigneeId}::bigint))
    ORDER BY u.name, u.id`, db);
}

/**
 * Tells the colleagues the author picked, and those it concerns anyway: the assignee and whoever commented or was asked
 * here in the last week (so an answer reaches the one who asked). The latter once until they have read it.
 */
async function notifyColleagues(db: Db, ctx: Ctx, c: { id: number; title: string; assignee_id: number | null }, body: string, picked: number[], viewers: number[]) {
  const tell = (ids: number[], what: string, once: boolean) => q(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, entity_id)
    SELECT ${ctx.workspaceId}, u, 'comment', ${`${ctx.userName} ${what} ${c.title}`}, ${preview(body)}, 'conversation', ${c.id} FROM unnest(${ids}::bigint[]) u
    ${once ? sql`WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = u AND n.kind = 'comment' AND n.entity_type = 'conversation' AND n.entity_id = ${c.id} AND n.read_at IS NULL)` : sql``}`, db);
  const recent = await q<{ id: number }>(sql`SELECT DISTINCT p.id FROM conversation_comments cc, unnest(cc.notified_ids || cc.author_id) AS p(id)
    WHERE cc.conversation_id = ${c.id} AND cc.deleted_at IS NULL AND cc.created_at > now() - interval '7 days' AND p.id IS NOT NULL`, db);
  const others = new Set([c.assignee_id, ...recent.map((r) => r.id)].map(Number));
  await tell(picked, 'asks you to look at the chat with', false);
  await tell(viewers.filter((v) => others.has(v) && v !== ctx.userId && !picked.includes(v)), 'commented on the chat with', true);
}

export async function chatCommentRoutes(app: FastifyInstance) {
  /** Who can be asked to look at a comment: the colleagues who may open this conversation. */
  app.get<IdParams>('/inbox/conversations/:id/colleagues', async (req) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'conversation', 'view');
    const c = await loadConversation(pool, ctx, Number(req.params.id), 'view');
    return { data: (await conversationViewers(ctx.workspaceId, c.assignee_id)).filter((u) => u.id !== ctx.userId) };
  });

  /**
   * Adds a comment. Like a note, everyone who may read the conversation may write one, also when it is closed or its
   * channel is off. It changes nothing for the customer or in the Inbox list: no reply, not taken, not reopened.
   */
  app.post<IdParams>('/inbox/conversations/:id/comments', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'conversation', 'view');
    const body = parse(conversationCommentSchema, req.body);
    const out = await tx(async (db) => {
      const c = await loadConversation(db, ctx, Number(req.params.id), 'view', true);
      const viewers = (await conversationViewers(ctx.workspaceId, c.assignee_id, db)).map((u) => u.id);
      const picked = [...new Set(body.notify)].filter((id) => id !== ctx.userId);
      if (picked.some((id) => !viewers.includes(id))) throw new AppError(422, 'CANNOT_OPEN', 'One of the people you picked can’t open this conversation. Pick someone else, or assign it to them first.');
      const row = await q1<{ id: number }>(sql`INSERT INTO conversation_comments (workspace_id, conversation_id, author_id, body, notified_ids, after_position, after_id)
        SELECT ${ctx.workspaceId}, ${c.id}, ${ctx.userId}, ${body.body}, ${picked}::bigint[], coalesce(max(l.position), 0), coalesce(max(l.id), 0)
        FROM (SELECT m.position, m.id FROM messages m WHERE m.conversation_id = ${c.id} ORDER BY m.position DESC, m.id DESC LIMIT 1) l RETURNING id`, db);
      await notifyColleagues(db, ctx, c, body.body, picked, viewers);
      await notifyInbox(db, c.id, true);
      return row!;
    });
    return reply.code(201).send(out);
  });

  /** Deletes a comment (its author or an admin), with the notifications that quote it. */
  app.delete<{ Params: { id: string; commentId: string } }>('/inbox/conversations/:id/comments/:commentId', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'conversation', 'view');
    await tx(async (db) => {
      const c = await loadConversation(db, ctx, Number(req.params.id), 'view', true);
      const row = await q1<{ id: number; author_id: number | null; body: string }>(sql`SELECT id, author_id, body FROM conversation_comments
        WHERE id = ${Number(req.params.commentId) || 0} AND conversation_id = ${c.id} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`, db);
      if (!row) throw notFound('Comment');
      if (row.author_id !== ctx.userId && !ctx.isAdmin) throw forbidden('Only the author can delete this comment');
      await q(sql`UPDATE conversation_comments SET deleted_at = now() WHERE id = ${row.id}`, db);
      await q(sql`DELETE FROM notifications WHERE workspace_id = ${ctx.workspaceId} AND kind = 'comment' AND entity_type = 'conversation' AND entity_id = ${c.id} AND body = ${preview(row.body)}`, db);
      await notifyInbox(db, c.id, true);
    });
    return reply.code(204).send();
  });
}
