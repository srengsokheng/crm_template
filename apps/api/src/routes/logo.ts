/**
 * The shop's logo (lib/logo.ts).
 *   GET    /settings/logo                what is set (admins)
 *   PUT    /settings/logo?fileName=      the picture as raw bytes, Content-Type: image/png; replaces the old one (admins)
 *   DELETE /settings/logo                (admins)
 *   GET    /public/logo/:id              the picture, for customers' pages: no sign-in, a random address
 */
import type { FastifyInstance } from 'fastify';
import { config } from '../config.ts';
import { q, q1, sql, type Db } from '../db/index.ts';
import { AppError, notFound } from '../lib/errors.ts';
import { files, newStorageKey } from '../lib/files.ts';
import { ctxOf } from '../lib/http.ts';
import { LOGO_MAX_BYTES, logoForPages, logoSetting, readLogo, type LogoSetting } from '../lib/logo.ts';
import { requireAdmin } from '../lib/permissions.ts';
import { recorded } from '../lib/settingsLog.ts';
import { cleanFileName } from './attachments.ts';

const present = (l: LogoSetting | null) => ({ logo: l && { ...logoForPages(l)!, name: l.name } });
/** The logo in use now, locked until the change is done so that two changes at once can't leave a file behind. */
const inUse = async (workspaceId: number, db: Db) =>
  (await q1<{ logo: LogoSetting | null }>(sql`SELECT settings->'logo' AS logo FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`, db))?.logo ?? null;

export async function logoRoutes(app: FastifyInstance) {
  // Raw pictures are only accepted by this plugin's routes.
  app.addContentTypeParser('image/png', { parseAs: 'buffer', bodyLimit: LOGO_MAX_BYTES }, (_req, body, done) => done(null, body));

  app.get('/settings/logo', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    return present(await logoSetting(ctx.workspaceId));
  });

  app.put<{ Querystring: { fileName?: string } }>('/settings/logo', { bodyLimit: LOGO_MAX_BYTES, config: { rateLimit: { max: config.isTest ? 1000 : 20, timeWindow: '1 minute' } } }, async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, 'UNSUPPORTED', 'Upload the logo as image/png');
    const { width, height, png } = readLogo(req.body);
    const logo: LogoSetting = { key: newStorageKey(ctx.workspaceId), name: cleanFileName(String(req.query.fileName ?? 'logo.png')), width, height };
    const old = await recorded(ctx, 'workspace', ctx.workspaceId, async (db, say) => {
      const before = await inUse(ctx.workspaceId, db);
      if (before?.name === logo.name) say['Logo replaced'] = logo.name; // reads the same, but is another picture
      await q(sql`UPDATE workspaces SET settings = settings || jsonb_build_object('logo', ${JSON.stringify(logo)}::jsonb) WHERE id = ${ctx.workspaceId}`, db);
      await files().put(logo.key, png); // inside the transaction: if storage fails, nothing has changed
      return before;
    });
    if (old) await files().remove(old.key).catch((e: unknown) => req.log.warn({ err: e }, 'the old logo file could not be deleted'));
    return present(logo);
  });

  app.delete('/settings/logo', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const old = await recorded(ctx, 'workspace', ctx.workspaceId, async (db) => {
      const before = await inUse(ctx.workspaceId, db);
      if (before) await q(sql`UPDATE workspaces SET settings = settings - 'logo' WHERE id = ${ctx.workspaceId}`, db);
      return before;
    });
    if (old) await files().remove(old.key).catch((e: unknown) => req.log.warn({ err: e }, 'the old logo file could not be deleted'));
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/public/logo/:id', { config: { rateLimit: { max: config.isTest ? 1000 : 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { id } = req.params;
    const row = /^[0-9a-f-]{36}$/.test(id)
      ? await q1<{ key: string }>(sql`SELECT settings #>> '{logo,key}' AS key FROM workspaces WHERE settings #>> '{logo,key}' = id || '/' || ${id}`) : undefined;
    const data = row && await files().get(row.key);
    if (!data) throw notFound('Logo');
    return reply.header('content-type', 'image/png')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'public, max-age=31536000, immutable') // a new logo has a new address
      .send(data);
  });
}
