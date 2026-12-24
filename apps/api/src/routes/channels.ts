/** Settings → Channels (admins): connect website chat, Telegram bots, Facebook Messenger, Instagram and WhatsApp. */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { channelCreateSchema, channelUpdateSchema, isMetaKind, telegramLoginSchema, type MetaKind } from '@crm/shared';
import { assertMembers } from '../lib/records.ts';
import { loginStep, logOutTgUser, openTgUser, sealTgUser, startLogin } from '../inbox/telegramUser.ts';
import { config } from '../config.ts';
import { credentialsOf, forgetTemplates, metaWebhookUrl, newVerifyToken, sealCredentials, verifyMetaAccount, verifyWaba } from '../inbox/meta.ts';
import { q, q1, sql, tx } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { conflict, notFound } from '../lib/errors.ts';
import { ctxOf, noContent } from '../lib/http.ts';
import { requireAdmin } from '../lib/permissions.ts';
import { camel } from '../lib/records.ts';
import { sealSecret, openSecret } from '../lib/secrets.ts';
import { parse } from '../lib/validate.ts';
import type { ChannelRow } from '../inbox/store.ts';
import { connectBot, disconnectBot } from '../inbox/telegram.ts';
import { channelStorageKeys } from '../inbox/files.ts';
import { files } from '../lib/files.ts';

/** What the API shows of a channel: never the token or the webhook secret. */
function publicChannel(c: ChannelRow & { conversation_count?: number; created_at?: Date }) {
  const cfg = c.config as Record<string, unknown>;
  return camel({
    id: c.id, kind: c.kind, name: c.name, status: c.status, last_error: c.last_error ?? null, public_key: c.public_key,
    created_at: c.created_at, conversation_count: c.conversation_count ?? 0,
    config: c.kind === 'webchat'
      ? { greeting: cfg.greeting, color: cfg.color, allowedOrigins: cfg.allowedOrigins ?? [] }
      : isMetaKind(c.kind)
        // What the admin pastes into the Meta app's webhook settings (the verify token only proves the URL is ours).
        ? { accountId: cfg.accountId, accountName: cfg.accountName, webhookUrl: metaWebhookUrl(c), verifyToken: c.webhook_secret, httpsReady: config.appUrl.startsWith('https://'), businessAccountId: cfg.businessAccountId ?? null }
        : c.kind === 'telegram_user'
          ? { username: cfg.username, displayName: cfg.displayName, phone: cfg.phone, includeGroups: cfg.includeGroups === true, ownReplies: !!cfg.ownRepliesFrom, ownerId: cfg.ownerId ?? null, loginStep: cfg.loginStep ?? null }
          : { username: cfg.username, botName: cfg.botName, mode: cfg.mode },
  });
}

