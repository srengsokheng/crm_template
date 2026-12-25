/**
 * Limits wrong passwords per account. The limit per address (routes/auth.ts) stops one computer; this also stops someone
 * who guesses from many. Every place that checks a password goes through `tryPassword`.
 *
 * - The count is per email address, whether or not it has an account, so the answer doesn't say which ones exist.
 * - A browser the person signed in with before has its own count: a stranger's guesses can't keep the owner out there.
 * - A new password through the reset link starts the count again. Sessions that are signed in stay signed in.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { pool, q, q1, sql, type Db } from '../db/index.ts';
import { newToken, sha256, verifyNoPassword, verifyPassword } from './auth.ts';
import { AppError } from './errors.ts';
import { queueMail, wrongPasswordsMail } from './mailer.ts';

export const MAX_TRIES = 10;
export const WINDOW_MINUTES = 15;
const BROWSER_COOKIE = 'crm_browser';
const BROWSER_DAYS = 180;

const keyOf = (email: string, browser = '') => sha256(`${email.trim().toLowerCase()}|${browser}`);

async function knownBrowser(req: FastifyRequest, userId: number): Promise<string | undefined> {
  const token = req.cookies[BROWSER_COOKIE];
  if (!token) return undefined;
  const row = await q1<{ token_hash: string }>(sql`SELECT token_hash FROM known_browsers WHERE token_hash = ${sha256(token)} AND user_id = ${userId}
    AND last_used_at > now() - make_interval(days => ${BROWSER_DAYS})`);
  return row?.token_hash;
}

/** Remembers this browser after a successful sign-in. */
export async function rememberBrowser(req: FastifyRequest, reply: FastifyReply, userId: number, db: Db = pool) {
  const sent = req.cookies[BROWSER_COOKIE];
  const ours = sent && (await q1(sql`SELECT 1 FROM known_browsers WHERE token_hash = ${sha256(sent)} LIMIT 1`, db)); // also a colleague's on this computer
  const token = ours ? sent : newToken();
  await q(sql`INSERT INTO known_browsers (token_hash, user_id) VALUES (${sha256(token)}, ${userId})
    ON CONFLICT (token_hash, user_id) DO UPDATE SET last_used_at = now()`, db);
  reply.setCookie(BROWSER_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/api/v1/auth', maxAge: BROWSER_DAYS * 86400 });
}

/** A new password: the count starts again, and browsers that knew the old one are strangers. */
export async function forgetTries(user: { id: number; email: string }, db: Db) {
  await q(sql`DELETE FROM sign_in_tries WHERE key = ${keyOf(user.email)}`, db);
  await q(sql`DELETE FROM known_browsers WHERE user_id = ${user.id}`, db);
}

export async function purgeTries() {
  await q(sql`DELETE FROM sign_in_tries WHERE since < now() - interval '1 day'`);
  await q(sql`DELETE FROM known_browsers WHERE last_used_at < now() - make_interval(days => ${BROWSER_DAYS})`);
}

/**
 * Is this the password? `user` is undefined for an address without an account: that is counted and takes as long too.
 * Throws 429 after MAX_TRIES wrong ones in WINDOW_MINUTES, also when this one is right.
 */
export async function tryPassword(req: FastifyRequest, email: string, password: string,
  user: { id: number; name: string; email: string; password_hash: string | null; is_active: boolean } | null | undefined): Promise<boolean> {
  const key = keyOf(email, user ? await knownBrowser(req, user.id) : undefined);
  // Counted before the password is checked, so many tries at the same moment count too.
  const old = sql`t.since < now() - make_interval(mins => ${WINDOW_MINUTES})`;
  const t = (await q1<{ tries: number; seconds: number }>(sql`INSERT INTO sign_in_tries AS t (key, tries) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET tries = CASE WHEN ${old} THEN 1 ELSE t.tries + 1 END, since = CASE WHEN ${old} THEN now() ELSE t.since END
    RETURNING tries, extract(epoch FROM t.since + make_interval(mins => ${WINDOW_MINUTES}) - now())::int AS seconds`))!;
  if (t.tries > MAX_TRIES) {
    const minutes = Math.max(1, Math.ceil(t.seconds / 60));
    if (user?.password_hash && user.is_active) await tellOwner(key, user);
    req.log.warn('too many wrong passwords for one account');
    throw new AppError(429, 'TOO_MANY_TRIES', `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or reset your password.`);
  }
  const ok = user?.password_hash ? await verifyPassword(user.password_hash, password) : await verifyNoPassword(password);
  if (ok) await q(sql`DELETE FROM sign_in_tries WHERE key = ${key}`);
  return ok;
}

/** At most one email a day. */
async function tellOwner(key: string, user: { name: string; email: string }) {
  const first = await q1(sql`UPDATE sign_in_tries SET told_at = now() WHERE key = ${key} AND (told_at IS NULL OR told_at < now() - interval '1 day') RETURNING 1`);
  if (first) await queueMail(wrongPasswordsMail({ to: user.email, name: user.name, tries: MAX_TRIES, url: `${config.appUrl}/forgot-password` }));
}
