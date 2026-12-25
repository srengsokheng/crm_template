/** How the CRM shows and warns about the server's backups. Making and restoring them: deploy/backup.test.sh. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { pool } from '../src/db/pool.ts';
import { warnAboutBackups } from '../src/lib/backups.ts';
import { getApp, signup, type Client } from './helpers.ts';

const HOUR = 3_600_000;
const T = new Date('2027-03-10T12:00:00Z'); // long after the migration that made the table
const ago = (hours: number) => new Date(T.getTime() - hours * HOUR);
let c: Client, first: number, user: number;

beforeAll(async () => {
  config.backups.expected = true;
  c = (await signup()).c;
  // Test files share a database: become an admin of the server's first workspace, whoever made it.
  user = (await c.get('/auth/me')).body.user.id;
  first = (await pool.query('SELECT min(id) AS id FROM workspaces')).rows[0].id;
  await pool.query(`INSERT INTO memberships (workspace_id, user_id, role_id) SELECT $1, $2, min(id) FROM roles WHERE workspace_id = $1 AND is_admin ON CONFLICT DO NOTHING`, [first, user]);
  await pool.query('UPDATE sessions SET workspace_id = $1 WHERE user_id = $2', [first, user]);
});
beforeEach(async () => { await pool.query('DELETE FROM server_backups'); await pool.query(`DELETE FROM notifications WHERE kind = 'backup'`); await pool.query(`DELETE FROM jobs WHERE type = 'email.send' AND workspace_id = $1`, [first]); });
afterAll(async () => { config.backups.expected = false; await (await getApp()).close(); await pool.end(); });

const good = (at: Date, missing = 0) => pool.query(`INSERT INTO server_backups (started_at, finished_at, ok, name, dump_bytes, files, missing_files, kept) VALUES ($1, $1, true, 'b', 2000000, 12, $2, 7)`, [at, missing]);
const bad = (at: Date, error = 'Not enough disk space') => pool.query('INSERT INTO server_backups (started_at, finished_at, ok, error) VALUES ($1, $1, false, $2)', [at, error]);
const copied = (at: Date) => pool.query('UPDATE server_backups SET copied_at = $1, copy_error = NULL WHERE finished_at = $1', [at]);
const notCopied = (at: Date) => pool.query(`UPDATE server_backups SET copy_error = 'The cloud storage refuses the key.' WHERE finished_at = $1`, [at]);
const notices = async (u = user) => (await pool.query(`SELECT title, body FROM notifications WHERE kind = 'backup' AND user_id = $1 ORDER BY id`, [u])).rows as { title: string; body: string }[];
const mails = async () => (await pool.query(`SELECT payload->>'subject' AS subject, payload::text AS text FROM jobs WHERE type = 'email.send' AND workspace_id = $1`, [first])).rows as { subject: string; text: string }[];

describe('warning the admins', () => {
  it('says nothing while a good backup is made every day', async () => {
    await good(ago(25)); await bad(ago(3));
    expect(await warnAboutBackups(T)).toBe(0);
    expect(await notices()).toEqual([]);
  });

  it('warns once a day, in the app and by email, when there is no good one for more than a day, and says why', async () => {
    await good(ago(27)); await bad(ago(1));
    expect(await warnAboutBackups(T)).toBeGreaterThan(0);
    expect(await warnAboutBackups(new Date(T.getTime() + HOUR))).toBe(0);
    const [n, ...more] = await notices();
    expect(more).toEqual([]);
    expect(n.title).toBe('No backup since 2027-03-09');
    expect(n.body).toContain('Not enough disk space');
    const sent = await mails();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toMatchObject({ subject: 'No backup since 2027-03-09' });
    expect(sent[0].text).toContain('/settings/workspace');
    expect(await warnAboutBackups(new Date(T.getTime() + 25 * HOUR))).toBeGreaterThan(0);
    expect(await notices()).toHaveLength(2);
    await good(new Date(T.getTime() + 49 * HOUR));
    expect(await warnAboutBackups(new Date(T.getTime() + 50 * HOUR))).toBe(0);
  });

  it('notices that backups never ran at all, but gives a new server time for the first one', async () => {
    const installed = (await pool.query(`SELECT applied_at FROM _migrations WHERE name = '0049_server_backups.sql'`)).rows[0].applied_at as Date;
    expect(await warnAboutBackups(new Date(installed.getTime() + HOUR))).toBe(0);
    expect(await warnAboutBackups(new Date(installed.getTime() + 4 * HOUR))).toBeGreaterThan(0);
    expect((await notices())[0]).toMatchObject({ title: 'No backup has been made yet', body: expect.stringContaining('not running') });
  });

  it('warns about missing attachments only when there are more than before', async () => {
    await good(ago(25), 1); await good(ago(1), 3);
    expect(await warnAboutBackups(T)).toBeGreaterThan(0);
    expect(await warnAboutBackups(new Date(T.getTime() + HOUR / 6))).toBe(0);
    expect((await notices())[0].title).toBe('Attachments missing on the server: 3');
    await good(new Date(T.getTime() + 23 * HOUR), 3);
    expect(await warnAboutBackups(new Date(T.getTime() + 24 * HOUR))).toBe(0);
  });

  it('warns when backups are no longer copied to the cloud storage, but gives the first copy time', async () => {
    config.backups.copied = true;
    try {
      await good(ago(30)); await good(ago(6));
      expect(await warnAboutBackups(T)).toBe(0);
      await notCopied(ago(6));
      expect(await warnAboutBackups(T)).toBe(0);
      await copied(ago(30));
      expect(await warnAboutBackups(T)).toBeGreaterThan(0);
      expect((await notices())[0]).toMatchObject({ title: 'Backups are no longer copied to the cloud storage', body: expect.stringContaining('refuses the key') });
      await copied(ago(6));
      expect(await warnAboutBackups(new Date(T.getTime() + HOUR))).toBe(0);
    } finally { config.backups.copied = false; }
  });

  it('also warns when no copy has ever worked, a day after the first try', async () => {
    config.backups.copied = true;
    try {
      for (const h of [27, 3]) { await good(ago(h)); await notCopied(ago(h)); }
      expect(await warnAboutBackups(T)).toBeGreaterThan(0);
      expect((await notices())[0].body).toContain('none could be copied');
    } finally { config.backups.copied = false; }
  });

  it('tells only active admins of the first workspace', async () => {
    const other = await signup(); const otherId = (await other.c.get('/auth/me')).body.user.id;
    const viewer = await signup(); const viewerId = (await viewer.c.get('/auth/me')).body.user.id;
    await pool.query('INSERT INTO memberships (workspace_id, user_id, role_id) SELECT $1, $2, min(id) FROM roles WHERE workspace_id = $1 AND NOT is_admin', [first, viewerId]);
    const left = await signup(); const leftId = (await left.c.get('/auth/me')).body.user.id;
    await pool.query(`INSERT INTO memberships (workspace_id, user_id, role_id, status) SELECT $1, $2, min(id), 'disabled' FROM roles WHERE workspace_id = $1 AND is_admin`, [first, leftId]);
    await good(ago(30));
    await warnAboutBackups(T);
    expect(await notices()).toHaveLength(1);
    for (const id of [otherId, viewerId, leftId]) expect(await notices(id)).toEqual([]);
  });

  it('is silent when backups are turned off or this is no production server', async () => {
    config.backups.expected = false;
    try { await bad(ago(1)); expect(await warnAboutBackups(T)).toBe(0); } finally { config.backups.expected = true; }
  });
});

describe('GET /settings/backups', () => {
  const now = (hours: number) => new Date(Date.now() - hours * HOUR);
  const status = async () => (await c.get('/settings/backups')).body.status;

  it('shows the last good backup and what went wrong since', async () => {
    await good(now(5));
    expect((await c.get('/settings/backups')).body).toMatchObject({ shown: true, status: 'ok', error: null, coversFiles: true, last: { name: 'b', dumpBytes: 2000000, files: 12, missingFiles: 0, kept: 7 } });
    await bad(now(1));
    expect((await c.get('/settings/backups')).body).toMatchObject({ status: 'failed', error: 'Not enough disk space', last: { name: 'b' } });
    await good(now(0), 2);
    expect(await status()).toBe('missing');
  });

  it('says when there is none for more than a day, or none yet', async () => {
    await good(now(27));
    expect(await status()).toBe('late');
    await pool.query('DELETE FROM server_backups');
    expect((await c.get('/settings/backups')).body).toMatchObject({ shown: false, status: 'waiting', last: null });
  });

  it('shows the copy in the cloud storage when one is set up', async () => {
    const [a, b] = [now(29), now(5)];
    await good(a); await good(b); await copied(a);
    expect((await c.get('/settings/backups')).body).toMatchObject({ status: 'ok', copy: null });
    config.backups.copied = true;
    try {
      await notCopied(b);
      expect((await c.get('/settings/backups')).body).toMatchObject({ status: 'not_copied', copy: { lastAt: a.toISOString(), error: 'The cloud storage refuses the key.', late: true } });
      await copied(b);
      expect((await c.get('/settings/backups')).body).toMatchObject({ status: 'ok', copy: { lastAt: b.toISOString(), error: null, late: false } });
    } finally { config.backups.copied = false; }
  });

  it('is for admins of the first workspace only', async () => {
    await good(now(1));
    const other = await signup();
    expect((await other.c.get('/settings/backups')).body).toEqual({ shown: false });
    await pool.query('UPDATE memberships SET role_id = (SELECT min(id) FROM roles WHERE workspace_id = $1 AND NOT is_admin) WHERE workspace_id = $1 AND user_id = $2', [first, user]);
    expect((await c.get('/settings/backups')).status).toBe(403);
  });
});
