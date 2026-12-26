/**
 * Two-step sign-in: after the password, a 6-digit code from an app on the person's phone, or one of ten recovery codes.
 * Everyone turns it on for themselves (Settings → Your account); a workspace can make it compulsory (`settings.requireTwoStep`,
 * enforced in app.ts). Whoever gives a right password without a code gets
 * TWO_STEP_NEEDED and sends both again, so there is no half-signed-in state to protect.
 */
import { randomInt } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { pool, q, q1, sql, tx, type Db } from '../db/index.ts';
import { sha256 } from './auth.ts';
import { AppError, badRequest } from './errors.ts';
import { openSecret, sealSecret } from './secrets.ts';
import { limited, trustedBrowser } from './signInLimit.ts';
import { matchingStep, newSecret, setupUri } from './totp.ts';

const RECOVERY_CODES = 10;
/** Wrong codes: someone who tries them has the password already, so fewer than wrong passwords. */
const MAX_WRONG = { tries: 10, minutes: 24 * 60 };

const tidy = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');
const wrongCode = (code: string) => badRequest(/^\d*$/.test(tidy(code)) ? 'This code isn’t right. Use the newest one in your app.' : 'This recovery code isn’t right, or it was used before.', { code: 'Not right' });

export async function twoStepState(userId: number) {
  const row = await q1<{ since: Date; codesLeft: number }>(sql`SELECT t.enabled_at AS since,
      (SELECT count(*)::int FROM two_step_recovery_codes c WHERE c.user_id = t.user_id AND c.used_at IS NULL) AS "codesLeft"
    FROM two_step t WHERE t.user_id = ${userId} AND t.enabled_at IS NOT NULL`);
  return row ? { on: true, ...row } : { on: false, since: null, codesLeft: 0 };
}

/** The last thing before a sign-in with the right password: throws unless the second step is done, off or not needed here. */
export async function requireSecondStep(req: FastifyRequest, user: { id: number }, code: string | undefined) {
  if (!(await twoStepState(user.id)).on || (await trustedBrowser(req, user.id))) return;
  if (!code) throw new AppError(401, 'TWO_STEP_NEEDED', 'Enter the code from your authenticator app');
  await checkCode(req, user.id, code);
}

/** Uses up a code from the app or a recovery code. Throws when it is wrong, or after too many wrong ones. */
export async function checkCode(req: FastifyRequest, userId: number, code: string) {
  const ok = await limited(req, { what: `code:${userId}`, userId, ...MAX_WRONG },
    'Too many wrong codes. Wait a day, or reset your password and try again.', () => useCode(userId, code));
  if (!ok) throw wrongCode(code);
}

/** Unreadable when the server's SECRETS_KEY was lost, e.g. after moving to another server: recovery codes don't need it. */
function readSecret(sealed: string): string {
  try { return openSecret(sealed); }
  catch { throw new AppError(503, 'TWO_STEP_UNREADABLE', 'This server can’t check codes from the app any more, because its SECRETS_KEY changed. Use a recovery code.'); }
}

async function useCode(userId: number, given: string): Promise<boolean> {
  const code = tidy(given);
  if (/^\d{6}$/.test(code)) {
    const row = await q1<{ secret: string }>(sql`SELECT secret FROM two_step WHERE user_id = ${userId} AND enabled_at IS NOT NULL`);
    const step = row && matchingStep(readSecret(row.secret), code);
    // The same code a second time (someone looked over a shoulder) finds nothing to update.
    return !!step && !!(await q1(sql`UPDATE two_step SET last_step = ${step} WHERE user_id = ${userId} AND last_step < ${step} RETURNING 1`));
  }
  return !!(await q1(sql`UPDATE two_step_recovery_codes SET used_at = now() WHERE user_id = ${userId} AND code_hash = ${sha256(code)} AND used_at IS NULL RETURNING 1`));
}

/** A new secret, not used until a code from it is confirmed. */
export async function startTwoStep(user: { id: number; email: string }) {
  const secret = newSecret();
  const row = await q1(sql`INSERT INTO two_step (user_id, secret) VALUES (${user.id}, ${sealSecret(secret)})
    ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, created_at = now(), last_step = 0 WHERE two_step.enabled_at IS NULL RETURNING 1`);
  if (!row) throw new AppError(409, 'CONFLICT', 'Two-step sign-in is already on');
  return { secret, uri: setupUri(secret, user.email) };
}

/** Turns it on when `code` shows that the app has the secret. Returns the recovery codes, which are shown only once. */
export async function finishTwoStep(userId: number, code: string, then: (db: Db) => Promise<void>): Promise<string[]> {
  return tx(async (db) => {
    const row = await q1<{ secret: string }>(sql`SELECT secret FROM two_step WHERE user_id = ${userId} AND enabled_at IS NULL FOR UPDATE`, db);
    if (!row) throw new AppError(409, 'CONFLICT', 'Start again: scan a new QR code');
    const step = matchingStep(openSecret(row.secret), tidy(code));
    if (!step) throw wrongCode(code);
    await q(sql`UPDATE two_step SET enabled_at = now(), last_step = ${step} WHERE user_id = ${userId}`, db);
    await q(sql`UPDATE known_browsers SET trusted_until = NULL WHERE user_id = ${userId}`, db); // from an earlier time it was on
    await then(db);
    return newRecoveryCodes(userId, db);
  });
}

/** Ten new ones; the old ones stop working. */
export async function newRecoveryCodes(userId: number, db: Db): Promise<string[]> {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'; // none that look alike
  const codes = Array.from({ length: RECOVERY_CODES }, () => Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join(''));
  await q(sql`DELETE FROM two_step_recovery_codes WHERE user_id = ${userId}`, db);
  for (const c of codes) await q(sql`INSERT INTO two_step_recovery_codes (user_id, code_hash) VALUES (${userId}, ${sha256(c)})`, db);
  return codes.map((c) => c.match(/.{4}/g)!.join('-'));
}

/** Does a workspace they work in make it compulsory? */
export async function twoStepRequired(userId: number): Promise<boolean> {
  return !!(await q1(sql`SELECT 1 FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = ${userId} AND m.status = 'active' AND w.settings @> '{"requireTwoStep": true}' LIMIT 1`));
}

export async function stopTwoStep(userId: number, db: Db = pool): Promise<boolean> {
  return !!(await q1(sql`DELETE FROM two_step WHERE user_id = ${userId} AND enabled_at IS NOT NULL RETURNING 1`, db));
}

export async function purgeTwoStep() {
  await q(sql`DELETE FROM two_step WHERE enabled_at IS NULL AND created_at < now() - interval '1 day'`);
}
