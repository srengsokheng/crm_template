import type { FastifyInstance } from 'fastify';
import { automationRuleSchema, automationRuleUpdateSchema, ruleErrors, webhookSettingsSchema, wrongHost } from '@crm/shared';
import { pool, q, q1, sql, type Db } from '../db/index.ts';
import { feedCursorColumn, feedQuery, feedResult, feedWhere } from '../lib/list.ts';
import { loadRecordForView } from './activities.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { ctxOf } from '../lib/http.ts';
import type { Ctx } from '../lib/context.ts';
import { loadDefs, mergeCustom } from '../lib/customFields.ts';
import { requireAdmin } from '../lib/permissions.ts';
import { assertMembers, assertRefs, camel, camelAll } from '../lib/records.ts';
import { recorded } from '../lib/settingsLog.ts';
import { parse } from '../lib/validate.ts';
import { checkWebhookUrl, deliverWebhook, newWebhookSecret, normaliseHost, type Delivery } from '../lib/webhooks.ts';
import { logDelivery, personNamed } from '../automation/engine.ts';
import { config } from '../config.ts';

type IdParams = { Params: { id: string } };

/** Built-in fields that can trigger "When a field changes" rules (audit change keys). */
export const TRIGGER_FIELDS: Record<'deal' | 'lead', string[]> = {
  deal: ['amount', 'title', 'owner_id', 'expected_close_date', 'probability', 'company_id', 'source_id', 'deal_type_id', 'visibility', 'description'],
  lead: ['amount', 'title', 'owner_id', 'source_id', 'company_name', 'first_name', 'last_name', 'visibility', 'description'],
};

/** Said next to the field; the message is the same, so the form doesn't repeat it in a toast. */
const wrong = (field: string, message: string) => badRequest(message, { [field]: message });

async function validateRule(ctx: Ctx, r: { entityType?: string; pipelineId?: number; stageId?: number | null; action?: string; config?: Record<string, unknown>; trigger?: string; triggerField?: string | null }) {
  if (r.trigger === 'field_changed') {
    if (!r.triggerField) throw wrong('triggerField', 'Choose the field that triggers this rule');
    if (r.triggerField.startsWith('custom.')) {
      const f = await q1(sql`SELECT 1 FROM field_definitions WHERE workspace_id = ${ctx.workspaceId} AND entity_type = ${r.entityType ?? ''} AND key = ${r.triggerField.slice(7)}`);
      if (!f) throw badRequest('Unknown custom field', { triggerField: 'Invalid' });
    } else if (!TRIGGER_FIELDS[r.entityType as 'deal' | 'lead']?.includes(r.triggerField)) throw badRequest('This field cannot trigger rules', { triggerField: 'Invalid' });
    // A rule that changes the field it listens to would only trigger itself.
    const target = String(r.config?.field ?? '');
    const asColumn: Record<string, string> = { expectedCloseDate: 'expected_close_date', sourceId: 'source_id' };
    if (r.action === 'update_field' && (asColumn[target] ?? target) === r.triggerField) throw wrong('config.field', 'A rule can’t change the field that triggers it');
  }
  if (r.pipelineId) {
    const p = await q1<{ entity_type: string }>(sql`SELECT entity_type FROM pipelines WHERE id = ${r.pipelineId} AND workspace_id = ${ctx.workspaceId}`);
    if (!p) throw badRequest('Pipeline not found', { pipelineId: 'Invalid' });
    if (r.entityType && p.entity_type !== r.entityType) throw badRequest('Pipeline type does not match', { pipelineId: 'Invalid' });
  }
  if (r.stageId) {
    const s = await q1(sql`SELECT 1 FROM stages WHERE id = ${r.stageId} AND pipeline_id = ${r.pipelineId ?? 0}`);
    if (!s) throw badRequest('Stage is not in this pipeline', { stageId: 'Invalid' });
  }
  if (r.trigger === 'stage_entered' && !r.stageId) throw wrong('stageId', 'Choose the stage that triggers this rule');
  const c = r.config ?? {};
  switch (r.action) {
    case 'webhook': {
      const ws = await q1<{ settings: { webhooks?: { allowedHosts?: string[] } } }>(sql`SELECT settings FROM workspaces WHERE id = ${ctx.workspaceId}`);
      try { checkWebhookUrl(String(c.url ?? ''), ws?.settings.webhooks?.allowedHosts ?? []); } catch (e) {
        throw wrong('config.url', (e as Error).message);
      }
      break;
    }
    case 'move_stage': {
      const s = await q1(sql`SELECT 1 FROM stages WHERE id = ${Number(c.stageId ?? 0)} AND pipeline_id = ${r.pipelineId ?? 0}`);
      if (!s) throw wrong('config.stageId', 'Choose a stage in this pipeline');
      break;
    }
  }
}

