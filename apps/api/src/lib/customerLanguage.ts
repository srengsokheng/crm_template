/** Which language a customer gets things in: PDFs, emails, reminders and the pages behind their links. */
import { CUSTOMER_LANGUAGES, type CustomerLanguage } from '@crm/shared';
import { pool, q1, sql, type Db } from '../db/index.ts';

/** Who something is for. A deal stands for its main contact and its company. */
export interface CustomerRef { contactId?: number | null; companyId?: number | null; dealId?: number | null }

/**
 * The person's own language, else their company's (the deal's company, or the person's main one), else the workspace's.
 * Without anyone (a public page before we know who it is) it's the workspace's.
 */
export async function customerLanguage(workspaceId: number, who: CustomerRef = {}, db: Db = pool): Promise<CustomerLanguage> {
  const r = await q1<{ lang: string | null }>(sql`SELECT coalesce(c.language, co.language, w.settings->'documents'->>'customerLanguage') AS lang
    FROM workspaces w
    LEFT JOIN deals d ON d.id = ${who.dealId ?? null}::bigint AND d.workspace_id = w.id
    LEFT JOIN contacts c ON c.workspace_id = w.id AND c.deleted_at IS NULL AND c.id = coalesce(${who.contactId ?? null}::bigint,
      (SELECT p.id FROM deal_contacts dc JOIN contacts p ON p.id = dc.contact_id AND p.deleted_at IS NULL WHERE dc.deal_id = d.id ORDER BY dc.is_primary DESC, p.id LIMIT 1))
    LEFT JOIN companies co ON co.workspace_id = w.id AND co.deleted_at IS NULL AND co.id = coalesce(${who.companyId ?? null}::bigint, d.company_id, c.primary_company_id)
    WHERE w.id = ${workspaceId}`, db);
  return CUSTOMER_LANGUAGES.find((l) => l === r?.lang) ?? 'en';
}
