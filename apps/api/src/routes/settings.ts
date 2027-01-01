import type { FastifyInstance } from 'fastify';
import {
  dictionaryItemSchema, dictionaryUpdateSchema, fieldCreateSchema, fieldUpdateSchema, inviteSchema, memberUpdateSchema,
  pipelineCreateSchema, pipelineUpdateSchema, reorderSchema, roleCreateSchema, roleUpdateSchema, stageDeleteSchema, stageSchema,
  stageUpdateSchema, teamSchema, twoStepRequiredSchema, workspaceUpdateSchema, emailSettingsSchema, FIELD_ENTITIES, LOCKABLE_FIELDS, type FieldRules,
} from '@crm/shared';
import { audit } from '../lib/audit.ts';
import { recorded } from '../lib/settingsLog.ts';
import { config } from '../config.ts';
import { q, q1, sql, tx } from '../db/index.ts';
import { INVITE_DAYS, newToken, sha256 } from '../lib/auth.ts';
import { backupState, isFirstWorkspace } from '../lib/backups.ts';
import { serverState } from '../lib/monitor.ts';
import { createPipeline, setRoleGrants } from '../lib/bootstrap.ts';
import { storageStatus } from '../lib/files.ts';
import { AppError, badRequest, notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import { requireAdmin } from '../lib/permissions.ts';
import { camel, camelAll } from '../lib/records.ts';
import { stopTwoStep, twoStepState } from '../lib/twoStep.ts';
import { parse } from '../lib/validate.ts';
import { deliver, inviteMail, mailStatus, queueMail, testMail, twoStepMail, cleanSenderName, fromHeader, workspaceSender } from '../lib/mailer.ts';

type IdParams = { Params: { id: string } };

export async function settingsRoutes(app: FastifyInstance) {
  // ─────────────── Workspace ───────────────
  app.patch('/workspace', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(workspaceUpdateSchema, req.body);
    const row = await recorded(ctx, 'workspace', ctx.workspaceId, (db) => q1(sql`UPDATE workspaces SET
        name = coalesce(${body.name ?? null}, name),
        base_currency = coalesce(${body.baseCurrency ?? null}, base_currency),
        timezone = coalesce(${body.timezone ?? null}, timezone),
        settings = settings
          || CASE WHEN ${body.useLeads ?? null}::boolean IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('useLeads', ${body.useLeads ?? null}::boolean) END
          || CASE WHEN ${body.workingHours ? JSON.stringify(body.workingHours) : null}::jsonb IS NULL THEN '{}'::jsonb
                  ELSE jsonb_build_object('workingHours', ${body.workingHours ? JSON.stringify(body.workingHours) : null}::jsonb) END
      WHERE id = ${ctx.workspaceId} RETURNING id, name, base_currency, timezone, settings - 'webhooks' - 'logo' AS settings`, db)); // never echo the webhook secret
    return camel(row);
  });

  /** Two entries with the same name in one list can't be told apart in menus, filters and reports. */
  const assertNewName = async (taken: Promise<unknown>, what: string, field = 'name') => {
    if (!(await taken)) return;
    const message = `There is already a ${what} with this name`;
    throw badRequest(message, { [field]: message });
  };
  const stageNamed = (pipelineId: number, name: string, but = 0) => q1(sql`SELECT 1 FROM stages WHERE pipeline_id = ${pipelineId} AND lower(name) = lower(${name}) AND id <> ${but}`);

  // ─────────────── Pipelines & stages ───────────────
  app.post('/pipelines', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(pipelineCreateSchema, req.body);
    const id = await recorded(ctx, 'pipeline', (made: number) => made, async (db) => {
      const sort = await q1<{ s: number }>(sql`SELECT coalesce(max(sort),0)+1 AS s FROM pipelines WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${body.entityType}`, db);
      const hasDefault = await q1(sql`SELECT 1 FROM pipelines WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${body.entityType} AND is_default`, db);
      return createPipeline(db, ctx.workspaceId, body.entityType, body.name, !hasDefault, sort!.s);
    });
    return reply.code(201).send({ id });
  });

  app.patch<IdParams>('/pipelines/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(pipelineUpdateSchema, req.body);
    const id = Number(req.params.id);
    return recorded(ctx, 'pipeline', id, async (db) => {
      const p = await q1<{ entity_type: string }>(sql`SELECT entity_type FROM pipelines WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
      if (!p) throw notFound('Pipeline');
      if (body.isDefault) await q(sql`UPDATE pipelines SET is_default = false WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${p.entity_type}`, db);
      if (body.allowedRoleIds) {
        const ids = [...new Set(body.allowedRoleIds)];
        const ok = await q(sql`SELECT id FROM roles WHERE workspace_id = ${ctx.workspaceId} AND id = ANY(${ids})`, db);
        if (ok.length !== ids.length) throw badRequest('Role not found', { allowedRoleIds: 'Unknown role' });
      }
      const access = body.allowedRoleIds === undefined ? sql`allowed_role_ids`
        : body.allowedRoleIds === null ? sql`NULL` : sql`${[...new Set(body.allowedRoleIds)]}::bigint[]`;
      const row = await q1(sql`UPDATE pipelines SET name = coalesce(${body.name ?? null}, name), allowed_role_ids = ${access},
        is_default = CASE WHEN ${body.isDefault ?? null}::boolean THEN true ELSE is_default END WHERE id = ${id} RETURNING *`, db);
      return camel(row);
    });
  });

  app.delete<IdParams>('/pipelines/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const id = Number(req.params.id);
    const p = await q1<{ is_default: boolean; entity_type: string }>(sql`SELECT is_default, entity_type FROM pipelines WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!p) throw notFound('Pipeline');
    if (p.is_default) throw badRequest('The default pipeline cannot be deleted. Make another pipeline the default first.');
    const used = await q1<{ n: number }>(sql`SELECT ((SELECT count(*) FROM deals WHERE pipeline_id = ${id}) + (SELECT count(*) FROM leads WHERE pipeline_id = ${id}))::int AS n`);
    if (used!.n > 0) throw badRequest(`This pipeline still has ${used!.n} records (including deleted ones). Move them first.`);
    await recorded(ctx, 'pipeline', id, (db) => q(sql`DELETE FROM pipelines WHERE id = ${id}`, db));
    return reply.code(204).send();
  });

  app.post<IdParams>('/pipelines/:id/stages', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(stageSchema, req.body);
    const id = Number(req.params.id);
    const p = await q1(sql`SELECT 1 FROM pipelines WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!p) throw notFound('Pipeline');
    if (body.kind === 'won' && (await q1(sql`SELECT 1 FROM stages WHERE pipeline_id = ${id} AND kind = 'won'`))) throw badRequest('A pipeline can have only one won stage', { kind: 'Already has a won stage' });
    await assertNewName(stageNamed(id, body.name), 'stage');
    // New open stages go before the closed stages.
    const sort = body.kind === 'open'
      ? (await q1<{ s: number }>(sql`SELECT coalesce(max(sort) FILTER (WHERE kind = 'open'), -1) + 1 AS s FROM stages WHERE pipeline_id = ${id}`))!.s
      : (await q1<{ s: number }>(sql`SELECT coalesce(max(sort), -1) + 1 AS s FROM stages WHERE pipeline_id = ${id}`))!.s;
    const row = await recorded(ctx, 'stage', (made: { id: number }) => made.id, async (db) => {
      await q(sql`UPDATE stages SET sort = sort + 1 WHERE pipeline_id = ${id} AND sort >= ${sort}`, db);
      return (await q1<{ id: number }>(sql`INSERT INTO stages (pipeline_id, name, color, kind, probability, rot_days, sort)
        VALUES (${id}, ${body.name}, ${body.color}, ${body.kind}, ${body.probability ?? null}, ${body.rotDays ?? null}, ${sort}) RETURNING *`, db))!;
    });
    return reply.code(201).send(camel(row));
  });

  app.patch<IdParams>('/stages/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(stageUpdateSchema, req.body);
    const id = Number(req.params.id);
    const s = await q1<{ pipeline_id: number; kind: string }>(sql`SELECT s.pipeline_id, s.kind FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.id = ${id} AND p.workspace_id = ${ctx.workspaceId}`);
    if (!s) throw notFound('Stage');
    if (body.kind && body.kind !== s.kind) {
      const n = await q1<{ n: number }>(sql`SELECT ((SELECT count(*) FROM deals WHERE stage_id = ${id}) + (SELECT count(*) FROM leads WHERE stage_id = ${id}))::int AS n`);
      if (n!.n > 0) throw badRequest('You can’t change the type of a stage that has records in it');
      if (body.kind === 'won' && (await q1(sql`SELECT 1 FROM stages WHERE pipeline_id = ${s.pipeline_id} AND kind = 'won'`))) throw badRequest('A pipeline can have only one won stage');
    }
    if (body.name) await assertNewName(stageNamed(s.pipeline_id, body.name, id), 'stage');
    const row = await recorded(ctx, 'stage', id, (db) => q1(sql`UPDATE stages SET name = coalesce(${body.name ?? null}, name), color = coalesce(${body.color ?? null}, color),
      kind = coalesce(${body.kind ?? null}, kind),
      probability = CASE WHEN ${body.probability !== undefined} THEN ${body.probability ?? null}::smallint ELSE probability END,
      rot_days = CASE WHEN ${body.rotDays !== undefined} THEN ${body.rotDays ?? null}::int ELSE rot_days END
      WHERE id = ${id} RETURNING *`, db));
    return camel(row);
  });

  app.post<IdParams>('/pipelines/:id/stages/reorder', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(reorderSchema, req.body);
    const id = Number(req.params.id);
    await recorded(ctx, 'pipeline', id, async (db) => {
      const stages = await q<{ id: number }>(sql`SELECT s.id FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.pipeline_id = ${id} AND p.workspace_id = ${ctx.workspaceId}`, db);
      const known = new Set(stages.map((s) => s.id));
      if (body.ids.length !== known.size || body.ids.some((x) => !known.has(x))) throw badRequest('Provide every stage of the pipeline exactly once');
      for (const [i, sid] of body.ids.entries()) await q(sql`UPDATE stages SET sort = ${i} WHERE id = ${sid}`, db);
    });
    return { ok: true };
  });

  app.delete<IdParams>('/stages/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(stageDeleteSchema, req.body ?? {});
    const id = Number(req.params.id);
    await recorded(ctx, 'stage', id, async (db, say) => {
      const s = await q1<{ pipeline_id: number; kind: string }>(sql`SELECT s.pipeline_id, s.kind FROM stages s JOIN pipelines p ON p.id = s.pipeline_id WHERE s.id = ${id} AND p.workspace_id = ${ctx.workspaceId}`, db);
      if (!s) throw notFound('Stage');
      const openCount = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM stages WHERE pipeline_id = ${s.pipeline_id} AND kind = 'open'`, db);
      if (s.kind === 'open' && openCount!.n <= 1) throw badRequest('A pipeline needs at least one open stage');
      if (s.kind === 'won') throw badRequest('The won stage cannot be deleted');
      const used = await q1<{ n: number }>(sql`SELECT ((SELECT count(*) FROM deals WHERE stage_id = ${id}) + (SELECT count(*) FROM leads WHERE stage_id = ${id}))::int AS n`, db);
      if (used!.n > 0) {
        if (!body.moveToStageId) throw badRequest(`This stage has ${used!.n} records. Choose a stage to move them to.`, { moveToStageId: 'Required' });
        const target = await q1<{ kind: string; name: string }>(sql`SELECT kind, name FROM stages WHERE id = ${body.moveToStageId} AND pipeline_id = ${s.pipeline_id} AND id <> ${id}`, db);
        if (!target) throw badRequest('Target stage must be another stage in the same pipeline');
        say[`${used!.n} ${used!.n === 1 ? 'record' : 'records'} moved to`] = target.name;
        await q(sql`UPDATE deals SET stage_id = ${body.moveToStageId}, status = ${target.kind}, previous_stage_id = NULL WHERE stage_id = ${id}`, db);
        await q(sql`UPDATE leads SET stage_id = ${body.moveToStageId}, status = ${target.kind} WHERE stage_id = ${id}`, db);
      }
      await q(sql`UPDATE deals SET previous_stage_id = NULL WHERE previous_stage_id = ${id}`, db);
      await q(sql`UPDATE field_definitions SET required_stage_ids = array_remove(required_stage_ids, ${id}::bigint) WHERE workspace_id = ${ctx.workspaceId}`, db);
      await q(sql`DELETE FROM stages WHERE id = ${id}`, db);
    });
    return reply.code(204).send();
  });

  // ─────────────── Custom fields ───────────────
  app.post('/fields', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(fieldCreateSchema, req.body);
    if (['select', 'multiselect'].includes(body.type) && body.options.length === 0) throw badRequest('Add at least one option', { options: 'Required' });
    if (body.required === 'from_stage' && body.requiredStageIds.length === 0) throw badRequest('Choose at least one stage', { requiredStageIds: 'Required' });
    if (body.required === 'from_stage' && !['lead', 'deal'].includes(body.entityType)) throw badRequest('Only leads and deals have stages');
    const key = body.key ?? (body.label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40) || 'field');
    const exists = await q1(sql`SELECT 1 FROM field_definitions WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${body.entityType} AND key = ${key}`);
    const finalKey = exists ? `${key.slice(0, 34)}_${Date.now().toString(36).slice(-5)}` : key;
    const row = await recorded(ctx, 'field', (made: { id: number } | undefined) => made!.id, (db) => q1<{ id: number }>(sql`INSERT INTO field_definitions (workspace_id, entity_type, key, label, type, options, required, required_stage_ids, help_text, sort)
      VALUES (${ctx.workspaceId}, ${body.entityType}, ${finalKey}, ${body.label}, ${body.type}, ${JSON.stringify(body.options)}::jsonb, ${body.required},
              ${body.requiredStageIds}, ${body.helpText ?? null},
              (SELECT coalesce(max(sort),0)+1 FROM field_definitions WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${body.entityType}))
      RETURNING *`, db));
    return reply.code(201).send(camel(row));
  });

  app.patch<IdParams>('/fields/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(fieldUpdateSchema, req.body);
    const id = Number(req.params.id);
    const f = await q1<{ type: string; entity_type: string }>(sql`SELECT type, entity_type FROM field_definitions WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!f) throw notFound('Field');
    if (body.options && ['select', 'multiselect'].includes(f.type) && body.options.length === 0) throw badRequest('Add at least one option');
    if (body.required === 'from_stage' && (!body.requiredStageIds || body.requiredStageIds.length === 0)) throw badRequest('Choose at least one stage', { requiredStageIds: 'Required' });
    const row = await recorded(ctx, 'field', id, (db) => q1(sql`UPDATE field_definitions SET
      label = coalesce(${body.label ?? null}, label),
      options = coalesce(${body.options ? JSON.stringify(body.options) : null}::jsonb, options),
      required = coalesce(${body.required ?? null}, required),
      required_stage_ids = coalesce(${body.requiredStageIds ?? null}::bigint[], required_stage_ids),
      help_text = CASE WHEN ${body.helpText !== undefined} THEN ${body.helpText ?? null} ELSE help_text END,
      is_active = coalesce(${body.isActive ?? null}, is_active)
      WHERE id = ${id} RETURNING *`, db));
    return camel(row);
  });

  app.post('/fields/reorder', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(reorderSchema, req.body);
    await tx(async (db) => {
      for (const [i, id] of body.ids.entries()) await q(sql`UPDATE field_definitions SET sort = ${i} WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
    });
    return { ok: true };
  });

  // ─────────────── Dictionaries ───────────────
  app.post('/dictionaries', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(dictionaryItemSchema, req.body);
    await assertNewName(q1(sql`SELECT 1 FROM dictionary_items WHERE workspace_id = ${ctx.workspaceId} AND kind = ${body.kind} AND lower(label) = lower(${body.label})`), 'choice', 'label');
    const row = await recorded(ctx, 'list_choice', (made: { id: number } | undefined) => made!.id, (db) => q1<{ id: number }>(sql`INSERT INTO dictionary_items (workspace_id, kind, label, sort)
      VALUES (${ctx.workspaceId}, ${body.kind}, ${body.label}, (SELECT coalesce(max(sort),0)+1 FROM dictionary_items WHERE workspace_id = ${ctx.workspaceId} AND kind = ${body.kind}))
      RETURNING *`, db));
    return reply.code(201).send(camel(row));
  });
  app.patch<IdParams>('/dictionaries/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(dictionaryUpdateSchema, req.body);
    if (body.label) {
      await assertNewName(q1(sql`SELECT 1 FROM dictionary_items o JOIN dictionary_items d ON d.workspace_id = o.workspace_id AND d.kind = o.kind AND d.id <> o.id
        WHERE o.id = ${Number(req.params.id)} AND o.workspace_id = ${ctx.workspaceId} AND lower(d.label) = lower(${body.label})`), 'choice', 'label');
    }
    const row = await recorded(ctx, 'list_choice', Number(req.params.id), (db) => q1(sql`UPDATE dictionary_items SET label = coalesce(${body.label ?? null}, label), is_active = coalesce(${body.isActive ?? null}, is_active)
      WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} RETURNING *`, db));
    if (!row) throw notFound('Item');
    return camel(row);
  });

  // ─────────────── Users & invitations ───────────────
  app.post('/users/invite', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(inviteSchema, req.body);
    const role = await q1(sql`SELECT 1 FROM roles WHERE id = ${body.roleId} AND workspace_id = ${ctx.workspaceId}`);
    if (!role) throw badRequest('Role not found', { roleId: 'Invalid role' });
    const token = newToken();
    const inviteUrl = `${config.appUrl}/invite/${token}`;
    await recorded(ctx, 'user', (made: number) => made, async (db) => {
      let user = await q1<{ id: number }>(sql`SELECT id FROM users WHERE email = ${body.email}`, db);
      user ??= await q1<{ id: number }>(sql`INSERT INTO users (email, name) VALUES (${body.email}, ${body.name}) RETURNING id`, db);
      const m = await q1<{ status: string }>(sql`SELECT status FROM memberships WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${user!.id}`, db);
      if (m && m.status !== 'invited') throw badRequest('This person is already a member', { email: 'Already a member' });
      await q(sql`INSERT INTO memberships (workspace_id, user_id, role_id, status, invite_token_hash, invite_expires_at, invited_by)
        VALUES (${ctx.workspaceId}, ${user!.id}, ${body.roleId}, 'invited', ${sha256(token)}, now() + make_interval(days => ${INVITE_DAYS}), ${ctx.userId})
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, invite_token_hash = EXCLUDED.invite_token_hash, invite_expires_at = EXCLUDED.invite_expires_at`, db);
      // Queued in the same transaction: the email only goes out if the invitation was saved.
      const ws = await q1<{ name: string }>(sql`SELECT name FROM workspaces WHERE id = ${ctx.workspaceId}`, db);
      await queueMail({ ...inviteMail({ to: body.email, name: body.name, workspace: ws!.name, inviter: ctx.userName, url: inviteUrl }), fromName: await workspaceSender(ctx.workspaceId, db) },
        db, { workspaceId: ctx.workspaceId });
      return user!.id;
    });
    // The link is a secret: it is returned to the admin (to share by hand if needed) but never written to the log.
    req.log.info('invitation created');
    return reply.code(201).send({ inviteUrl, emailed: mailStatus().delivers });
  });

  // Cancel a pending invitation: the link stops working and the person leaves the member list.
  app.delete<IdParams>('/users/:id/invite', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const userId = Number(req.params.id);
    await recorded(ctx, 'user', userId, async (db) => {
      const m = await q1<{ status: string }>(sql`SELECT status FROM memberships WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${userId} FOR UPDATE`, db);
      if (!m) throw notFound('User');
      if (m.status !== 'invited') throw badRequest('This person has already joined; disable them instead');
      await q(sql`DELETE FROM memberships WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${userId}`, db);
    });
    return reply.code(204).send();
  });

  app.patch<IdParams>('/users/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(memberUpdateSchema, req.body);
    const userId = Number(req.params.id);
    if (userId === ctx.userId && (body.status === 'disabled' || body.roleId)) {
      const r = body.roleId ? await q1<{ is_admin: boolean }>(sql`SELECT is_admin FROM roles WHERE id = ${body.roleId}`) : null;
      if (body.status === 'disabled' || (r && !r.is_admin)) throw badRequest('You can’t remove your own admin access');
    }
    if (body.roleId && !(await q1(sql`SELECT 1 FROM roles WHERE id = ${body.roleId} AND workspace_id = ${ctx.workspaceId}`))) throw badRequest('Role not found');
    return recorded(ctx, 'user', userId, async (db) => {
      const row = await q1(sql`UPDATE memberships SET role_id = coalesce(${body.roleId ?? null}, role_id),
        status = CASE WHEN status = 'invited' THEN status ELSE coalesce(${body.status ?? null}, status) END
        WHERE workspace_id = ${ctx.workspaceId} AND user_id = ${userId} RETURNING *`, db);
      if (!row) throw notFound('User');
      if (body.status === 'disabled') {
        await q(sql`DELETE FROM sessions WHERE user_id = ${userId} AND workspace_id = ${ctx.workspaceId}`, db);
        await q(sql`DELETE FROM user_telegram WHERE user_id = ${userId} AND workspace_id = ${ctx.workspaceId}`, db);
        await q(sql`DELETE FROM telegram_link_codes WHERE user_id = ${userId} AND workspace_id = ${ctx.workspaceId}`, db);
        await q(sql`DELETE FROM calendar_links WHERE user_id = ${userId} AND workspace_id = ${ctx.workspaceId}`, db);
        await q(sql`DELETE FROM outside_calendars WHERE user_id = ${userId} AND workspace_id = ${ctx.workspaceId}`, db);
      }
      return camel(row);
    });
  });

  /** Who has two-step sign-in on. An admin may turn it off for someone who lost their phone, but only if this is their only workspace. */
  const alsoElsewhere = sql`EXISTS (SELECT 1 FROM memberships o WHERE o.user_id = m.user_id AND o.workspace_id <> m.workspace_id AND o.status <> 'invited')`;
  app.get('/users/two-step', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const w = await q1<{ required: boolean }>(sql`SELECT settings @> '{"requireTwoStep": true}' AS required FROM workspaces WHERE id = ${ctx.workspaceId}`);
    return { required: w!.required, data: camelAll(await q(sql`SELECT m.user_id FROM memberships m JOIN two_step t ON t.user_id = m.user_id AND t.enabled_at IS NOT NULL
      WHERE m.workspace_id = ${ctx.workspaceId} AND m.status <> 'invited'`)) };
  });
  /** Makes it compulsory: whoever doesn't have it can only set it up, from their next click on. */
  app.put('/users/two-step', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const { required } = parse(twoStepRequiredSchema, req.body);
    if (required && !(await twoStepState(ctx.userId)).on) throw new AppError(409, 'TWO_STEP_FIRST', 'Set up two-step sign-in for yourself first, under Your account');
    await tx(async (db) => {
      const changed = await q1(sql`UPDATE workspaces SET settings = settings || jsonb_build_object('requireTwoStep', ${required}::boolean)
        WHERE id = ${ctx.workspaceId} AND (settings @> '{"requireTwoStep": true}') <> ${required} RETURNING 1`, db);
      if (changed) await audit(db, ctx, 'workspace', ctx.workspaceId, required ? 'two_step_required' : 'two_step_optional');
    });
    return { required };
  });
  app.post<IdParams>('/users/:id/two-step/off', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const userId = Number(req.params.id);
    if (userId === ctx.userId) throw badRequest('Turn it off for yourself under Your account');
    await tx(async (db) => {
      const u = await q1<{ name: string; email: string; elsewhere: boolean }>(sql`SELECT u.name, u.email, ${alsoElsewhere} AS elsewhere
        FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ${ctx.workspaceId} AND m.user_id = ${userId} AND m.status <> 'invited'`, db);
      if (!u) throw notFound('User');
      if (u.elsewhere) throw new AppError(409, 'NOT_YOURS_ALONE', 'This account isn’t only yours to change. They can sign in with a recovery code, or whoever runs the server can turn it off.');
      if (!(await stopTwoStep(userId, db))) throw badRequest('Two-step sign-in is not on for this person');
      await audit(db, ctx, 'user', userId, 'two_step_turned_off');
      await queueMail(twoStepMail({ to: u.email, name: u.name, on: false, by: ctx.userName, url: `${config.appUrl}/settings/account` }), db, { workspaceId: ctx.workspaceId });
    });
    return { ok: true };
  });

  // ─────────────── File storage (read-only status; configured by the server administrator) ───────────────
  app.get('/settings/files', async (req) => {
    requireAdmin(ctxOf(req));
    return { ...storageStatus(), maxBytes: config.files.maxBytes };
  });

  // ─────────────── The server itself (read-only status, see lib/monitor.ts) ───────────────
  app.get('/settings/server', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    if (!(await isFirstWorkspace(ctx.workspaceId))) return { shown: false };
    return { shown: true, ...(await serverState()), startedAt: new Date(Date.now() - process.uptime() * 1000) };
  });

  // ─────────────── The server's backups (read-only status, see lib/backups.ts) ───────────────
  app.get('/settings/backups', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    if (!(await isFirstWorkspace(ctx.workspaceId))) return { shown: false };
    const s = await backupState();
    return { shown: config.isProd || s.last !== null || s.error !== null, status: s.status, last: s.last ? camel(s.last) : null, error: s.error, copy: s.copy, coversFiles: config.files.storage === 'disk' };
  });

  // ─────────────── Email delivery (status + test) ───────────────
  const emailView = async (workspaceId: number) => {
    const senderName = await workspaceSender(workspaceId);
    const failed = await q1<{ n: number }>(sql`SELECT count(*)::int AS n FROM jobs WHERE type = 'email.send' AND status = 'failed' AND workspace_id = ${workspaceId}`);
    return { ...mailStatus(), senderName, fromHeader: fromHeader(senderName), failedCount: failed?.n ?? 0 };
  };
  app.get('/settings/email', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    return emailView(ctx.workspaceId);
  });
  app.put('/settings/email', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(emailSettingsSchema, req.body);
    const name = body.senderName ? cleanSenderName(body.senderName) : '';
    await recorded(ctx, 'workspace', ctx.workspaceId, (db) => q(sql`UPDATE workspaces SET settings = CASE WHEN ${name} = '' THEN settings - 'emailSenderName'
      ELSE settings || jsonb_build_object('emailSenderName', ${name}::text) END WHERE id = ${ctx.workspaceId}`, db));
    return emailView(ctx.workspaceId);
  });
  // Failed deliveries of this workspace's emails (kept 14 days), newest first. Recipients and subjects only — never bodies.
  app.get('/settings/email/failures', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const rows = await q(sql`SELECT id, payload->>'to' AS "to", payload->>'subject' AS subject, last_error AS error, attempts, created_at
      FROM jobs WHERE type = 'email.send' AND status = 'failed' AND workspace_id = ${ctx.workspaceId} ORDER BY id DESC LIMIT 50`);
    return { data: camelAll(rows) };
  });
  app.post<IdParams>('/settings/email/failures/:id/retry', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const row = await q1(sql`UPDATE jobs SET status = 'pending', attempts = 0, last_error = NULL, run_at = now(), locked_at = NULL
      WHERE id = ${Number(req.params.id)} AND type = 'email.send' AND status = 'failed' AND workspace_id = ${ctx.workspaceId} RETURNING id`);
    if (!row) throw notFound('Failed email');
    return { ok: true };
  });
  app.post('/settings/email/test', { config: { rateLimit: { max: config.isTest ? 1000 : 5, timeWindow: '1 minute' } } }, async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const ws = await q1<{ name: string }>(sql`SELECT name FROM workspaces WHERE id = ${ctx.workspaceId}`);
    try { await deliver({ ...testMail({ to: ctx.email, workspace: ws!.name }), fromName: await workspaceSender(ctx.workspaceId) }); } catch (e) {
      req.log.warn({ err: e }, 'test email failed');
      throw new AppError(502, 'EMAIL_FAILED', `The mail server did not accept the message: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
    return { ...(await emailView(ctx.workspaceId)), to: ctx.email };
  });

  // ─────────────── Roles ───────────────
  /** Standard fields may only be read-only (hiding them would leak through totals); unknown fields are dropped. */
  const cleanRules = (rules: FieldRules | undefined): FieldRules => {
    const out: FieldRules = {};
    for (const entity of FIELD_ENTITIES) {
      for (const [field, rule] of Object.entries(rules?.[entity] ?? {})) {
        const std = LOCKABLE_FIELDS[entity].some((f) => f.key === field);
        if (!std && !field.startsWith('custom.')) throw badRequest(`Unknown field "${field}"`, { fieldRules: 'Unknown field' });
        if (std && rule === 'hidden') throw badRequest(`Standard fields can be read-only but not hidden ("${field}")`, { fieldRules: 'Invalid rule' });
        (out[entity] ??= {})[field] = rule;
      }
    }
    return out;
  };
  app.get('/roles', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const roles = await q<{ id: number }>(sql`SELECT r.id, r.name, r.is_admin, r.is_system, r.field_rules,
      (SELECT count(*)::int FROM memberships m WHERE m.role_id = r.id) AS member_count FROM roles r WHERE r.workspace_id = ${ctx.workspaceId} ORDER BY r.id`);
    const grants = await q<{ role_id: number; entity: string; action: string; scope: string }>(sql`SELECT g.role_id, g.entity, g.action, g.scope FROM role_grants g
      JOIN roles r ON r.id = g.role_id WHERE r.workspace_id = ${ctx.workspaceId}`);
    return {
      data: camelAll(roles).map((r) => {
        const out: Record<string, Record<string, string>> = {};
        for (const g of grants.filter((x) => x.role_id === (r as { id: number }).id)) (out[g.entity] ??= {})[g.action] = g.scope;
        return { ...r, grants: out };
      }),
    };
  });
  app.post('/roles', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(roleCreateSchema, req.body);
    const id = await recorded(ctx, 'role', (made: number) => made, async (db) => {
      const r = await q1<{ id: number }>(sql`INSERT INTO roles (workspace_id, name, field_rules) VALUES (${ctx.workspaceId}, ${body.name}, ${JSON.stringify(cleanRules(body.fieldRules))}::jsonb) RETURNING id`, db);
      await setRoleGrants(db, r!.id, body.grants);
      return r!.id;
    });
    return reply.code(201).send({ id });
  });
  /** The same rights under a new name: grants, field rules, and the pipelines that are only for some roles. */
  app.post<IdParams>('/roles/:id/copy', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const from = Number(req.params.id);
    const made = await recorded(ctx, 'role', (role: { id: number; name: string }) => role.id, async (db, say) => {
      const role = await q1<{ name: string; is_admin: boolean }>(sql`SELECT name, is_admin FROM roles WHERE id = ${from} AND workspace_id = ${ctx.workspaceId}`, db);
      if (!role) throw notFound('Role');
      if (role.is_admin) throw badRequest('The Admin role can’t be copied: it always has full access');
      const taken = new Set((await q<{ name: string }>(sql`SELECT name FROM roles WHERE workspace_id = ${ctx.workspaceId}`, db)).map((r) => r.name));
      const base = role.name.slice(0, 45);
      let name = `${base} (copy)`;
      for (let n = 2; taken.has(name); n++) name = `${base} (copy ${n})`;
      const row = (await q1<{ id: number }>(sql`INSERT INTO roles (workspace_id, name, field_rules) SELECT workspace_id, ${name}, field_rules FROM roles WHERE id = ${from} RETURNING id`, db))!;
      await q(sql`INSERT INTO role_grants (role_id, entity, action, scope) SELECT ${row.id}, entity, action, scope FROM role_grants WHERE role_id = ${from}`, db);
      await q(sql`UPDATE pipelines SET allowed_role_ids = allowed_role_ids || ${row.id}::bigint WHERE workspace_id = ${ctx.workspaceId} AND ${from}::bigint = ANY(allowed_role_ids)`, db);
      say['Copied from'] = role.name;
      return { id: row.id, name };
    });
    return reply.code(201).send(made);
  });
  app.patch<IdParams>('/roles/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(roleUpdateSchema, req.body);
    const id = Number(req.params.id);
    const role = await q1<{ is_admin: boolean }>(sql`SELECT is_admin FROM roles WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!role) throw notFound('Role');
    if (role.is_admin && (body.grants || body.fieldRules)) throw badRequest('The Admin role always has full access');
    await recorded(ctx, 'role', id, async (db) => {
      if (body.name) await q(sql`UPDATE roles SET name = ${body.name} WHERE id = ${id}`, db);
      if (body.grants) await setRoleGrants(db, id, body.grants);
      if (body.fieldRules) await q(sql`UPDATE roles SET field_rules = ${JSON.stringify(cleanRules(body.fieldRules))}::jsonb WHERE id = ${id}`, db);
    });
    return { ok: true };
  });
  app.delete<IdParams>('/roles/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const id = Number(req.params.id);
    const role = await q1<{ is_system: boolean; n: number }>(sql`SELECT is_system, (SELECT count(*)::int FROM memberships WHERE role_id = ${id}) AS n
      FROM roles WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!role) throw notFound('Role');
    if (role.is_system) throw badRequest('Built-in roles cannot be deleted');
    if (role.n > 0) throw badRequest('Move members to another role before deleting this one');
    await recorded(ctx, 'role', id, (db) => q(sql`DELETE FROM roles WHERE id = ${id}`, db));
    return reply.code(204).send();
  });

  // ─────────────── Teams ───────────────
  async function saveMembers(db: Parameters<typeof q>[1], teamId: number, ws: number, ids: number[]) {
    await q(sql`DELETE FROM team_members WHERE team_id = ${teamId}`, db);
    const valid = await q<{ user_id: number }>(sql`SELECT user_id FROM memberships WHERE workspace_id = ${ws} AND user_id = ANY(${ids})`, db);
    for (const v of valid) await q(sql`INSERT INTO team_members (team_id, user_id) VALUES (${teamId}, ${v.user_id})`, db);
  }
  app.post('/teams', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(teamSchema, req.body);
    const id = await recorded(ctx, 'team', (made: number) => made, async (db) => {
      const t = await q1<{ id: number }>(sql`INSERT INTO teams (workspace_id, name) VALUES (${ctx.workspaceId}, ${body.name}) RETURNING id`, db);
      await saveMembers(db, t!.id, ctx.workspaceId, body.memberIds);
      return t!.id;
    });
    return reply.code(201).send({ id });
  });
  app.patch<IdParams>('/teams/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(teamSchema.partial(), req.body);
    const id = Number(req.params.id);
    await recorded(ctx, 'team', id, async (db) => {
      const t = await q1(sql`SELECT 1 FROM teams WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`, db);
      if (!t) throw notFound('Team');
      if (body.name) await q(sql`UPDATE teams SET name = ${body.name} WHERE id = ${id}`, db);
      if (body.memberIds) await saveMembers(db, id, ctx.workspaceId, body.memberIds);
    });
    return { ok: true };
  });
  app.delete<IdParams>('/teams/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    await recorded(ctx, 'team', Number(req.params.id), (db) => q(sql`DELETE FROM teams WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`, db));
    return reply.code(204).send();
  });

  // ─────────────── "Get started" on Home: for admins of a new workspace, ticked off by what is really there ───────────────
  app.get('/get-started', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const r = (await q1<{ show: boolean; customers: boolean; deal: boolean; details: boolean; team: boolean; chat: boolean }>(sql`SELECT
        w.created_at > now() - interval '60 days' AND NOT w.settings ? 'getStartedHidden' AS show,
        EXISTS (SELECT 1 FROM contacts WHERE workspace_id = w.id) OR EXISTS (SELECT 1 FROM companies WHERE workspace_id = w.id) AS customers,
        EXISTS (SELECT 1 FROM deals WHERE workspace_id = w.id) AS deal,
        coalesce(w.settings->'documents'->>'companyDetails', '') <> '' AS details,
        (SELECT count(*) > 1 FROM memberships WHERE workspace_id = w.id) AS team,
        EXISTS (SELECT 1 FROM channels WHERE workspace_id = w.id) AS chat
      FROM workspaces w WHERE w.id = ${ctx.workspaceId}`))!;
    const steps = (['customers', 'deal', 'details', 'team', 'chat'] as const).map((key) => ({ key, done: r[key] }));
    return { show: r.show && steps.some((s) => !s.done), steps };
  });
  /** For every admin of the workspace. */
  app.post('/get-started/hide', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    await q(sql`UPDATE workspaces SET settings = settings || '{"getStartedHidden": true}'::jsonb WHERE id = ${ctx.workspaceId}`);
    return { ok: true };
  });
}