export async function channelRoutes(app: FastifyInstance) {
  app.get('/channels', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const rows = await q<ChannelRow>(sql`SELECT ch.*, (SELECT count(*)::int FROM conversations cv WHERE cv.channel_id = ch.id) AS conversation_count
      FROM channels ch WHERE ch.workspace_id = ${ctx.workspaceId} ORDER BY ch.created_at`);
    return { data: rows.map(publicChannel) };
  });

  app.post('/channels', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(channelCreateSchema, req.body);
    const publicKey = randomBytes(16).toString('hex');
    if (body.kind === 'webchat') {
      const row = await tx(async (db) => {
        const r = await q1<ChannelRow>(sql`INSERT INTO channels (workspace_id, kind, name, public_key, config, created_by)
          VALUES (${ctx.workspaceId}, 'webchat', ${body.name}, ${publicKey},
            ${JSON.stringify({ greeting: body.greeting, color: body.color, allowedOrigins: body.allowedOrigins })}, ${ctx.userId}) RETURNING *`, db);
        await audit(db, ctx, 'channel', r!.id, 'created', { kind: 'webchat', name: body.name });
        return r!;
      });
      return reply.code(201).send(publicChannel(row));
    }
    if (body.kind === 'messenger' || body.kind === 'instagram' || body.kind === 'whatsapp') {
      const kind: MetaKind = body.kind;
      const sealed = sealCredentials({ accessToken: body.accessToken, appSecret: body.appSecret }); // fails early (503) without SECRETS_KEY
      const dup = await q1(sql`SELECT 1 FROM channels WHERE workspace_id = ${ctx.workspaceId} AND kind = ${kind} AND config->>'accountId' = ${body.accountId}`);
      if (dup) throw conflict('This account is already connected');
      const acct = await verifyMetaAccount(kind, body.accountId, body.accessToken);
      const waba = body.kind === 'whatsapp' && body.businessAccountId ? body.businessAccountId : null;
      if (waba) await verifyWaba(body.accessToken, waba);
      const row = await tx(async (db) => {
        const r = await q1<ChannelRow>(sql`INSERT INTO channels (workspace_id, kind, name, public_key, config, secret, webhook_secret, created_by)
          VALUES (${ctx.workspaceId}, ${kind}, ${body.name || acct.accountName}, ${publicKey},
            ${JSON.stringify({ accountId: body.accountId, accountName: acct.accountName, ...(waba ? { businessAccountId: waba } : {}) })}, ${sealed}, ${newVerifyToken()}, ${ctx.userId}) RETURNING *`, db);
        await audit(db, ctx, 'channel', r!.id, 'created', { kind, name: r!.name });
        return r!;
      });
      return reply.code(201).send(publicChannel(row));
    }
    if (body.kind === 'telegram_user') {
      const ownerId = body.ownerId ?? ctx.userId;
      await assertMembers(ctx, [ownerId]);
      const phone = `+${body.phone.replace(/\D/g, '')}`;
      sealTgUser({ apiId: body.apiId, apiHash: body.apiHash, session: '', phone }); // fails early (503) without SECRETS_KEY
      const login = await startLogin(body.apiId, body.apiHash, phone);
      const row = await tx(async (db) => {
        const r = await q1<ChannelRow>(sql`INSERT INTO channels (workspace_id, kind, name, public_key, config, secret, status, created_by)
          VALUES (${ctx.workspaceId}, 'telegram_user', ${body.name || phone}, ${publicKey},
            ${JSON.stringify({ phone, includeGroups: body.includeGroups, ownRepliesFrom: body.ownReplies ? new Date().toISOString() : null, ownerId, loginStep: 'code' })},
            ${sealTgUser({ apiId: body.apiId, apiHash: body.apiHash, session: login.session, phone, phoneCodeHash: login.phoneCodeHash })}, 'pending', ${ctx.userId})
          RETURNING *`, db);
        await audit(db, ctx, 'channel', r!.id, 'created', { kind: 'telegram_user', name: r!.name });
        return r!;
      });
      return reply.code(201).send(publicChannel(row));
    }
    const sealed = sealSecret(body.token); // fails early (503) when the server can't store credentials
    const botId = body.token.split(':')[0];
    const dup = await q1(sql`SELECT 1 FROM channels WHERE workspace_id = ${ctx.workspaceId} AND kind = 'telegram_bot' AND config->>'botId' = ${botId}`);
    if (dup) throw conflict('This bot is already connected');
    const bot = await connectBot(body.token, publicKey);
    const row = await tx(async (db) => {
      const r = await q1<ChannelRow>(sql`INSERT INTO channels (workspace_id, kind, name, public_key, config, secret, webhook_secret, created_by)
        VALUES (${ctx.workspaceId}, 'telegram_bot', ${body.name || (bot.username ? `@${bot.username}` : bot.botName)}, ${publicKey},
          ${JSON.stringify({ botId, username: bot.username, botName: bot.botName, mode: bot.mode, offset: 0 })}, ${sealed}, ${bot.webhookSecret}, ${ctx.userId})
        RETURNING *`, db);
      await audit(db, ctx, 'channel', r!.id, 'created', { kind: 'telegram_bot', name: r!.name });
      return r!;
    });
    return reply.code(201).send(publicChannel(row));
  });

  app.patch<{ Params: { id: string } }>('/channels/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(channelUpdateSchema, req.body);
    const c = await q1<ChannelRow>(sql`SELECT * FROM channels WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`);
    if (!c) throw notFound('Channel');
    let status = body.status ?? (c.status === 'disabled' ? 'disabled' : c.status);
    const cfg: Record<string, unknown> = {};
    let webhookSecret = c.webhook_secret;
    let secret = c.secret;
    if (isMetaKind(c.kind)) {
      // New credentials, or re-enabling: check them with Meta first.
      const creds = body.accessToken && body.appSecret ? { accessToken: body.accessToken, appSecret: body.appSecret } : null;
      if (creds || (body.status === 'active' && c.status !== 'active')) {
        const use = creds ?? credentialsOf(c);
        const acct = await verifyMetaAccount(c.kind, String(c.config.accountId), use.accessToken);
        cfg.accountName = acct.accountName;
        if (creds) secret = sealCredentials(creds);
        if (body.status !== 'disabled' && (c.status !== 'disabled' || body.status === 'active')) status = 'active';
      }
      if (c.kind === 'whatsapp' && body.businessAccountId !== undefined) {
        if (body.businessAccountId) await verifyWaba((body.accessToken ? { accessToken: body.accessToken } : credentialsOf(c)).accessToken, body.businessAccountId);
        cfg.businessAccountId = body.businessAccountId || null;
        forgetTemplates(c.id);
      }
    } else if (c.kind === 'telegram_user') {
      if (body.includeGroups !== undefined) cfg.includeGroups = body.includeGroups;
      // From now on: what was written before, or while the channel was off or signed out, stays private.
      const ownReplies = body.ownReplies ?? !!c.config.ownRepliesFrom;
      if (ownReplies !== !!c.config.ownRepliesFrom || (body.status === 'active' && c.status !== 'active')) cfg.ownRepliesFrom = ownReplies ? new Date().toISOString() : null;
      if (body.ownerId !== undefined) { await assertMembers(ctx, [body.ownerId]); cfg.ownerId = body.ownerId; }
      if (body.status === 'active' && (c.status === 'error' || c.status === 'pending')) {
        // The session ended (or sign-in was left halfway): sign in again with a new code.
        const s = openTgUser(c);
        const login = await startLogin(s.apiId, s.apiHash, s.phone);
        secret = sealTgUser({ apiId: s.apiId, apiHash: s.apiHash, session: login.session, phone: s.phone, phoneCodeHash: login.phoneCodeHash });
        cfg.loginStep = 'code';
        status = 'pending';
      } else if (c.status === 'pending' && body.status !== 'disabled') {
        status = 'pending';
      }
    } else if (c.kind === 'webchat') {
      if (body.greeting !== undefined) cfg.greeting = body.greeting;
      if (body.color !== undefined) cfg.color = body.color;
      if (body.allowedOrigins !== undefined) cfg.allowedOrigins = body.allowedOrigins;
    } else if (body.status === 'active' && c.status !== 'active') {
      // Re-enabling (or recovering from an error): set delivery up again with the stored token.
      const bot = await connectBot(openSecret(c.secret!), c.public_key);
      Object.assign(cfg, { username: bot.username, botName: bot.botName, mode: bot.mode });
      webhookSecret = bot.webhookSecret;
      status = 'active';
    } else if (body.status === 'disabled' && c.status !== 'disabled') {
      await disconnectBot(c);
    }
    return tx(async (db) => {
      const r = await q1<ChannelRow>(sql`UPDATE channels SET name = ${body.name ?? c.name}, status = ${status},
          last_error = ${status === 'error' ? c.last_error : null},
          config = config || ${JSON.stringify(cfg)}::jsonb, webhook_secret = ${webhookSecret}, secret = ${secret}
        WHERE id = ${c.id} RETURNING *`, db);
      // Credentials never go into the audit log.
      const { accessToken, appSecret, ...logged } = body;
      await audit(db, ctx, 'channel', c.id, 'updated', { ...logged, ...(accessToken || appSecret ? { credentials: 'replaced' } : {}) });
      return publicChannel(r!);
    });
  });

  /**
   * Signing in a Telegram account: the code Telegram sent, then the two-step verification password if the account has
   * one (used once, never stored), or { resend: true } for a new code.
   */
  // Limited per channel (guessing a code), not per address.
  app.post<{ Params: { id: string } }>('/channels/:id/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (r) => `tglogin:${(r.params as { id?: string }).id ?? ''}` } } }, async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(telegramLoginSchema, req.body);
    const c = await q1<ChannelRow>(sql`SELECT * FROM channels WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} AND kind = 'telegram_user'`);
    if (!c) throw notFound('Channel');
    if (c.status !== 'pending') throw conflict('This account is already signed in');
    const stored = openTgUser(c);
    if ('resend' in body) {
      const login = await startLogin(stored.apiId, stored.apiHash, stored.phone);
      const r = await q1<ChannelRow>(sql`UPDATE channels SET secret = ${sealTgUser({ ...stored, session: login.session, phoneCodeHash: login.phoneCodeHash })},
        config = config || '{"loginStep":"code"}'::jsonb WHERE id = ${c.id} RETURNING *`);
      return publicChannel(r!);
    }
    const step = c.config.loginStep;
    if ('code' in body && step !== 'code') throw conflict('Enter the two-step verification password');
    if ('password' in body && step !== 'password') throw conflict('Enter the code from Telegram first');
    const r = await loginStep(stored, body);
    if (r.result === 'password') {
      const row = await q1<ChannelRow>(sql`UPDATE channels SET secret = ${sealTgUser({ ...stored, session: r.session })},
        config = config || '{"loginStep":"password"}'::jsonb WHERE id = ${c.id} RETURNING *`);
      return publicChannel(row!);
    }
    const me = r.me!;
    const dup = await q1(sql`SELECT 1 FROM channels WHERE workspace_id = ${ctx.workspaceId} AND kind = 'telegram_user' AND config->>'userId' = ${me.id} AND id <> ${c.id}`);
    if (dup) throw conflict('This Telegram account is already connected');
    return tx(async (db) => {
      const row = await q1<ChannelRow>(sql`UPDATE channels SET status = 'active', last_error = NULL,
          name = CASE WHEN name = ${stored.phone} THEN ${me.username ? `@${me.username}` : me.name || stored.phone} ELSE name END,
          secret = ${sealTgUser({ apiId: stored.apiId, apiHash: stored.apiHash, session: r.session, phone: stored.phone })},
          config = config || ${JSON.stringify({ userId: me.id, username: me.username, displayName: me.name, loginStep: null })}::jsonb
        WHERE id = ${c.id} RETURNING *`, db);
      await audit(db, ctx, 'channel', c.id, 'updated', { status: ['pending', 'active'], via: 'telegram sign-in' });
      return publicChannel(row!);
    });
  });

  /** Deletes the channel and all its conversations and messages. */
  app.delete<{ Params: { id: string } }>('/channels/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const c = await q1<ChannelRow>(sql`SELECT * FROM channels WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`);
    if (!c) throw notFound('Channel');
    if (c.kind === 'telegram_bot') await disconnectBot(c);
    if (c.kind === 'telegram_user') await logOutTgUser(c);
    const keys = await tx(async (db) => {
      const k = await channelStorageKeys(db, c.id);
      await q(sql`DELETE FROM channels WHERE id = ${c.id}`, db);
      await audit(db, ctx, 'channel', c.id, 'deleted', { kind: c.kind, name: c.name });
      return k;
    });
    // After commit: a leftover file is harmless, a missing one is not.
    for (const k of keys) await files().remove(k).catch(() => {});
    return noContent(reply);
  });

}
