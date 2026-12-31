/**
 * What a customer owes, and a statement of account to send them.
 *   GET  /companies/:id/balance      billed, paid, owed and overdue per currency, and the oldest unpaid invoices
 *   GET  /companies/:id/statement    ?from=&until=[&inline=1] the statement as a PDF (no `from`: everything so far)
 *   POST /companies/:id/statement/email  { from, until, to, subject, message }
 * The same under /contacts/:id for people who buy without a company. A company's invoices are those of its deals; a
 * person's are those of their deals without a company (with one, the company is billed).
 *
 * Invoices follow their deals' permissions. A statement with invoices left out would tell the customer they owe less
 * than they do, so it can only be made by someone who may open all of them.
 */
import type { FastifyInstance } from 'fastify';
import { moneyMinus, statementEmailSchema, statementQuerySchema, sumMoney, type StatementQuery } from '@crm/shared';
import { config } from '../config.ts';
import { pool, q, q1, sql, tx, type Db } from '../db/index.ts';
import { audit } from '../lib/audit.ts';
import { billedDeals, type Party } from '../lib/billing.ts';
import type { Ctx } from '../lib/context.ts';
import { AppError, badRequest } from '../lib/errors.ts';
import { customerLanguage } from '../lib/customerLanguage.ts';
import { ctxOf } from '../lib/http.ts';
import { documentMail, queueMail, workspaceSender } from '../lib/mailer.ts';
import { assertOnRecord, canOnRecord, scopeWhere } from '../lib/permissions.ts';
import { camelAll, getActive } from '../lib/records.ts';
import { loadLogo } from '../lib/logo.ts';
import { renderStatementPdf, type StatementAccount } from '../lib/statementPdf.ts';
import { parse } from '../lib/validate.ts';
import { customerMethod, documentSettings, sendPdf } from './documents.ts';
import { today } from '../lib/day.ts';

type PartyRow = { id: number; owner_id: number; visibility: string };
const TABLES: Record<Party, string> = { company: 'companies', contact: 'contacts' };
/** Unpaid invoices listed on the customer's page; the rest are one click away. */
const SHOWN = 5;
/** Lines in one statement: far more than anyone reads, and a PDF that is still quick to make. */
const MAX_LINES = 2000;

/** SQL: this customer's invoices that count (sent or paid; not drafts, not void). */
const invoicesOf = (ctx: Ctx, party: Party, id: number) => sql`documents d JOIN deals dl ON dl.id = d.deal_id
  WHERE d.workspace_id = ${ctx.workspaceId} AND dl.workspace_id = ${ctx.workspaceId} AND dl.deleted_at IS NULL AND d.kind = 'invoice' AND d.status IN ('sent', 'paid') AND ${billedDeals(party, id)}`;

async function loadParty(db: Db, ctx: Ctx, party: Party, id: number, action: 'view' | 'edit') {
  const row = await getActive<PartyRow>(db, TABLES[party], Number.isInteger(id) ? id : 0, ctx, party === 'company' ? 'Company' : 'Contact');
  assertOnRecord(ctx, party, action, row);
  return row;
}

/** Are some of the invoices on deals this person may not open? */
const someHidden = async (db: Db, ctx: Ctx, party: Party, id: number) =>
  !!(await q1(sql`SELECT 1 FROM ${invoicesOf(ctx, party, id)} AND NOT coalesce(${scopeWhere(ctx, 'deal', 'view', 'dl')}, false) LIMIT 1`, db));

/** Emails to offer: who got the last invoice, then the customer's own addresses and those of the company's people. */
async function recipients(db: Db, ctx: Ctx, party: Party, id: number): Promise<string[]> {
  const last = await q1<{ email_to: string[] | null }>(sql`SELECT d.email_to FROM ${invoicesOf(ctx, party, id)} AND ${scopeWhere(ctx, 'deal', 'view', 'dl')} AND d.email_to IS NOT NULL ORDER BY d.issue_date DESC, d.id DESC LIMIT 1`, db);
  const own = await q<{ value: string }>(sql`SELECT m.value FROM contact_methods m WHERE m.kind = 'email' AND ((m.party_type = ${party} AND m.party_id = ${id})
      ${party === 'company' ? sql`OR (m.party_type = 'contact' AND m.party_id IN (SELECT c.id FROM contact_companies cc JOIN contacts c ON c.id = cc.contact_id
        WHERE cc.company_id = ${id} AND c.deleted_at IS NULL AND ${scopeWhere(ctx, 'contact', 'view', 'c')}))` : sql``})
    ORDER BY (m.party_type = ${party}) DESC, m.is_primary DESC, m.sort, m.id LIMIT 10`, db);
  return [...new Set([...(last?.email_to ?? []), ...own.map((r) => r.value)])].slice(0, 10);
}

