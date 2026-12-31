import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DEFAULT_WORKING_HOURS, type WorkingHours, acceptInviteSchema, forgotPasswordSchema, emailChangeSchema, emailConfirmSchema, loginSchema, passwordChangeSchema, preferencesSchema, profileSchema, resetPasswordSchema, signupSchema, twoStepChangeSchema, twoStepCodeSchema, twoStepStartSchema } from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql, tx } from '../db/index.ts';
import { createSession, destroySession, hashPassword, newToken, SESSION_COOKIE, sha256, verifyPassword } from '../lib/auth.ts';
import { forgetOtherBrowsers, forgetTries, rememberBrowser, tryPassword } from '../lib/signInLimit.ts';
import { checkCode, finishTwoStep, newRecoveryCodes, requireSecondStep, startTwoStep, stopTwoStep, twoStepRequired, twoStepState } from '../lib/twoStep.ts';
import { camelAll } from '../lib/records.ts';
import { emailChangeMail, emailNoticeMail, emailTakenMail, passwordChangedMail, queueMail, resetMail, twoStepMail } from '../lib/mailer.ts';
import { createWorkspaceDefaults } from '../lib/bootstrap.ts';
import { AppError, badRequest } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { permissionSummary } from '../lib/permissions.ts';
import { auditAccount } from '../lib/settingsLog.ts';
import { parse } from '../lib/validate.ts';

function setCookie(reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: config.sessionDays * 86400,
  });
}

const limit = { config: { rateLimit: { max: config.isTest ? 1000 : 10, timeWindow: '1 minute' } } };

interface Account { id: number; name: string; email: string; password_hash: string | null; is_active: boolean }
const account = sql`id, name, email, password_hash, is_active`;

