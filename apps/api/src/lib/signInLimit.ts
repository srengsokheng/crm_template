/**
 * Limits wrong passwords (and codes, lib/twoStep.ts) per account. The limit per address (routes/auth.ts) stops one computer; this also stops someone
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
export const TRUST_DAYS = 30;

const keyOf = (email: string, browser = '') => sha256(`${email.trim().toLowerCase()}|${browser}`);

const thisBrowser = (req: FastifyRequest, userId: number) => sql`token_hash = ${sha256(req.cookies[BROWSER_COOKIE] ?? '')} AND user_id = ${userId}
  AND last_used_at > now() - make_interval(days => ${BROWSER_DAYS})`;

async function knownBrowser(req: FastifyRequest, userId: number): Promise<string | undefined> {
  if (!req.cookies[BROWSER_COOKIE]) return undefined;
  return (await q1<{ token_hash: string }>(sql`SELECT token_hash FROM known_browsers WHERE ${thisBrowser(req, userId)}`))?.token_hash;
}

/** Did the person say not to ask for a code here (two-step sign-in)? */
export async function trustedBrowser(req: FastifyRequest, userId: number): Promise<boolean> {
  return !!(await q1(sql`SELECT 1 FROM known_browsers WHERE ${thisBrowser(req, userId)} AND trusted_until > now()`));
}

/** Remembers this browser after a successful sign-in; with `trust`, it isn't asked for a code for TRUST_DAYS. */
export async function rememberBrowser(req: FastifyRequest, reply: FastifyReply, userId: number, trust = false, db: Db = pool) {
  const sent = req.cookies[BROWSER_COOKIE];
  const ours = sent && (await q1(sql`SELECT 1 FROM known_browsers WHERE token_hash = ${sha256(sent)} LIMIT 1`, db)); // also a colleague's on this computer
  const token = ours ? sent : newToken();
  const until = trust ? sql`now() + make_interval(days => ${TRUST_DAYS})` : sql`NULL`;
  await q(sql`INSERT INTO known_browsers AS k (token_hash, user_id, trusted_until) VALUES (${sha256(token)}, ${userId}, ${until})
    ON CONFLICT (token_hash, user_id) DO UPDATE SET last_used_at = now(), trusted_until = coalesce(EXCLUDED.trusted_until, k.trusted_until)`, db);
  reply.setCookie(BROWSER_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/api/v1/auth', maxAge: BROWSER_DAYS * 86400 });
}

/** Signed out elsewhere, a new password: the person's other browsers are strangers again. */
export async function forgetOtherBrowsers(req: FastifyRequest, userId: number, db: Db = pool) {
  await q(sql`DELETE FROM known_browsers WHERE user_id = ${userId} AND token_hash <> ${sha256(req.cookies[BROWSER_COOKIE] ?? '')}`, db);
}

/** A new password through the reset link: the counts start again, and browsers that knew the old one are strangers. */
export async function forgetTries(user: { id: number; email: string }, db: Db) {
  await q(sql`DELETE FROM sign_in_tries WHERE key IN (${keyOf(user.email)}, ${keyOf(`code:${user.id}`)})`, db);
  await q(sql`DELETE FROM known_browsers WHERE user_id = ${user.id}`, db);
}

export async function purgeTries() {
  await q(sql`DELETE FROM sign_in_tries WHERE since < now() - interval '1 day'`);
  await q(sql`DELETE FROM known_browsers WHERE last_used_at < now() - make_interval(days => ${BROWSER_DAYS})`);
}

/**
 * Counts a try of `what` and runs `check`; right ones start the count again. Throws 429 after `tries` wrong ones in
 * `minutes`, also when this one is right. `onRefused` gets the key of the count.
 */
export async function limited(req: FastifyRequest, o: { what: string; userId?: number; tries: number; minutes: number }, message: string | ((minutes: number) => string),
  check: () => Promise<boolean>, onRefused?: (key: string) => Promise<void>): Promise<boolean> {
  const key = keyOf(o.what, o.userId ? await knownBrowser(req, o.userId) : undefined);
  // Counted before the check, so many tries at the same moment count too.
  const old = sql`t.since < now() - make_interval(mins => ${o.minutes})`;
  const t = (await q1<{ tries: number; seconds: number }>(sql`INSERT INTO sign_in_tries AS t (key, tries) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET tries = CASE WHEN ${old} THEN 1 ELSE t.tries + 1 END, since = CASE WHEN ${old} THEN now() ELSE t.since END
    RETURNING tries, extract(epoch FROM t.since + make_interval(mins => ${o.minutes}) - now())::int AS seconds`))!;
  if (t.tries > o.tries) {
    await onRefused?.(key);
    req.log.warn('too many wrong passwords or codes for one account');
    throw new AppError(429, 'TOO_MANY_TRIES', typeof message === 'string' ? message : message(Math.max(1, Math.ceil(t.seconds / 60))));
  }
  const ok = await check();
  if (ok) await q(sql`DELETE FROM sign_in_tries WHERE key = ${key}`);
  return ok;
}

/** Is this the password? `user` is undefined for an address without an account: that is counted and takes as long too. */
export function tryPassword(req: FastifyRequest, email: string, password: string,
  user: { id: number; name: string; email: string; password_hash: string | null; is_active: boolean } | null | undefined): Promise<boolean> {
  return limited(req, { what: email, userId: user?.id, tries: MAX_TRIES, minutes: WINDOW_MINUTES },
    (n) => `Too many wrong passwords. Try again in ${n} minute${n === 1 ? '' : 's'}, or reset your password.`,
    () => (user?.password_hash ? verifyPassword(user.password_hash, password) : verifyNoPassword(password)),
    async (key) => { if (user?.password_hash && user.is_active) await tellOwner(key, user); });
}

/** At most one email a day. */
async function tellOwner(key: string, user: { name: string; email: string }) {
  const first = await q1(sql`UPDATE sign_in_tries SET told_at = now() WHERE key = ${key} AND (told_at IS NULL OR told_at < now() - interval '1 day') RETURNING 1`);
  if (first) await queueMail(wrongPasswordsMail({ to: user.email, name: user.name, tries: MAX_TRIES, url: `${config.appUrl}/forgot-password` }));
}