/** Everything billed and paid per currency in the period, with the running balance. */
async function accounts(db: Db, ctx: Ctx, party: Party, id: number, period: StatementQuery): Promise<StatementAccount[]> {
  const { from, until } = period;
  const invoices = invoicesOf(ctx, party, id);
  const rows = await q<{ currency: string; date: string; kind: 'invoice' | 'payment'; number: string; due_date: string | null; method: string; amount: string }>(sql`
    SELECT * FROM (
      SELECT d.currency, d.issue_date AS date, 'invoice' AS kind, d.number, d.due_date, '' AS method, d.total AS amount, d.id AS n FROM ${invoices}
      UNION ALL
      SELECT d.currency, p.paid_on, 'payment', p.receipt_no, NULL, p.method, p.amount, p.id FROM document_payments p
        JOIN (SELECT d.id, d.currency FROM ${invoices}) d ON d.id = p.document_id) x
    WHERE date <= ${until}::date AND (${from ?? null}::date IS NULL OR date >= ${from ?? null}::date)
    ORDER BY currency, date, kind, n LIMIT ${MAX_LINES + 1}`, db);
  if (rows.length > MAX_LINES) throw badRequest(`More than ${MAX_LINES.toLocaleString('en-US')} lines — choose a shorter period`, { from: 'Choose a later date' });
  const before = await q<{ currency: string; opening: string; overdue: string; now: boolean }>(sql`SELECT d.currency,
      (coalesce(sum(d.total) FILTER (WHERE d.issue_date < ${from ?? null}::date), 0) - coalesce(sum((SELECT sum(p.amount) FROM document_payments p WHERE p.document_id = d.id AND p.paid_on < ${from ?? null}::date)), 0))::text AS opening,
      coalesce(sum(d.total - d.paid_amount) FILTER (WHERE d.status = 'sent' AND d.due_date < ${today(ctx.workspaceId)}), 0)::text AS overdue, ${until}::date >= ${today(ctx.workspaceId)} AS now
    FROM ${invoices} GROUP BY d.currency ORDER BY (d.currency = ${ctx.baseCurrency}) DESC, d.currency`, db);
  const all = before.map((b) => {
    let balance = b.opening, invoiced = '0.00', paid = '0.00';
    const lines = rows.filter((r) => r.currency === b.currency).map((r) => {
      if (r.kind === 'invoice') { balance = sumMoney([balance, r.amount]); invoiced = sumMoney([invoiced, r.amount]); }
      else { balance = moneyMinus(balance, r.amount); paid = sumMoney([paid, r.amount]); }
      return { date: r.date, kind: r.kind, number: r.number, dueDate: r.due_date, method: customerMethod(r.method), amount: r.amount, balance };
    });
    return { currency: b.currency, opening: b.opening, lines, invoiced, paid, closing: balance, overdue: b.now ? b.overdue : null };
  });
  // Currencies with nothing to say in this period are left out, unless that leaves nothing at all.
  const busy = all.filter((a) => a.lines.length || Number(a.opening) !== 0);
  return busy.length ? busy : all.slice(0, 1);
}

