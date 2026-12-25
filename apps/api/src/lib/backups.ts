/**
 * The server's backups. deploy/backup.sh makes them and notes each try in server_backups; here the CRM shows how they
 * go and warns when they fail or stop (the script can't: when it doesn't run, it can't tell anyone).
 * They are about the whole server, so only the admins of its first workspace, the people who set it up, see them.
 */
import { config } from '../config.ts';
import { pool } from '../db/pool.ts';
import { q, q1, sql, tx, type Db } from '../db/index.ts';
import { customerMail, queueMail, workspaceSender } from './mailer.ts';

/** A good backup is made every day; two hours more for a slow one, or a second try after a failure. */
const LATE_HOURS = 26;
/** The first backup is made minutes after the first start. */
const FIRST_HOURS = 3;

type GoodBackup = { name: string; finished_at: Date; dump_bytes: number; files: number; missing_files: number; kept: number };
export interface BackupState {
  /** off: turned off, or not a production server. waiting: the first one is still to come. failed: the last try, but there is a recent good one. */
  status: 'ok' | 'waiting' | 'failed' | 'late' | 'missing' | 'off';
  last: GoodBackup | null;
  error: string | null;
}

export async function isFirstWorkspace(workspaceId: number, db: Db = pool): Promise<boolean> {
  return (await q1<{ first: boolean }>(sql`SELECT min(id) = ${workspaceId} AS first FROM workspaces`, db))!.first;
}

export async function backupState(now = new Date(), db: Db = pool): Promise<BackupState> {
  const last = await q1<GoodBackup>(sql`SELECT name, finished_at, dump_bytes, files, missing_files, kept FROM server_backups WHERE ok ORDER BY finished_at DESC, id DESC LIMIT 1`, db) ?? null;
  const attempt = await q1<{ ok: boolean; error: string | null }>(sql`SELECT ok, error FROM server_backups ORDER BY finished_at DESC, id DESC LIMIT 1`, db);
  const error = attempt && !attempt.ok ? attempt.error : null;
  const hours = (d: Date) => (now.getTime() - d.getTime()) / 3_600_000;
  const state = (status: BackupState['status']): BackupState => ({ status, last, error });
  if (!config.backups.expected) return state('off');
  if (last && hours(last.finished_at) <= LATE_HOURS) return state(error !== null ? 'failed' : last.missing_files > 0 ? 'missing' : 'ok');
  const since = last ?? await q1<{ finished_at: Date }>(sql`SELECT applied_at AS finished_at FROM _migrations WHERE name = '0049_server_backups.sql'`, db);
  return state(!last && since && hours(since.finished_at) <= FIRST_HOURS ? 'waiting' : 'late');
}

/** Worker: tells the admins of the first workspace, in the app and by email, once a day for as long as it lasts. */
export async function warnAboutBackups(now = new Date()): Promise<number> {
  return tx(async (db) => {
    const { status, last, error } = await backupState(now, db);
    let title: string, lines: string[], since: Date;
    if (status === 'late') {
      title = last ? `No backup since ${last.finished_at.toISOString().slice(0, 10)}` : 'No backup has been made yet';
      lines = [last ? 'The CRM’s daily backup has stopped working. If the server breaks now, everything entered since then is lost.' : 'The CRM’s daily backup has not worked yet. If the server breaks now, everything is lost.',
        error ? `The last try ended with: ${error}` : 'There was no try either: the backup service on the server is probably not running.'];
      since = new Date(now.getTime() - 24 * 3_600_000);
    } else if (status === 'missing') {
      // Only when it gets worse: some may be gone for good.
      const before = await q1<{ missing_files: number }>(sql`SELECT missing_files FROM server_backups WHERE ok AND finished_at < ${last!.finished_at} ORDER BY finished_at DESC, id DESC LIMIT 1`, db);
      if (last!.missing_files <= (before?.missing_files ?? 0)) return 0;
      title = `Attachments missing on the server: ${last!.missing_files}`;
      lines = ['The CRM refers to attachments that are no longer on the server’s disk. The backup may still have them.'];
      since = last!.finished_at;
    } else return 0;
    const first = await q1<{ id: number; name: string }>(sql`SELECT id, name FROM workspaces ORDER BY id LIMIT 1 FOR UPDATE`, db);
    if (!first) return 0;
    lines.push('What to do: see “Backups” in docs/DEPLOY.md, or ask whoever runs the server.');
    const told = await q<{ user_id: number }>(sql`INSERT INTO notifications (workspace_id, user_id, kind, title, body, entity_type, created_at)
      SELECT m.workspace_id, m.user_id, 'backup', ${title}, ${lines.join(' ')}, 'settings', ${now} FROM memberships m JOIN roles r ON r.id = m.role_id JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${first.id} AND m.status = 'active' AND u.is_active AND r.is_admin
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.workspace_id = m.workspace_id AND n.user_id = m.user_id AND n.kind = 'backup' AND n.created_at > ${since})
      RETURNING user_id`, db);
    const people = await q<{ email: string }>(sql`SELECT email FROM users WHERE id = ANY(${told.map((t) => t.user_id)}::bigint[])`, db);
    const fromName = await workspaceSender(first.id, db);
    for (const p of people) {
      await queueMail({
        ...customerMail({ to: p.email, subject: title, lines, button: { label: 'Open settings', url: `${config.appUrl}/settings/workspace` },
          footer: `You get this because you are an admin of ${first.name}, the first workspace on this server.` }), fromName,
      }, db, { workspaceId: first.id });
    }
    return told.length;
  });
}
