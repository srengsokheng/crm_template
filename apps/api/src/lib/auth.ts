import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { PermissionAction, PermissionEntity, Scope } from '@crm/shared';
import { config } from '../config.ts';
import { q, q1, sql, type Db, pool } from '../db/index.ts';
import type { Ctx } from './context.ts';

export const SESSION_COOKIE = 'crm_session';
/** How long an invitation link works. */
export const INVITE_DAYS = 14;

export const hashPassword = (pw: string) => hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
export const verifyPassword = (h: string, pw: string) => verify(h, pw).catch(() => false);
let someHash: Promise<string> | null = null;
/** Takes as long as checking a real password, so the time an answer takes doesn't say whether an account exists. */
export async function verifyNoPassword(pw: string): Promise<false> {
  await verifyPassword(await (someHash ??= hashPassword(randomBytes(16).toString('hex'))), pw);
  return false;
}

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

export async function createSession(db: Db, userId: number, workspaceId: number, userAgent?: string): Promise<string> {
  const token = newToken();
  const expires = new Date(Date.now() + config.sessionDays * 86400_000);
  await q(sql`INSERT INTO sessions (id_hash, user_id, workspace_id, expires_at, user_agent)
              VALUES (${sha256(token)}, ${userId}, ${workspaceId}, ${expires}, ${userAgent?.slice(0, 300) ?? null})`, db);
  return token;
}

export async function destroySession(token: string): Promise<void> {
  await q(sql`DELETE FROM sessions WHERE id_hash = ${sha256(token)}`);
}

export async function loadContext(token: string): Promise<Ctx | null> {
  const row = await q1<{
    user_id: number; workspace_id: number; name: string; email: string; role_id: number; role_name: string;
    is_admin: boolean; base_currency: string; settings: { useLeads?: boolean }; needs_two_step: boolean;
  }>(sql`
    SELECT s.user_id, s.workspace_id, u.name, u.email, m.role_id, r.name AS role_name, r.is_admin,
           w.base_currency, w.settings, w.settings @> '{"requireTwoStep": true}'
             AND NOT EXISTS (SELECT 1 FROM two_step t WHERE t.user_id = s.user_id AND t.enabled_at IS NOT NULL) AS needs_two_step
    FROM sessions s
    JOIN users u ON u.id = s.user_id AND u.is_active
    JOIN memberships m ON m.workspace_id = s.workspace_id AND m.user_id = s.user_id AND m.status = 'active'
    JOIN roles r ON r.id = m.role_id
    JOIN workspaces w ON w.id = s.workspace_id
    WHERE s.id_hash = ${sha256(token)} AND s.expires_at > now()`);
  if (!row) return null;
  return { ...(await buildCtx(row)), needsTwoStep: row.needs_two_step };
}

export async function buildCtx(row: {
  user_id: number; workspace_id: number; name: string; email: string; role_id: number; role_name: string;
  is_admin: boolean; base_currency: string; settings: { useLeads?: boolean };
}, db: Db = pool): Promise<Ctx> {
  const grantsRows = await q<{ entity: PermissionEntity; action: PermissionAction; scope: Scope }>(
    sql`SELECT entity, action, scope FROM role_grants WHERE role_id = ${row.role_id}`, db);
  const grants: Ctx['grants'] = {};
  for (const g of grantsRows) (grants[g.entity] ??= {})[g.action] = g.scope;
  const team = await q<{ user_id: number }>(sql`
    SELECT DISTINCT tm2.user_id FROM team_members tm1
    JOIN team_members tm2 ON tm2.team_id = tm1.team_id
    JOIN teams t ON t.id = tm1.team_id AND t.workspace_id = ${row.workspace_id}
    WHERE tm1.user_id = ${row.user_id}`, db);
  const teamUserIds = Array.from(new Set([row.user_id, ...team.map((t) => t.user_id)]));
  const rules = row.is_admin ? null : await q1<{ field_rules: Ctx['fieldRules'] }>(sql`SELECT field_rules FROM roles WHERE id = ${row.role_id}`, db);
  const blocked = row.is_admin ? [] : await q<{ id: number }>(sql`SELECT id FROM pipelines WHERE workspace_id = ${row.workspace_id}
    AND allowed_role_ids IS NOT NULL AND NOT (${row.role_id}::bigint = ANY(allowed_role_ids))`, db);
  return {
    userId: row.user_id, workspaceId: row.workspace_id, userName: row.name, email: row.email,
    roleId: row.role_id, roleName: row.role_name, isAdmin: row.is_admin, grants, teamUserIds, blockedPipelineIds: blocked.map((b) => Number(b.id)),
    fieldRules: rules?.field_rules ?? {},
    baseCurrency: row.base_currency, useLeads: row.settings?.useLeads !== false,
  };
}

/** Context for background work done on behalf of a user (e.g. a CSV import). Null if they lost access to the workspace. */
export async function ctxForUser(workspaceId: number, userId: number, db: Db = pool): Promise<Ctx | null> {
  const row = await q1<Parameters<typeof buildCtx>[0]>(sql`
    SELECT m.user_id, m.workspace_id, u.name, u.email, m.role_id, r.name AS role_name, r.is_admin, w.base_currency, w.settings
    FROM memberships m
    JOIN users u ON u.id = m.user_id AND u.is_active
    JOIN roles r ON r.id = m.role_id
    JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.workspace_id = ${workspaceId} AND m.user_id = ${userId} AND m.status = 'active'`, db);
  return row ? buildCtx(row, db) : null;
}
