import { setTimeout } from 'node:timers/promises';
/** What deploy/smoke.sh is told by the CRM itself after a deployment; the script is tested by deploy/smoke.test.sh. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkServer } from '../src/checkServer.ts';
import { config } from '../src/config.ts';
import { pool } from '../src/db/pool.ts';
import { getApp, signup } from './helpers.ts';

const said = async (level: string) => (await checkServer()).filter(([l]) => l === level).map(([, text]) => text).join('\n');
const backup = (ok: boolean, hoursAgo = 1) => pool.query(`INSERT INTO server_backups (started_at, finished_at, ok, name, error) SELECT t, t, $1, $2, $3 FROM (SELECT now() - make_interval(mins => $4) AS t) x`,
  [ok, ok ? '2026-01-02_0200' : null, ok ? null : 'No space left', hoursAgo * 60]);

const before = structuredClone({ backups: config.backups, signup: config.signup, secretsKey: config.secretsKey, dir: config.files.dir });
beforeAll(async () => { await signup(); }); // before sign-up closes below
beforeEach(async () => {
  Object.assign(config, { backups: { expected: true, copied: false }, signup: 'first', secretsKey: 'x' });
  await pool.query(`DELETE FROM server_backups; DELETE FROM server_errors; DELETE FROM jobs; DELETE FROM server_heartbeats; INSERT INTO server_heartbeats VALUES ('worker', now())`);
});
afterAll(async () => {
  Object.assign(config, { backups: before.backups, signup: before.signup, secretsKey: before.secretsKey }); config.files.dir = before.dir;
  await pool.query('DELETE FROM server_backups; DELETE FROM server_errors; DELETE FROM server_heartbeats');
  await (await getApp()).close(); await pool.end();
});

describe('the check after a deployment', () => {
  it('finds nothing broken on a server that works', async () => {
    await backup(true);
    expect(await said('bad')).toBe('');
    const ok = await said('ok');
    for (const t of ['Database up to date', 'Background work runs', 'Attachments can be stored', 'Last backup 2026-01-02_0200', 'Sign-up is closed']) expect(ok).toContain(t);
    expect(await said('warn')).toContain('Email is not set up');
  });

  it('tells about background work, storage, the key and errors', async () => {
    await pool.query('DELETE FROM server_heartbeats');
    await pool.query(`INSERT INTO server_errors (place, reference) VALUES ('POST /api/v1/deals', 'a1b2c3d4')`);
    config.secretsKey = ''; config.files.dir = '/does/not/exist';
    const bad = await said('bad');
    for (const t of ['Background work has not started', 'may not write to /does/not/exist', 'SECRETS_KEY is not set']) expect(bad).toContain(t);
    expect(await said('warn')).toContain('at “POST /api/v1/deals”. Look for a1b2c3d4');
    config.files.dir = before.dir;
    await pool.query(`INSERT INTO server_heartbeats VALUES ('worker', now() - interval '1 hour')`);
    expect(await said('bad')).toContain('Background work has stopped');
    expect(await said('ok')).not.toContain('Background work runs');
  });

  it('gives background work a moment to show itself after a start', async () => {
    const worker = async () => (await checkServer(new Date(), 5000)).map(([, text]) => text).filter((t) => t.startsWith('Background work'));
    for (const old of ['DELETE FROM server_heartbeats', `UPDATE server_heartbeats SET at = now() - interval '1 hour'`]) { // a new server, one that was off
      await pool.query(old);
      const [found] = await Promise.all([worker(), setTimeout(700).then(() => pool.query(`INSERT INTO server_heartbeats VALUES ('worker', now()) ON CONFLICT (key) DO UPDATE SET at = now()`))]);
      expect(found).toEqual(['Background work runs']);
    }
  });

  it('tells how the backups are', async () => {
    await backup(true, 48);
    expect(await said('bad')).toContain('No good backup for more than a day');
    await backup(true, 2); await backup(false, 1);
    expect(await said('bad')).toContain('The last backup failed. No space left');
    await pool.query('DELETE FROM server_backups WHERE NOT ok');
    expect(await said('warn')).toContain('Backups are only on this server');
    config.backups = { expected: true, copied: true };
    expect(await said('warn')).not.toContain('Backups are only on this server');
    config.backups = { expected: false, copied: false };
    expect(await said('warn')).toContain('turned off');
  });

  it('knows a database that a newer version changed', async () => {
    await pool.query(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`);
    try { expect(await said('bad')).toContain('changed by a newer version (9999_future.sql)'); } finally { await pool.query(`DELETE FROM _migrations WHERE name = '9999_future.sql'`); }
  });

  it('warns while anyone could sign up', async () => {
    config.signup = 'open';
    expect(await said('warn')).toContain('Anyone can create a workspace');
  });
});
