import { sql, type Fragment } from '../db/index.ts';

export type Party = 'company' | 'contact';

/**
 * SQL: the deals (alias dl) a customer is billed for. A company: its deals. A person: their deals without a company;
 * with one, the invoice is made out to the company.
 */
export const billedDeals = (party: Party, id: number): Fragment => (party === 'company' ? sql`dl.company_id = ${id}`
  : sql`(dl.company_id IS NULL AND EXISTS (SELECT 1 FROM deal_contacts dc WHERE dc.deal_id = dl.id AND dc.contact_id = ${id}))`);
