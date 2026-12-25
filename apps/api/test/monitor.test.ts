/** Watching over the server: signs of life, unexpected errors, what the log may hold, and who is told about what. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { startWorker, STEPS, type WorkerLog } from '../src/automation/engine.ts';
import { pool } from '../src/db/pool.ts';
import { beat, serverState, startMonitor, warnAboutChannels, warnAboutServer, workerAlive } from '../src/lib/monitor.ts';
import { safeUrl } from '../src/lib/safeUrl.ts';
import { getApp, signup, type Client } from './helpers.ts';

const MIN = 60_000, HOUR = 60 * MIN, GB = 1_000_000_000;
const plenty = { free: 50 * GB, total: 100 * GB };
let c: Client, first: number, user: number;

beforeAll(async () => {
  c = (await signup()).c;
  // Test files share a database: become an admin of the server's first workspace, whoever made it.
  user = (await c.get('/auth/me')).body.user.id;
  first = (await pool.query('SELECT min(id) AS id FROM workspaces')).rows[0].id;
  await pool.query('INSERT INTO memberships (workspace_id, user_id, role_id) SELECT $1, $2, min(id) FROM roles WHERE workspace_id = $1 AND is_admin ON CONFLICT DO NOTHING', [first, user]);
  await pool.query('UPDATE sessions SET workspace_id = $1 WHERE user_id = $2', [first, user]);
});
beforeEach(async () => { await pool.query(`DELETE FROM server_errors; DELETE FROM server_heartbeats; DELETE FROM jobs; DELETE FROM notifications WHERE kind IN ('server', 'channel')`); });
afterAll(async () => { await pool.query('DELETE FROM jobs'); await (await getApp()).close(); await pool.end(); });

const notices = async (kind: string, u = user) => (await pool.query('SELECT title, body, entity_type, entity_id FROM notifications WHERE kind = $1 AND user_id = $2 ORDER BY id', [kind, u])).rows;
const heartbeat = (at: Date) => pool.query(`INSERT INTO server_heartbeats (key, at) VALUES ('worker', $1) ON CONFLICT (key) DO UPDATE SET at = $1`, [at]);
const quiet = () => { const said: string[] = []; const log: WorkerLog = { info: (m) => { said.push(m); }, error: (_e, m) => { said.push(m); } }; return { said, log }; };
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => { setTimeout(r, 100); }); expect(ok()).toBe(true); };

describe('the background worker', () => {
  it('keeps doing the other steps when one fails, and notes the error', async () => {
    let good = 0, bad = 0; const { said, log } = quiet();
    const stop = startWorker(log, [
      { name: 'broken', every: 0, run: async () => { bad++; throw new Error('boom'); } },
      { name: 'fine', every: 0, run: async () => { good++; } },
    ]);
    await until(() => good >= 3);
    await stop();
    expect(bad).toBe(1); // tried again after a pause
    expect(said).toEqual([expect.stringMatching(/^worker: broken failed \([0-9a-f]{8}\)$/)]);
    expect((await pool.query('SELECT place FROM server_errors')).rows).toEqual([{ place: 'worker: broken' }]);
    expect((await pool.query('SELECT key FROM server_heartbeats')).rows).toEqual([{ key: 'worker' }]);
  });

  it('finishes the step it is in before it stops', async () => {
    let started = false, finished = false, next = false;
    const stop = startWorker(quiet().log, [
      { name: 'slow', every: 0, run: async () => { started = true; await new Promise((r) => { setTimeout(r, 700); }); finished = true; } },
      { name: 'next', every: 0, run: async () => { next = true; } },
    ]);
    await until(() => started);
    await stop();
    expect({ finished, next }).toEqual({ finished: true, next: false });
  });

  it('puts jobs it has not begun back in the queue when it stops', async () => {
    await pool.query(`INSERT INTO jobs (type, payload) SELECT 'email.send', '{}' FROM generate_series(1, 3)`);
    const jobs = STEPS.find((s) => s.name === 'jobs')!;
    const stop = startWorker(quiet().log, [{ name: 'wait', every: 0, run: async () => { void stop(); } }]);
    await until(() => true); await stop();
    await jobs.run(() => {});
    expect((await pool.query('SELECT status, attempts FROM jobs')).rows).toEqual(Array(3).fill({ status: 'pending', attempts: 0 }));
    const again = startWorker(quiet().log, []); await again(); // back to normal for the other tests
  });

  it('makes the process start again when one step hangs for 20 minutes, even when the database doesn’t answer', () => {
    const never = vi.spyOn(pool, 'query').mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'Date'] });
    const fatal: string[] = []; let exits = 0;
    const stop = startMonitor({ info: () => {}, error: () => {}, fatal: (m) => { fatal.push(m); } }, () => { exits++; });
    try {
      beat('broadcasts');
      vi.advanceTimersByTime(19 * MIN); beat('jobs'); vi.advanceTimersByTime(19 * MIN);
      expect(exits).toBe(0);
      vi.advanceTimersByTime(7 * MIN);
      expect(exits).toBe(1);
      expect(fatal[0]).toContain('stuck at "jobs"');
      expect(never).toHaveBeenCalled();
    } finally { stop(); vi.useRealTimers(); never.mockRestore(); }
  });

  it('counts as alive when it showed itself in the last 10 minutes, or the server has just started', async () => {
    const now = new Date();
    expect(await workerAlive(now, 60)).toBe(true);
    expect(await workerAlive(now, 3600)).toBe(false);
    await heartbeat(new Date(now.getTime() - 9 * MIN));
    expect(await workerAlive(now, 3600)).toBe(true);
    await heartbeat(new Date(now.getTime() - 11 * MIN));
    expect(await workerAlive(now, 3600)).toBe(false);
  });
});

describe('what goes to the log', () => {
  it('leaves out secrets in links and what people search for', () => {
    expect(safeUrl('/api/v1/auth/reset/Zk3-9aBcDeFgHiJkLmNoP')).toBe('/api/v1/auth/reset/…');
    expect(safeUrl('/api/v1/contacts?q=Sok%20Dara&page=2')).toBe('/api/v1/contacts?q=…&page=…');
    expect(safeUrl('/api/v1/deals/123/activities')).toBe('/api/v1/deals/123/activities');
    expect(safeUrl('/assets/WorkspaceSettings-Bx12_yZ9.js')).toBe('/assets/WorkspaceSettings-Bx12_yZ9.js');
  });

  it('also in the running server, and gives people a code that is in the log', async () => {
    const lines: string[] = [];
    const app = await buildApp({ logger: true, logStream: { write: (l) => { lines.push(l); } } });
    app.get('/api/v1/public/test-error/:id', async () => { throw new Error('secret detail'); });
    await app.inject({ url: '/api/v1/auth/reset/SECRETTOKEN1234567890' });
    await app.inject({ url: '/invite/SECRETTOKEN1234567890?name=Dara' });
    await app.inject({ url: '/api/v1/health' });
    const res = await app.inject({ url: '/api/v1/public/test-error/7' });
    await app.close();
    const log = lines.join('');
    expect(log).toContain('/api/v1/auth/reset/…');
    expect(log).not.toMatch(/SECRETTOKEN|Dara|health/);
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret detail');
    const code = /code: ([0-9a-f]{8})/.exec(res.json().error.message)![1];
    expect(lines.some((l) => l.includes(code) && l.includes('secret detail'))).toBe(true);
    await expect.poll(async () => (await pool.query('SELECT place, reference FROM server_errors')).rows).toEqual([{ place: 'GET /api/v1/public/test-error/:id', reference: code }]);
  });
});

describe('telling the admins of the first workspace', () => {
  const now = new Date();
  const keys = async (disk = plenty) => (await serverState(now, disk)).problems.map((p) => p.key);

  it('says nothing while all is well', async () => {
    await heartbeat(now);
    await pool.query(`INSERT INTO jobs (type, run_at) VALUES ('email.send', now() - interval '5 minutes'), ('automation.run', now() + interval '3 days')`);
    expect(await keys()).toEqual([]);
    expect(await warnAboutServer(now, plenty)).toBe(0);
  });

  it('notices a stopped worker, work that waits, a full disk, emails that fail and many errors', async () => {
    await heartbeat(new Date(now.getTime() - 11 * MIN));
    expect(await keys()).toEqual(['worker']);
    await heartbeat(now);
    await pool.query(`INSERT INTO jobs (type, run_at) VALUES ('inbox.send', now() - interval '31 minutes')`);
    expect(await keys()).toEqual(['behind']);
    await pool.query('DELETE FROM jobs');
    expect(await keys({ free: 0.9 * GB, total: 20 * GB })).toEqual(['disk']);
    expect(await keys({ free: 9 * GB, total: 100 * GB })).toEqual(['disk']);
    expect(await keys({ free: 50 * GB, total: 1000 * GB })).toEqual([]);
    await pool.query(`INSERT INTO jobs (type, status, last_error) SELECT 'email.send', 'failed', 'Invalid login' FROM generate_series(1, 3)`);
    const s = await serverState(now, plenty);
    expect(s.problems).toEqual([{ key: 'email', title: 'Emails are not going out', text: expect.stringContaining('Invalid login') }]);
    await pool.query(`INSERT INTO jobs (type, status) VALUES ('email.send', 'done')`);
    expect(await keys()).toEqual([]);
    await pool.query(`INSERT INTO server_errors (place, reference) SELECT 'GET /api/v1/deals', g::text FROM generate_series(1, 20) g`);
    expect(await keys()).toEqual(['errors']);
  });

  it('tells them once a day, in the app and by email, and nobody else', async () => {
    const other = await signup(); const otherId = (await other.c.get('/auth/me')).body.user.id;
    const full = { free: 0.5 * GB, total: 20 * GB };
    expect(await warnAboutServer(now, full)).toBeGreaterThan(0);
    expect(await warnAboutServer(new Date(now.getTime() + HOUR), full)).toBe(0);
    expect(await notices('server')).toEqual([{ title: 'The server’s disk is almost full', body: expect.stringContaining('0.5 GB of 20.0 GB'), entity_type: 'settings', entity_id: null }]);
    expect(await notices('server', otherId)).toEqual([]);
    expect((await pool.query(`SELECT count(*)::int AS n FROM jobs WHERE type = 'email.send' AND payload->>'subject' LIKE '%disk is almost full'`)).rows[0].n).toBeGreaterThan(0);
    expect(await warnAboutServer(new Date(now.getTime() + 25 * HOUR), full)).toBeGreaterThan(0);
  });

  it('shows it to them in the settings, and to nobody else', async () => {
    await heartbeat(now); await pool.query(`INSERT INTO server_errors (place, reference) VALUES ('GET /api/v1/deals', 'abcd1234')`);
    const { body } = await c.get('/settings/server');
    expect(body).toMatchObject({ shown: true, workerAt: now.toISOString(), disk: { free: expect.any(Number) }, errors: { day: 1, last: [{ place: 'GET /api/v1/deals', reference: 'abcd1234' }] } });
    const other = await signup();
    expect((await other.c.get('/settings/server')).body).toEqual({ shown: false });
    await pool.query('UPDATE memberships SET role_id = (SELECT min(id) FROM roles WHERE workspace_id = $1 AND NOT is_admin) WHERE workspace_id = $1 AND user_id = $2', [first, user]);
    expect((await c.get('/settings/server')).status).toBe(403);
    await pool.query('UPDATE memberships SET role_id = (SELECT min(id) FROM roles WHERE workspace_id = $1 AND is_admin) WHERE workspace_id = $1 AND user_id = $2', [first, user]);
  });
});

describe('a channel that lost its connection', () => {
  it('is reported to the admins of its workspace: once a day, at most three times, and only while it is broken', async () => {
    const shop = await signup(); const me = (await shop.c.get('/auth/me')).body; const ws = me.workspace.id, uid = me.user.id;
    const id = (await pool.query(`INSERT INTO channels (workspace_id, kind, name, status, last_error, public_key) VALUES ($1, 'telegram_bot', 'Shop bot', 'error', 'Telegram no longer accepts this bot token.', 'monitor-test') RETURNING id`, [ws])).rows[0].id;
    const now = Date.now(); const at = (h: number) => new Date(now + h * HOUR);
    await warnAboutChannels(at(0)); await warnAboutChannels(at(1));
    expect(await notices('channel', uid)).toEqual([{ title: '“Shop bot” is disconnected', body: expect.stringContaining('no longer accepts this bot token'), entity_type: 'channel', entity_id: id }]);
    expect(await notices('channel')).toEqual([]); // the first workspace's admin has nothing to do with it
    for (const h of [25, 50, 75, 100]) await warnAboutChannels(at(h));
    expect(await notices('channel', uid)).toHaveLength(3);
    await pool.query(`DELETE FROM notifications WHERE kind = 'channel'`);
    await pool.query(`UPDATE channels SET status = 'active' WHERE id = $1`, [id]);
    await warnAboutChannels(at(0));
    expect(await notices('channel', uid)).toEqual([]);
    await pool.query('DELETE FROM channels WHERE id = $1', [id]);
  });
});
