/**
 * What deploy/smoke.sh asks the CRM after a deployment, in its container: node apps/api/src/checkServer.ts
 * Only reads. Prints a line for each check: ok, warn or bad, a tab, and what a person should know or do.
 */
import { constants } from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { config } from './config.ts';
import { q, q1, sql } from './db/index.ts';
import { pool } from './db/pool.ts';
import { backupState } from './lib/backups.ts';
import { mailStatus } from './lib/mailer.ts';
import { serverState } from './lib/monitor.ts';

export type Finding = ['ok' | 'warn' | 'bad', string];

/** With `patience` (in ms) background work gets that long to show itself: right after a start it needs a second or two. */
export async function checkServer(now = new Date(), patience = 0): Promise<Finding[]> {
  const out: Finding[] = [];
  const say = (level: Finding[0], text: string) => { out.push([level, text.replace(/\s+/g, ' ')]); };

  const mine = new Set((await readdir(new URL('./db/migrations/', import.meta.url))).filter((f) => f.endsWith('.sql')));
  const applied = (await q<{ name: string }>(sql`SELECT name FROM _migrations ORDER BY name`)).map((r) => r.name);
  const newer = applied.filter((n) => !mine.has(n)), missing = [...mine].filter((n) => !applied.includes(n));
  if (newer.length) say('bad', `The database was changed by a newer version (${newer.at(-1)}). Put that version back, or restore the backup from before it.`);
  else if (missing.length) say('bad', `The database lacks ${missing.length} migrations of this version, first ${missing.sort()[0]}. The log says why.`);
  else say('ok', `Database up to date (${applied.at(-1)})`);

  let s = await serverState(now);
  for (const end = Date.now() + patience; (!s.workerAt || s.problems.some((p) => p.key === 'worker')) && Date.now() < end;) {
    await sleep(500);
    s = await serverState(now);
  }
  if (!s.workerAt) say('bad', 'Background work has not started: no reminders, emails or automation');
  for (const p of s.problems) say(p.key === 'worker' || p.key === 'disk' ? 'bad' : 'warn', `${p.title}. ${p.text}`);
  if (s.workerAt && !s.problems.some((p) => p.key === 'worker')) say('ok', 'Background work runs');
  const error = s.errors.last.find((e) => now.getTime() - e.at.getTime() < 3_600_000);
  if (error && !s.problems.some((p) => p.key === 'errors')) say('warn', `There was an unexpected error in the last hour, at “${error.place}”. Look for ${error.reference} in the log.`);

  if (config.files.storage === 'disk') {
    const writable = await access(config.files.dir, constants.W_OK).then(() => true, () => false);
    say(writable ? 'ok' : 'bad', writable ? 'Attachments can be stored' : `The CRM may not write to ${config.files.dir}: attachments can't be stored`);
  }

  const b = await backupState(now);
  if (b.status === 'ok') say('ok', `Last backup ${b.last!.name}, checked by restoring it`);
  else if (b.status === 'waiting') say('warn', 'No backup yet. The first one is made a few minutes after the first start; run this again later.');
  else if (b.status === 'off') say('warn', 'Automatic backups are turned off (BACKUPS=off)');
  else if (b.status === 'missing') say('warn', `${b.last!.missing_files} attachments the database knows are not on the disk`);
  else if (b.status === 'not_copied') say('warn', `The newest backup in cloud storage is more than a day old. ${b.copy?.error ?? ''}`);
  else say('bad', `${b.status === 'late' ? 'No good backup for more than a day' : 'The last backup failed'}. ${b.error ?? 'Look at the log of “backup”.'}`);
  if (b.status !== 'off' && !b.copy) say('warn', 'Backups are only on this server. Set up the copy in cloud storage, or copy them yourself.');

  if (!config.secretsKey) say('bad', 'SECRETS_KEY is not set: Telegram and Meta channels can’t be connected');
  if (!mailStatus().delivers) say('warn', 'Email is not set up (SMTP_HOST): invitations, reminders and invoices are not sent');
  const broken = await q<{ name: string }>(sql`SELECT name FROM channels WHERE status = 'error' ORDER BY id`);
  if (broken.length) say('warn', `Channels without a connection: ${broken.map((c) => c.name).join(', ')}`);

  const claimed = await q1(sql`SELECT 1 FROM workspaces LIMIT 1`);
  if (config.signup === 'open') say('warn', 'Anyone can create a workspace here (SIGNUP=open)');
  else if (config.signup === 'first' && !claimed) say('warn', 'Nobody has signed up yet. Do it now: whoever opens the sign-up page first becomes the admin.');
  else say('ok', 'Sign-up is closed: people join by invitation');
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    for (const [level, text] of await checkServer(new Date(), 15_000)) console.log(`${level}\t${text}`);
  } finally { await pool.end(); }
}