/** The people and lead source a rule names are kept in its settings, where the database can't check them. */
async function validateRefs(ctx: Ctx, r: { entityType?: 'lead' | 'deal'; action?: string; config?: Record<string, unknown> }) {
  const c = r.config ?? {};
  await assertMembers(ctx, [personNamed(r.action, c)]);
  if (r.action === 'assign_owner' && c.mode === 'round_robin') await assertRefs(ctx, [{ table: 'teams', ids: [Number(c.teamId)], label: 'Team' }]);
  if (r.action === 'update_field') await validateNewValue(ctx, r.entityType, String(c.field), c.value);
}

/** Everything the form can check too. Not when a rule is only switched on or off: an older one may have been saved with less care. */
function assertComplete(rule: Parameters<typeof ruleErrors>[0]) {
  const fields = ruleErrors(rule), [first] = Object.values(fields);
  if (first) throw badRequest(first, fields);
}

/** The value a rule writes into a field must be one the field accepts; otherwise every run of the rule would fail. */
async function validateNewValue(ctx: Ctx, entityType: 'lead' | 'deal' | undefined, field: string, value: unknown) {
  const bad = (message: string) => wrong('config.value', message);
  if (field.startsWith('custom.')) {
    const defs = await loadDefs(ctx.workspaceId, entityType ?? 'deal');
    mergeCustom(defs, { [field.slice(7)]: value });
    if (defs.find((d) => d.key === field.slice(7))?.type === 'user' && value) await assertMembers(ctx, [Number(value)]);
  } else if (field === 'sourceId') {
    if (value) await assertRefs(ctx, [{ table: 'dictionary_items', ids: [Number(value)], label: 'Source', kind: 'lead_source' }]);
  } else if (field === 'visibility') {
    if (value !== 'shared' && value !== 'private') throw bad('Choose Shared or Private');
  } else if (field === 'probability' && entityType !== 'lead') {
    if (value !== '' && value !== null && value !== undefined && !(Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 100)) throw bad('Probability must be a whole number from 0 to 100');
  } else if (field === 'expectedCloseDate' && entityType !== 'lead') {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw bad('Choose a date');
  } else if (field !== 'description') throw badRequest(`Rules can't change the field "${field}"`, { 'config.field': 'Invalid' });
}

