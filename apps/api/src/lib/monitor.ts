/**
 * Watches over the server itself and tells people when something needs them:
 *   - the background worker (reminders, automation, sending messages and emails) hangs, or falls behind;
 *   - the disk is almost full, emails don't go out, many unexpected errors → the admins of the first workspace;
 *   - a channel lost its connection (e.g. an expired token) → the admins of its workspace;
 *   - backups (lib/backups.ts).
 * It runs next to the worker and not in it, because a worker that hangs can't tell anyone. That the whole server is down
 * can only be noticed from outside: GET /api/v1/health, see "Monitoring" in docs/DEPLOY.md.
 */
import { statfs } from 'node:fs/promises';
import { config } from '../config.ts';
import { pool } from '../db/pool.ts';
import { q, q1, sql, tx, type Db } from '../db/index.ts';
import { serverOwner, serverOwnerReason, tellAdmins } from './adminAlerts.ts';
import { warnAboutBackups } from './backups.ts';

const MIN = 60_000, HOUR = 60 * MIN, GB = 1_000_000_000;
/** Without a sign of life for this long the worker counts as stuck. One step takes a minute or so at most. */
const STUCK_MIN = 10;
/** Then nothing helps but a restart: Docker or systemd starts the process again. */
const RESTART_MIN = 20;
/** Work that should have been done this long ago. */
const BEHIND_MIN = 30;
const MANY_ERRORS = 20;

// ───────────────────────── Signs of life ─────────────────────────

/** What the worker of this process is doing. Null when it runs in another process. */
let doing: { step: string; since: number } | null = null;
let written = 0;

/** The worker calls this before every step and every job. */
export function beat(step: string): void {
  const now = Date.now();
  doing = { step, since: now };
  if (Math.abs(now - written) < 20_000) return; // abs: the clock can be set back
  written = now;
  q(sql`INSERT INTO server_heartbeats (key, at) VALUES ('worker', now()) ON CONFLICT (key) DO UPDATE SET at = now()`).catch(() => { written = 0; });
}

/** Whether the worker works, for GET /health. After a start it gets time to show itself. */
export async function workerAlive(now = new Date(), upSeconds = process.uptime()): Promise<boolean> {
  if (upSeconds < STUCK_MIN * 60) return true;
  const row = await q1<{ at: Date }>(sql`SELECT at FROM server_heartbeats WHERE key = 'worker'`);
  return row !== undefined && now.getTime() - row.at.getTime() < STUCK_MIN * MIN;
}

// ───────────────────────── Unexpected errors ─────────────────────────

let recent: number[] = [];
/** Notes where an unexpected error happened. Never throws; at most 30 a minute, a broken database makes many. */
export function recordError(place: string, reference: string): void {
  const now = Date.now();
  recent = recent.filter((t) => now - t < MIN);
  if (recent.length >= 30) return;
  recent.push(now);
  q(sql`INSERT INTO server_errors (place, reference) VALUES (${place.slice(0, 200)}, ${reference})`).catch(() => { /* it is in the log */ });
}

// ───────────────────────── How is the server? ─────────────────────────

export interface Problem { key: 'worker' | 'behind' | 'disk' | 'email' | 'errors'; title: string; text: string }
export interface ServerState {
  workerAt: Date | null;
  disk: { free: number; total: number } | null;
  errors: { day: number; last: { at: Date; place: string; reference: string }[] };
  problems: Problem[];
}
export type Disk = { free: number; total: number } | null;