const openInvite = sql`m.status = 'invited' AND m.invite_expires_at > now()`;
const inviteInvalid = () => new AppError(404, 'INVITE_INVALID', 'This invitation link has expired or was already used. Ask for a new one.');

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/signup', limit, async (req, reply) => {
    const body = parse(signupSchema, req.body);
    if (config.signup === 'closed' || (config.signup === 'first' && (await q1(sql`SELECT 1 FROM workspaces LIMIT 1`)))) {
      throw new AppError(403, 'SIGNUP_CLOSED', 'Sign-up is closed on this server. Ask your admin to invite you.');
    }
    const exists = await q1(sql`SELECT 1 FROM users WHERE email = ${body.email}`);
    if (exists) throw badRequest('An account with this email already exists', { email: 'Already registered — sign in instead' });
    const passwordHash = await hashPassword(body.password);
    const { token, userId } = await tx(async (db) => {
      const ws = await q1<{ id: number }>(sql`INSERT INTO workspaces (name, timezone) VALUES (${body.workspaceName}, ${body.timezone ?? 'UTC'}) RETURNING id`, db);
      const adminRole = await createWorkspaceDefaults(db, ws!.id);
      const user = await q1<{ id: number }>(sql`INSERT INTO users (email, password_hash, name, last_login_at)
        VALUES (${body.email}, ${passwordHash}, ${body.name}, now()) RETURNING id`, db);
      await q(sql`INSERT INTO memberships (workspace_id, user_id, role_id) VALUES (${ws!.id}, ${user!.id}, ${adminRole})`, db);
      return { userId: user!.id, token: await createSession(db, user!.id, ws!.id, req.headers['user-agent']) };
    });
    await rememberBrowser(req, reply, userId);
    setCookie(reply, token);
    return reply.code(201).send({ ok: true });
  });

  app.post('/auth/login', limit, async (req, reply) => {
    const body = parse(loginSchema, req.body);
    const user = await q1<Account>(sql`SELECT ${account} FROM users WHERE email = ${body.email}`);
    const ok = await tryPassword(req, body.email, body.password, user);
    if (!user || !ok || !user.is_active) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    const m = await q1<{ workspace_id: number }>(sql`SELECT workspace_id FROM memberships
      WHERE user_id = ${user.id} AND status = 'active' ORDER BY created_at LIMIT 1`);
    if (!m) throw new AppError(403, 'NO_WORKSPACE', 'Your access to this workspace has been disabled');
    await requireSecondStep(req, user, body.code);
    await q(sql`UPDATE users SET last_login_at = now() WHERE id = ${user.id}`);
    const token = await createSession(pool, user.id, m.workspace_id, req.headers['user-agent']);
    await rememberBrowser(req, reply, user.id, body.trust);
    setCookie(reply, token);
    return { ok: true };
  });

  // ─────────────── Password reset ───────────────
  // Always the same answer, so the form can't be used to find out which emails have accounts.
  const resetLimit = { config: { rateLimit: { max: config.isTest ? 1000 : 5, timeWindow: '15 minutes' } } };
  app.post('/auth/forgot-password', resetLimit, async (req) => {
    const body = parse(forgotPasswordSchema, req.body);
    await tx(async (db) => {
      const user = await q1<{ id: number; name: string; email: string }>(sql`SELECT u.id, u.name, u.email FROM users u
        WHERE u.email = ${body.email} AND u.is_active AND u.password_hash IS NOT NULL
          AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.status IN ('active', 'invited'))`, db);
      if (!user) return;
      // At most 3 open requests per hour per account; older unused links stop working when a new one is sent.
      const recent = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM password_resets
        WHERE user_id = ${user.id} AND created_at > now() - interval '1 hour'`, db);
      if ((recent?.n ?? 0) >= 3) return;
      await q(sql`UPDATE password_resets SET used_at = now() WHERE user_id = ${user.id} AND used_at IS NULL`, db);
      const token = newToken();
      await q(sql`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (${user.id}, ${sha256(token)}, now() + interval '1 hour')`, db);
      await queueMail(resetMail({ to: user.email, name: user.name, url: `${config.appUrl}/reset-password/${token}` }), db);
    });
    req.log.info('password reset requested');
    return { ok: true };
  });

  app.get<{ Params: { token: string } }>('/auth/reset/:token', async (req) => {
    const r = await q1<{ email: string }>(sql`SELECT u.email FROM password_resets pr JOIN users u ON u.id = pr.user_id
      WHERE pr.token_hash = ${sha256(req.params.token)} AND pr.used_at IS NULL AND pr.expires_at > now() AND u.is_active`);
    if (!r) throw new AppError(404, 'NOT_FOUND', 'This reset link is invalid or has expired. Ask for a new one.');
    return { email: r.email };
  });

  app.post('/auth/reset-password', limit, async (req) => {
    const body = parse(resetPasswordSchema, req.body);
    const passwordHash = await hashPassword(body.password);
    await tx(async (db) => {
      const r = await q1<{ id: number; user_id: number; email: string }>(sql`SELECT pr.id, pr.user_id, u.email FROM password_resets pr JOIN users u ON u.id = pr.user_id
        WHERE pr.token_hash = ${sha256(body.token)} AND pr.used_at IS NULL AND pr.expires_at > now() AND u.is_active FOR UPDATE OF pr`, db);
      if (!r) throw new AppError(404, 'NOT_FOUND', 'This reset link is invalid or has expired. Ask for a new one.');
      await q(sql`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${r.user_id}`, db);
      await q(sql`UPDATE password_resets SET used_at = now() WHERE user_id = ${r.user_id} AND used_at IS NULL`, db);
      // Signed out everywhere: whoever knew the old password loses access.
      await q(sql`DELETE FROM sessions WHERE user_id = ${r.user_id}`, db);
      await forgetTries({ id: r.user_id, email: r.email }, db);
      await auditAccount(db, r.user_id, 'password_reset');
    });
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await destroySession(token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const ctx = ctxOf(req);
    const ws = await q1<{ name: string; base_currency: string; timezone: string; settings: Record<string, unknown> }>(
      sql`SELECT name, base_currency, timezone, settings FROM workspaces WHERE id = ${ctx.workspaceId}`);
    const m = await q1<{ email_reminders: boolean; email_digest: boolean; timezone: string | null }>(sql`SELECT m.email_reminders, m.email_digest, u.timezone
      FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ${ctx.workspaceId} AND m.user_id = ${ctx.userId}`);
    return {
      preferences: { emailReminders: m?.email_reminders ?? true, emailDigest: m?.email_digest ?? true },
      user: { id: ctx.userId, name: ctx.userName, email: ctx.email, timezone: m?.timezone ?? null },
      role: { id: ctx.roleId, name: ctx.roleName, isAdmin: ctx.isAdmin },
      workspace: { id: ctx.workspaceId, name: ws!.name, baseCurrency: ws!.base_currency, useLeads: ctx.useLeads, timezone: ws!.timezone,
        workingHours: (ws!.settings.workingHours as WorkingHours | undefined) ?? DEFAULT_WORKING_HOURS },
      needsTwoStep: ctx.needsTwoStep ?? false,
      permissions: permissionSummary(ctx),
      fieldRules: ctx.isAdmin ? {} : (ctx.fieldRules ?? {}),
    };
  });

  /** Your display name (all workspaces). */
  app.patch('/auth/profile', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(profileSchema, req.body);
    const row = await q1<{ name: string; timezone: string | null }>(sql`UPDATE users SET
      name = coalesce(${body.name ?? null}, name),
      timezone = CASE WHEN ${body.timezone !== undefined} THEN ${body.timezone ?? null} ELSE timezone END
      WHERE id = ${ctx.userId} RETURNING name, timezone`);
    return { name: row!.name, timezone: row!.timezone };
  });

  /** Where you're signed in: this device and how many others (the session tokens themselves are never shown). */
  app.get('/auth/sessions', async (req) => {
    const ctx = ctxOf(req);
    const current = sha256(req.cookies[SESSION_COOKIE] ?? '');
    const rows = await q<{ current: boolean; user_agent: string | null; created_at: Date }>(sql`SELECT id_hash = ${current} AS current, user_agent, created_at
      FROM sessions WHERE user_id = ${ctx.userId} AND expires_at > now() ORDER BY (id_hash = ${current}) DESC, created_at DESC LIMIT 50`);
    return { data: camelAll(rows), others: rows.filter((r) => !r.current).length };
  });

  /** Sign out everywhere except here (a lost phone, a shared computer). */
  app.post('/auth/sessions/sign-out-others', async (req) => {
    const ctx = ctxOf(req);
    const current = sha256(req.cookies[SESSION_COOKIE] ?? '');
    const r = await q(sql`DELETE FROM sessions WHERE user_id = ${ctx.userId} AND id_hash <> ${current} RETURNING 1`);
    await forgetOtherBrowsers(req, ctx.userId);
    return { signedOut: r.length };
  });

  /**
   * Change your password while signed in: needs the current one; signs out your other sessions (this one stays).
   * Rate-limited like password resets.
   */
  app.post('/auth/password', resetLimit, async (req) => {
    const ctx = ctxOf(req);
    const body = parse(passwordChangeSchema, req.body);
    const user = await q1<Account>(sql`SELECT ${account} FROM users WHERE id = ${ctx.userId}`);
    if (!user?.password_hash || !(await tryPassword(req, user.email, body.currentPassword, user))) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Your current password is not correct', { currentPassword: 'Not correct' });
    }
    if (await verifyPassword(user.password_hash, body.newPassword)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Choose a password different from your current one', { newPassword: 'Same as your current password' });
    }
    const hash = await hashPassword(body.newPassword);
    const current = sha256(req.cookies[SESSION_COOKIE] ?? '');
    const signedOut = await tx(async (db) => {
      await q(sql`UPDATE users SET password_hash = ${hash} WHERE id = ${ctx.userId}`, db);
      // Whoever knew the old password loses access everywhere else; this session stays signed in.
      const r = await q(sql`DELETE FROM sessions WHERE user_id = ${ctx.userId} AND id_hash <> ${current} RETURNING 1`, db);
      await forgetOtherBrowsers(req, ctx.userId, db);
      await q(sql`UPDATE password_resets SET used_at = now() WHERE user_id = ${ctx.userId} AND used_at IS NULL`, db);
      // Tell the owner, so a change they didn't make doesn't go unnoticed.
      await auditAccount(db, ctx.userId, 'password_changed');
      await queueMail(passwordChangedMail({ to: ctx.email, name: ctx.userName, url: `${config.appUrl}/forgot-password` }), db);
      return r.length;
    });
    req.log.info('password changed');
    return { ok: true, signedOutSessions: signedOut };
  });

  /**
   * Change your sign-in email: needs your password; a confirmation link goes to the new address (and a notice to the
   * current one). The answer is the same whether or not the new address is free, so this can't be used to find out
   * which emails have accounts; if it's taken, its owner gets a note instead of a link.
   */
  app.post('/auth/email', resetLimit, async (req) => {
    const ctx = ctxOf(req);
    const body = parse(emailChangeSchema, req.body);
    const user = await q1<Account>(sql`SELECT ${account} FROM users WHERE id = ${ctx.userId}`);
    if (!user?.password_hash || !(await tryPassword(req, user.email, body.currentPassword, user))) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Your current password is not correct', { currentPassword: 'Not correct' });
    }
    if (body.newEmail.toLowerCase() === user.email.toLowerCase()) {
      throw new AppError(400, 'VALIDATION_FAILED', 'That is already your email', { newEmail: 'Already your email' });
    }
    await tx(async (db) => {
      const taken = await q1(sql`SELECT 1 FROM users WHERE email = ${body.newEmail}`, db);
      if (taken) { await queueMail(emailTakenMail({ to: body.newEmail }), db); return; }
      // One pending change at a time: a new request replaces older links.
      await q(sql`UPDATE email_changes SET used_at = now() WHERE user_id = ${ctx.userId} AND used_at IS NULL`, db);
      const token = newToken();
      await q(sql`INSERT INTO email_changes (user_id, new_email, token_hash, expires_at) VALUES (${ctx.userId}, ${body.newEmail}, ${sha256(token)}, now() + interval '1 hour')`, db);
      await queueMail(emailChangeMail({ to: body.newEmail, name: ctx.userName, url: `${config.appUrl}/confirm-email/${token}` }), db);
      await queueMail(emailNoticeMail({ to: user.email, name: ctx.userName, newEmail: body.newEmail, done: false }), db);
    });
    return { ok: true, sentTo: body.newEmail };
  });

  /** Opening the link from the new address switches the sign-in email (works signed in or not). */
  app.post('/auth/confirm-email', limit, async (req) => {
    const body = parse(emailConfirmSchema, req.body);
    return tx(async (db) => {
      const c = await q1<{ id: number; user_id: number; new_email: string; old_email: string; name: string }>(sql`
        SELECT ec.id, ec.user_id, ec.new_email, u.email AS old_email, u.name FROM email_changes ec JOIN users u ON u.id = ec.user_id
        WHERE ec.token_hash = ${sha256(body.token)} AND ec.used_at IS NULL AND ec.expires_at > now() AND u.is_active FOR UPDATE OF ec`, db);
      if (!c) throw new AppError(400, 'INVALID_TOKEN', 'This link is not valid any more. Ask for a new one from your account settings.');
      if (await q1(sql`SELECT 1 FROM users WHERE email = ${c.new_email} AND id <> ${c.user_id}`, db)) {
        throw new AppError(409, 'EMAIL_TAKEN', 'This email now belongs to another account, so it can’t be used.');
      }
      await q(sql`UPDATE users SET email = ${c.new_email} WHERE id = ${c.user_id}`, db);
      await q(sql`UPDATE email_changes SET used_at = now() WHERE user_id = ${c.user_id} AND used_at IS NULL`, db);
      // Reset links sent to the old address must not work any more.
      await q(sql`UPDATE password_resets SET used_at = now() WHERE user_id = ${c.user_id} AND used_at IS NULL`, db);
      await queueMail(emailNoticeMail({ to: c.old_email, name: c.name, newEmail: c.new_email, done: true }), db);
      await auditAccount(db, c.user_id, 'email_changed', { Email: [c.old_email, c.new_email] });
      return { email: c.new_email };
    });
  });

  // ─────────────── Two-step sign-in (lib/twoStep.ts) ───────────────
  app.get('/auth/two-step', async (req) => ({ ...(await twoStepState(ctxOf(req).userId)), required: await twoStepRequired(ctxOf(req).userId) }));

  /** The signed-in person's password, asked again before anything that weakens or strengthens the sign-in. */
  const confirmPassword = async (req: FastifyRequest, password: string) => {
    const user = (await q1<Account>(sql`SELECT ${account} FROM users WHERE id = ${ctxOf(req).userId}`))!;
    if (!user.password_hash || !(await tryPassword(req, user.email, password, user))) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Your current password is not correct', { currentPassword: 'Not correct' });
    }
    return user;
  };
  const accountUrl = `${config.appUrl}/settings/account`;

  /** Step 1: a secret for the app (as a QR code). Nothing changes until a code from it is confirmed. */
  app.post('/auth/two-step/start', limit, async (req) => startTwoStep(await confirmPassword(req, parse(twoStepStartSchema, req.body).currentPassword)));

  /** Step 2: a code from the app turns it on, signs out everywhere else and gives the recovery codes. */
  app.post('/auth/two-step/on', limit, async (req) => {
    const ctx = ctxOf(req);
    const body = parse(twoStepCodeSchema, req.body);
    const codes = await finishTwoStep(ctx.userId, body.code, async (db) => {
      await q(sql`DELETE FROM sessions WHERE user_id = ${ctx.userId} AND id_hash <> ${sha256(req.cookies[SESSION_COOKIE] ?? '')}`, db);
      await queueMail(twoStepMail({ to: ctx.email, name: ctx.userName, on: true, url: accountUrl }), db);
      await auditAccount(db, ctx.userId, 'two_step_turned_on');
    });
    return { recoveryCodes: codes };
  });

  app.post('/auth/two-step/recovery-codes', limit, async (req) => {
    const ctx = ctxOf(req);
    const body = parse(twoStepChangeSchema, req.body);
    await confirmPassword(req, body.currentPassword);
    await checkCode(req, ctx.userId, body.code);
    return { recoveryCodes: await tx((db) => newRecoveryCodes(ctx.userId, db)) };
  });

  app.post('/auth/two-step/off', limit, async (req) => {
    const ctx = ctxOf(req);
    const body = parse(twoStepChangeSchema, req.body);
    if (await twoStepRequired(ctx.userId)) throw new AppError(409, 'CONFLICT', 'Everyone in your workspace uses two-step sign-in, so it can’t be turned off');
    await confirmPassword(req, body.currentPassword);
    await checkCode(req, ctx.userId, body.code);
    await tx(async (db) => {
      if (!(await stopTwoStep(ctx.userId, db))) return;
      await queueMail(twoStepMail({ to: ctx.email, name: ctx.userName, on: false, url: accountUrl }), db);
      await auditAccount(db, ctx.userId, 'two_step_turned_off');
    });
    return { ok: true };
  });

  /** Personal settings for the current workspace. */
  app.patch('/auth/preferences', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(preferencesSchema, req.body);
    if (body.emailReminders !== undefined) {
      await q(sql`UPDATE memberships SET email_reminders = ${body.emailReminders} WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${ctx.userId}`);
    }
    if (body.emailDigest !== undefined) {
      await q(sql`UPDATE memberships SET email_digest = ${body.emailDigest} WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${ctx.userId}`);
    }
    return { emailReminders: body.emailReminders, emailDigest: body.emailDigest };
  });

  app.get<{ Params: { token: string } }>('/auth/invite/:token', async (req) => {
    const row = await q1<{ email: string; name: string; workspace: string; hasAccount: boolean }>(sql`
      SELECT u.email, u.name, w.name AS workspace, u.password_hash IS NOT NULL AS "hasAccount" FROM memberships m
      JOIN users u ON u.id = m.user_id JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.invite_token_hash = ${sha256(req.params.token)} AND ${openInvite}`);
    if (!row) throw inviteInvalid();
    return row;
  });

  app.post('/auth/accept-invite', limit, async (req, reply) => {
    const body = parse(acceptInviteSchema, req.body);
    const m = await q1<Account & { workspace_id: number; user_id: number }>(sql`SELECT m.workspace_id, m.user_id, u.id, u.name, u.email, u.password_hash, u.is_active
      FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.invite_token_hash = ${sha256(body.token)} AND ${openInvite}`);
    if (!m?.is_active) throw inviteInvalid();
    // The admin who invited them has the link too. For someone who already has an account it is not enough to sign in as them.
    if (m.password_hash && !(await tryPassword(req, m.email, body.password, m))) {
      throw new AppError(400, 'VALIDATION_FAILED', 'This is not the password of your account', { password: 'This is not the password of your account' });
    }
    if (!m.password_hash && (!body.name || body.password.length < 8)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Enter your name and choose a password', { ...(!body.name && { name: 'Required' }), ...(body.password.length < 8 && { password: 'At least 8 characters' }) });
    }
    if (m.password_hash) await requireSecondStep(req, m, body.code);
    const passwordHash = m.password_hash ?? await hashPassword(body.password);
    const token = await tx(async (db) => {
      const joined = await q(sql`UPDATE memberships SET status = 'active', invite_token_hash = NULL, invite_expires_at = NULL
        WHERE workspace_id = ${m.workspace_id} AND user_id = ${m.user_id} AND status = 'invited' RETURNING 1`, db);
      if (!joined.length) throw inviteInvalid();
      await q(sql`UPDATE users SET name = ${m.password_hash ? sql`name` : sql`${body.name}`}, password_hash = coalesce(password_hash, ${passwordHash}), last_login_at = now()
        WHERE id = ${m.user_id}`, db);
      await auditAccount(db, m.user_id, 'joined', {}, m.workspace_id);
      return createSession(db, m.user_id, m.workspace_id, req.headers['user-agent']);
    });
    await rememberBrowser(req, reply, m.user_id, body.trust);
    setCookie(reply, token);
    return { ok: true };
  });
}