async function renderStatement(db: Db, ctx: Ctx, party: Party, id: number, period: StatementQuery) {
  if (await someHidden(db, ctx, party, id)) {
    throw new AppError(403, 'INCOMPLETE', 'Some of this customer’s invoices are on deals you can’t open, so your statement would be incomplete. Ask someone who can see all of them.');
  }
  const list = await accounts(db, ctx, party, id, period);
  if (!list.length) throw new AppError(409, 'NOTHING_BILLED', 'This customer has no invoices yet');
  // The name and address as on the newest invoice.
  const to = (await q1<{ name: string; details: string }>(sql`SELECT d.bill_to_name AS name, d.bill_to_details AS details FROM ${invoicesOf(ctx, party, id)} ORDER BY d.issue_date DESC, d.id DESC LIMIT 1`, db))!;
  const s = await documentSettings(ctx.workspaceId, db), logo = await loadLogo(ctx.workspaceId, db);
  const buffer = renderStatementPdf({ customer: to, from: period.from ?? null, until: period.until, accounts: list,
    seller: { name: s.sellerName, details: s.companyDetails, footer: s.footer, logo }, lang: await customerLanguage(ctx.workspaceId, { [`${party}Id`]: id }, db) });
  return { buffer, logo, filename: `Statement ${period.until}.pdf` };
}

export async function statementRoutes(app: FastifyInstance) {
  for (const party of ['company', 'contact'] as const) {
    const base = `/${TABLES[party]}/:id`;
    type P = { Params: { id: string } };

    app.get<P>(`${base}/balance`, async (req) => {
      const ctx = ctxOf(req);
      const id = Number(req.params.id);
      const row = await loadParty(pool, ctx, party, id, 'view');
      const mine = sql`${invoicesOf(ctx, party, id)} AND ${scopeWhere(ctx, 'deal', 'view', 'dl')}`;
      const [currencies, unpaid, hidden] = await Promise.all([
        q(sql`SELECT d.currency, sum(d.total)::text AS invoiced, sum(d.paid_amount)::text AS paid, sum(d.total - d.paid_amount)::text AS balance,
            coalesce(sum(d.total - d.paid_amount) FILTER (WHERE d.status = 'sent' AND d.due_date < ${today(ctx.workspaceId)}), 0)::text AS overdue,
            count(*) FILTER (WHERE d.status = 'sent')::int AS unpaid_count, count(*)::int AS invoice_count
          FROM ${mine} GROUP BY d.currency ORDER BY (d.currency = ${ctx.baseCurrency}) DESC, d.currency`),
        q(sql`SELECT d.id, d.number, d.currency, (d.total - d.paid_amount)::text AS balance, d.due_date, (d.due_date < ${today(ctx.workspaceId)}) AS overdue
          FROM ${mine} AND d.status = 'sent' ORDER BY d.due_date NULLS LAST, d.id LIMIT ${SHOWN}`),
        someHidden(pool, ctx, party, id),
      ]);
      const canEmail = !hidden && canOnRecord(ctx, party, 'edit', row);
      return { currencies: camelAll(currencies), unpaid: camelAll(unpaid), hidden, canEmail, lang: await customerLanguage(ctx.workspaceId, { [`${party}Id`]: id }), suggestedRecipients: canEmail && currencies.length ? await recipients(pool, ctx, party, id) : [] };
    });

    app.get<P & { Querystring: { inline?: string } }>(`${base}/statement`, async (req, reply) => {
      const ctx = ctxOf(req);
      const period = parse(statementQuerySchema, req.query);
      const { id } = await loadParty(pool, ctx, party, Number(req.params.id), 'view');
      return sendPdf(reply, await renderStatement(pool, ctx, party, id, period), req.query.inline === '1');
    });

    app.post<P>(`${base}/statement/email`, { config: { rateLimit: { max: config.isTest ? 1000 : 20, timeWindow: '1 minute' } } }, async (req) => {
      const ctx = ctxOf(req);
      const body = parse(statementEmailSchema, req.body);
      return tx(async (db) => {
        const { id } = await loadParty(db, ctx, party, Number(req.params.id), 'edit');
        const pdf = await renderStatement(db, ctx, party, id, body);
        const ws = await q1<{ name: string }>(sql`SELECT name FROM workspaces WHERE id = ${ctx.workspaceId}`, db);
        await queueMail({
          ...documentMail({ to: body.to, replyTo: ctx.email, subject: body.subject, message: body.message, sender: ctx.userName, workspace: ws!.name,
            pdf: { filename: pdf.filename, base64: pdf.buffer.toString('base64') }, logo: pdf.logo }),
          fromName: await workspaceSender(ctx.workspaceId, db),
        }, db, { workspaceId: ctx.workspaceId });
        await audit(db, ctx, party, id, 'statement_emailed', { from: body.from ?? null, until: body.until, to: body.to });
        return { to: body.to };
      });
    });
  }
}