export async function automationRoutes(app: FastifyInstance) {
  // ── Webhook settings (admins): allow-list of hosts and the signing secret ──
  const loadHooks = async (workspaceId: number) => {
    const ws = await q1<{ settings: { webhooks?: { allowedHosts?: string[]; secret?: string } } }>(sql`SELECT settings FROM workspaces WHERE id = ${workspaceId}`);
    return ws?.settings.webhooks ?? {};
  };
  const saveHooks = (workspaceId: number, hooks: { allowedHosts: string[]; secret: string }, db?: Db) =>
    q(sql`UPDATE workspaces SET settings = settings || jsonb_build_object('webhooks', ${JSON.stringify(hooks)}::jsonb) WHERE id = ${workspaceId}`, db);
  app.get('/settings/webhooks', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const h = await loadHooks(ctx.workspaceId);
    if (!h.secret) { h.secret = newWebhookSecret(); await saveHooks(ctx.workspaceId, { allowedHosts: h.allowedHosts ?? [], secret: h.secret }); }
    return { allowedHosts: h.allowedHosts ?? [], secret: h.secret };
  });
  app.put('/settings/webhooks', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(webhookSettingsSchema, req.body);
    const hosts: string[] = [];
    for (const raw of body.allowedHosts.filter((x) => x.trim())) {
      const h = normaliseHost(raw);
      if (!h) throw wrong('allowedHosts', wrongHost(raw));
      if (!hosts.includes(h)) hosts.push(h);
    }
    const cur = await loadHooks(ctx.workspaceId);
    await recorded(ctx, 'workspace', ctx.workspaceId, (db) => saveHooks(ctx.workspaceId, { allowedHosts: hosts, secret: cur.secret ?? newWebhookSecret() }, db));
    return { allowedHosts: hosts };
  });
  app.post('/settings/webhooks/rotate-secret', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const cur = await loadHooks(ctx.workspaceId);
    const secret = newWebhookSecret();
    await recorded(ctx, 'workspace', ctx.workspaceId, (db, say) => { say['Key that signs webhooks'] = 'replaced'; return saveHooks(ctx.workspaceId, { allowedHosts: cur.allowedHosts ?? [], secret }, db); });
    return { secret };
  });

  app.get('/automation-rules', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx); // rules can hold webhook addresses, which are often secret
    const pipelineId = Number((req.query as { pipelineId?: string }).pipelineId) || undefined;
    const rows = await q(sql`SELECT r.*, (SELECT count(*)::int FROM automation_runs ar WHERE ar.rule_id = r.id AND ar.status = 'success') AS success_count,
        (SELECT count(*)::int FROM automation_runs ar WHERE ar.rule_id = r.id AND ar.status = 'failed') AS failed_count
      FROM automation_rules r WHERE r.workspace_id = ${ctx.workspaceId} ${pipelineId ? sql`AND r.pipeline_id = ${pipelineId}` : sql``}
      ORDER BY r.pipeline_id, r.stage_id NULLS FIRST, r.sort, r.id`);
    return { data: camelAll(rows) };
  });

  app.post('/automation-rules', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(automationRuleSchema, req.body);
    assertComplete(body);
    await validateRule(ctx, body);
    await validateRefs(ctx, body);
    const row = await recorded(ctx, 'automation_rule', (made: { id: number } | undefined) => made!.id, (db) => q1<{ id: number }>(sql`INSERT INTO automation_rules (workspace_id, entity_type, pipeline_id, stage_id, trigger, trigger_field, business_hours, delay_minutes, conditions, action, config, is_enabled, created_by, sort)
      VALUES (${ctx.workspaceId}, ${body.entityType}, ${body.pipelineId}, ${body.stageId ?? null}, ${body.trigger},
              ${body.trigger === 'field_changed' ? body.triggerField ?? null : null}, ${body.businessHours}, ${body.delayMinutes},
              ${JSON.stringify(body.conditions)}::jsonb, ${body.action}, ${JSON.stringify(body.config)}::jsonb, ${body.isEnabled}, ${ctx.userId},
              (SELECT coalesce(max(sort),0)+1 FROM automation_rules WHERE workspace_id = ${ctx.workspaceId}))
      RETURNING *`, db));
    return reply.code(201).send(camel(row));
  });

  app.patch<IdParams>('/automation-rules/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(automationRuleUpdateSchema, req.body);
    const id = Number(req.params.id);
    const existing = await q1<Record<string, unknown>>(sql`SELECT * FROM automation_rules WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!existing) throw notFound('Rule');
    const merged = { ...camel<Record<string, unknown>>(existing), ...body } as never;
    if (body.config || body.action || body.conditions) assertComplete(merged);
    await validateRule(ctx, merged);
    if (body.config || body.action) await validateRefs(ctx, merged); // a rule can be turned off after someone it names left
    const m = merged as Record<string, unknown>;
    const row = await recorded(ctx, 'automation_rule', id, (db) => q1(sql`UPDATE automation_rules SET stage_id = ${(m.stageId as number) ?? null}, trigger = ${m.trigger as string}, delay_minutes = ${m.delayMinutes as number},
      trigger_field = ${m.trigger === 'field_changed' ? (m.triggerField as string) ?? null : null}, business_hours = ${Boolean(m.businessHours)},
      conditions = ${JSON.stringify(m.conditions)}::jsonb, action = ${m.action as string}, config = ${JSON.stringify(m.config)}::jsonb, is_enabled = ${m.isEnabled as boolean}
      WHERE id = ${id} RETURNING *`, db));
    return camel(row);
  });

  app.delete<IdParams>('/automation-rules/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    await recorded(ctx, 'automation_rule', Number(req.params.id), (db) => q(sql`DELETE FROM automation_rules WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`, db));
    return reply.code(204).send();
  });

  // ── Webhook rules: recent deliveries, and a test send with a sample payload ──
  const webhookRule = async (ctx: Ctx, id: number) => {
    const r = await q1<{ id: number; action: string; entity_type: string; config: { url?: string } }>(sql`SELECT id, action, entity_type, config FROM automation_rules
      WHERE id = ${id} AND workspace_id = ${ctx.workspaceId}`);
    if (!r) throw notFound('Rule');
    if (r.action !== 'webhook') throw badRequest('This rule does not call a webhook');
    return r;
  };
  app.get<IdParams>('/automation-rules/:id/deliveries', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const r = await webhookRule(ctx, Number(req.params.id));
    const rows = await q(sql`SELECT id, run_id, url, event, is_test, status_code, ok, error, duration_ms, created_at FROM webhook_deliveries
      WHERE workspace_id = ${ctx.workspaceId} AND rule_id = ${r.id} ORDER BY id DESC LIMIT 50`);
    return { data: camelAll(rows) };
  });
  app.post<IdParams>('/automation-rules/:id/test-webhook', { config: { rateLimit: { max: config.isTest ? 1000 : 10, timeWindow: '1 minute' } } }, async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const r = await webhookRule(ctx, Number(req.params.id));
    const hooks = (await q1<{ settings: { webhooks?: { allowedHosts?: string[]; secret?: string } } }>(sql`SELECT settings FROM workspaces WHERE id = ${ctx.workspaceId}`))?.settings.webhooks ?? {};
    if (!hooks.secret) throw badRequest('Open the Webhooks settings once to create the signing secret');
    const event = `${r.entity_type}.test`;
    let result: Delivery | null = null;
    try {
      await deliverWebhook(String(r.config.url ?? ''), hooks.allowedHosts ?? [], hooks.secret, event, {
        event, sentAt: new Date().toISOString(), test: true, rule: { id: r.id },
        record: { type: r.entity_type, id: 0, title: 'Test record', amount: '1000.00', currency: ctx.baseCurrency, status: 'open', stage: null, owner: ctx.userName, url: config.appUrl },
      }, `test-${r.id}-${Date.now()}`, async (d) => { result = d; await logDelivery({ workspaceId: ctx.workspaceId, ruleId: r.id, runId: null, url: String(r.config.url ?? ''), event, isTest: true, ...d }); });
    } catch { /* the outcome is in `result` and the delivery log */ }
    return result;
  });

  /**
   * What automation did (or will do) on one deal or lead, newest first, paged ("Load more"). Needs view access to that
   * record (owner scope, private records, pipeline restrictions), not just to deals/leads in general.
   */
  app.get<{ Params: { type: string; id: string }; Querystring: { limit?: string; before?: string } }>('/automation-runs/:type/:id', async (req) => {
    const ctx = ctxOf(req);
    const type = req.params.type === 'lead' ? 'lead' : 'deal';
    const id = Number(req.params.id);
    await loadRecordForView(pool, ctx, type, id);
    const feed = feedQuery({ limit: 20, ...req.query });
    const rows = await q<{ id: number; feed_us: number }>(sql`SELECT ar.id, ${feedCursorColumn('ar.scheduled_for')}, ar.status, ar.scheduled_for, ar.finished_at, ar.message,
        r.action, r.trigger, s.name AS stage_name
      FROM automation_runs ar LEFT JOIN automation_rules r ON r.id = ar.rule_id LEFT JOIN stages s ON s.id = r.stage_id
      WHERE ar.workspace_id = ${ctx.workspaceId} AND ar.entity_type = ${type} AND ar.entity_id = ${id}
        AND ${feedWhere(feed, 'ar.scheduled_for', 'ar.id')}
      ORDER BY ar.scheduled_for DESC, ar.id DESC LIMIT ${feed.limit + 1}`);
    const page = feedResult(rows, feed);
    return { data: camelAll(page.data as Record<string, unknown>[]), nextCursor: page.nextCursor };
  });
}
