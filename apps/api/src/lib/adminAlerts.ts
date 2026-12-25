import { config } from '../config.ts';
import { q, sql, type Db } from '../db/index.ts';
import { customerMail, queueMail, workspaceSender } from './mailer.ts';

export interface AdminAlert {
  workspace: { id: number; name: string };
  /** Kind of notification; the same kind (and entity) isn't sent to a person again until `since` has passed. */
  kind: 'backup' | 'server' | 'channel';
  title: string;
  lines: string[];
  /** Page to open. */
  link: { entityType: 'settings' | 'channel'; entityId?: number; path: string };
  /** Why this person gets the email. */
  reason: string;
  since: Date;
  now: Date;
}

/** Tells the active admins of a workspace, in the app and by email. Returns how many were told. */
export async function tellAdmins(a: AdminAlert, db: Db): Promise<number> {
  const entityId = a.link.entityId ?? null;
  const told = await q<{ user_id: number }>(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, entity_id, created_at)
    SELECT m.workspace_id, m.user_id, ${a.kind}, ${a.title}, ${a.lines.join(' ')}, ${a.link.entityType}, ${entityId}, ${a.now} FROM memberships m JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${a.workspace.id} AND m.status = 'active' AND u.is_active AND r.is_admin
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.workspace_id = m.workspace_id AND n.user_id = m.user_id AND n.kind = ${a.kind}
        AND n.entity_id IS NOT DISTINCT FROM ${entityId}::bigint AND n.created_at > ${a.since})
    RETURNING user_id`, db);
  if (!told.length) return 0;
  const people = await q<{ email: string }>(sql`SELECT email FROM users WHERE id = ANY(${told.map((t) => t.user_id)}::bigint[])`, db);
  const fromName = await workspaceSender(a.workspace.id, db);
  for (const p of people) {
    await queueMail({
      ...customerMail({ to: p.email, subject: a.title, lines: a.lines, button: { label: 'Open settings', url: `${config.appUrl}${a.link.path}` }, footer: a.reason }), fromName,
    }, db, { workspaceId: a.workspace.id });
  }
  return told.length;
}

/** The people who run the server: the admins of its first workspace. Locks it, so two processes don't tell them twice. */
export async function serverOwner(db: Db): Promise<{ id: number; name: string } | null> {
  return (await q<{ id: number; name: string }>(sql`SELECT id, name FROM workspaces ORDER BY id LIMIT 1 FOR UPDATE`, db))[0] ?? null;
}
export const serverOwnerReason = (name: string) => `You get this because you are an admin of ${name}, the first workspace on this server.`;