/** The disk with the attachments; with Docker, the database and the logs are normally on the same one. */
export async function diskSpace(dir = config.files.dir): Promise<Disk> {
  const s = await statfs(dir).catch(() => null);
  return s && { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
}
const gb = (n: number) => `${(n / GB).toFixed(1)} GB`;

export async function serverState(now = new Date(), disk?: Disk, db: Db = pool): Promise<ServerState> {
  const space = disk === undefined ? await diskSpace() : disk;
  const worker = await q1<{ at: Date }>(sql`SELECT at FROM server_heartbeats WHERE key = 'worker'`, db);
  const jobs = (await q1<{ behind: number; oldest: Date | null }>(sql`SELECT count(*)::int AS behind, min(run_at) AS oldest FROM jobs
    WHERE status = 'pending' AND run_at < ${new Date(now.getTime() - BEHIND_MIN * MIN)}`, db))!;
  // Emails fail when nothing went out since the last three failures.
  const mail = (await q1<{ failed: number; error: string | null }>(sql`SELECT count(*)::int AS failed, (array_agg(last_error ORDER BY id DESC))[1] AS error FROM jobs
    WHERE type = 'email.send' AND status = 'failed' AND run_at > ${new Date(now.getTime() - 24 * HOUR)}
      AND id > coalesce((SELECT max(id) FROM jobs WHERE type = 'email.send' AND status = 'done'), 0)`, db))!;
  const errors = (await q1<{ day: number; hour: number }>(sql`SELECT count(*)::int AS day, count(*) FILTER (WHERE at > ${new Date(now.getTime() - HOUR)})::int AS hour
    FROM server_errors WHERE at > ${new Date(now.getTime() - 24 * HOUR)}`, db))!;
  const last = await q<{ at: Date; place: string; reference: string }>(sql`SELECT at, place, reference FROM server_errors WHERE at > ${new Date(now.getTime() - 24 * HOUR)} ORDER BY id DESC LIMIT 5`, db);

  const problems: Problem[] = [];
  if (worker && now.getTime() - worker.at.getTime() > STUCK_MIN * MIN) {
    problems.push({ key: 'worker', title: 'Background work has stopped', text: 'Reminders, automation, chat replies and emails wait until it runs again. Restart the CRM on the server.' });
  } else if (jobs.behind > 0) {
    problems.push({ key: 'behind', title: 'Background work is behind', text: `${jobs.behind} ${jobs.behind === 1 ? 'task has' : 'tasks have'} been waiting for more than ${BEHIND_MIN} minutes (chat replies, emails, automation). The server’s log says why.` });
  }
  if (space && (space.free < GB || (space.free < space.total / 10 && space.free < 10 * GB))) {
    problems.push({ key: 'disk', title: 'The server’s disk is almost full', text: `${gb(space.free)} of ${gb(space.total)} is left. When it is full, the CRM stops working. Free some space or get a bigger disk.` });
  }
  if (mail.failed >= 3) {
    problems.push({ key: 'email', title: 'Emails are not going out', text: `The last ${mail.failed} emails could not be sent. The mail server said: ${mail.error ?? 'nothing'}` });
  }
  if (errors.hour >= MANY_ERRORS) {
    problems.push({ key: 'errors', title: 'The CRM has many errors', text: `${errors.hour} unexpected errors in the last hour, the last one at “${last[0].place}”. The server’s log says more.` });
  }
  return { workerAt: worker?.at ?? null, disk: space, errors: { day: errors.day, last }, problems };
}

// ───────────────────────── Telling people ─────────────────────────

/** Tells the admins of the first workspace, once a day for as long as there is a problem. */
export async function warnAboutServer(now = new Date(), disk?: Disk): Promise<number> {
  return tx(async (db) => {
    const { problems } = await serverState(now, disk, db);
    const owner = problems.length ? await serverOwner(db) : null;
    if (!owner) return 0;
    return tellAdmins({
      workspace: owner, kind: 'server', title: problems.length === 1 ? problems[0].title : `${problems[0].title}, and ${problems.length - 1} more`,
      lines: [...problems.map((p) => (problems.length === 1 ? p.text : `${p.title}. ${p.text}`)), 'What to do: see “Monitoring” in docs/DEPLOY.md, or ask whoever runs the server.'],
      link: { entityType: 'settings', path: '/settings/workspace' }, reason: serverOwnerReason(owner.name), since: new Date(now.getTime() - 24 * HOUR), now,
    }, db);
  });
}

/** Tells a workspace's admins that a channel lost its connection: once a day, at most three times a month. */
export async function warnAboutChannels(now = new Date()): Promise<number> {
  const broken = await q<{ id: number; name: string; last_error: string | null; workspace_id: number; workspace: string }>(sql`SELECT c.id, c.name, c.last_error, c.workspace_id, w.name AS workspace
    FROM channels c JOIN workspaces w ON w.id = c.workspace_id WHERE c.status = 'error' ORDER BY c.id`);
  let told = 0;
  for (const c of broken) {
    told += await tx(async (db) => {
      await q(sql`SELECT 1 FROM channels WHERE id = ${c.id} FOR UPDATE`, db);
      const before = (await q1<{ n: number }>(sql`SELECT count(DISTINCT created_at)::int AS n FROM notifications WHERE workspace_id = ${c.workspace_id} AND kind = 'channel' AND entity_id = ${c.id}
        AND created_at > ${new Date(now.getTime() - 30 * 24 * HOUR)}`, db))!.n;
      if (before >= 3) return 0;
      return tellAdmins({
        workspace: { id: c.workspace_id, name: c.workspace }, kind: 'channel', title: `“${c.name}” is disconnected`,
        lines: [...(c.last_error ? [c.last_error] : []), 'Until it is connected again, new messages from customers don’t arrive in the Inbox and replies can’t be sent. If you no longer use this channel, turn it off.'],
        link: { entityType: 'channel', entityId: c.id, path: '/settings/channels' }, reason: `You get this because you are an admin of ${c.workspace}.`,
        since: new Date(now.getTime() - 24 * HOUR), now,
      }, db);
    });
  }
  return told;
}

/** Runs the checks every 5 minutes, each on its own. Returns a function that stops it. */
export function startMonitor(log: { info: (m: string) => void; error: (e: unknown, m: string) => void; fatal: (m: string) => void }, exit: () => void = () => process.exit(1)): () => void {
  const started = Date.now();
  let busy = false;
  const check = async () => {
    // Has to work without the database: that may be what the worker is waiting for.
    if (doing && Date.now() - doing.since > RESTART_MIN * MIN) {
      log.fatal(`The background worker has been stuck at "${doing.step}" for ${RESTART_MIN} minutes: restarting`);
      recordError(`worker: ${doing.step} (stuck, restarted)`, '-');
      setTimeout(exit, 2000);
      return;
    }
    if (busy) return;
    busy = true;
    const checks: [string, () => Promise<number>][] = [['channels', warnAboutChannels], ['server', warnAboutServer]];
    // On a new or restored server a backup is made first.
    if (Date.now() - started > 30 * MIN) checks.push(['backups', warnAboutBackups]);
    for (const [name, run] of checks) {
      try { const n = await run(); if (n) log.info(`monitor: told ${n} admin(s) about ${name}`); } catch (e) { log.error(e, `monitor: ${name}`); }
    }
    busy = false;
  };
  const timer = setInterval(() => { void check(); }, 5 * MIN);
  timer.unref();
  return () => clearInterval(timer);
}
