import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { pdfUnicodeString } from '../src/lib/pdfFonts.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const pdfHas = (pdf: Buffer, text: string) => pdf.toString('latin1').includes(text) || pdf.toString('latin1').includes(pdfUnicodeString(text).slice(5, -1));
const tokenOf = (url: string) => url.split('/d/')[1];
/** A sent invoice for 1,000.00 to Globex, on a deal of `owner` (the caller by default). */
async function invoice(c: Client, ownerId?: number) {
  const company = (await c.post('/companies', { name: 'Globex', ownerId })).body;
  const deal = (await c.post('/deals', { title: 'Robots', companyId: company.id, ownerId })).body;
  await c.put(`/deals/${deal.id}/line-items`, { items: [{ name: 'Picker', unitPrice: '1000', quantity: 1, unit: 'pcs' }] });
  const inv = (await c.post(`/deals/${deal.id}/documents`, { kind: 'invoice' })).body;
  return (await c.post(`/documents/${inv.id}/status`, { status: 'sent' })).body;
}
const pay = async (c: Client, id: number, amount: string, more: Record<string, unknown> = {}) => {
  const r = await c.post(`/documents/${id}/payments`, { amount, paidOn: '2026-12-20', ...more });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.payments.reduce((a: any, b: any) => (b.id > a.id ? b : a));
};

describe('payment receipts', () => {
  it('numbers every payment once, and prints what was paid and what is left at that moment', async () => {
    const { c, me } = await signup();
    const inv = await invoice(c);
    const first = await pay(c, inv.id, '400', { method: 'KHQR', note: 'secret note for the team' });
    // Recorded later but paid earlier: the first receipt stays as it was.
    const second = await pay(c, inv.id, '100', { method: 'Cash', paidOn: '2026-12-01' });
    expect([first.receiptNo, second.receiptNo]).toEqual(['R-0001', 'R-0002']);

    const pdf = await c.download(`/documents/${inv.id}/payments/${first.id}/receipt`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers).toMatchObject({ 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="Receipt R-0001.pdf"', 'cache-control': 'private, max-age=0, no-store' });
    for (const s of ['(RECEIPT)', '(R-0001)', '(Globex)', `(${me.workspace.name})`, '(KHQR)', '(INV-0001)', '($1,000.00)', '($400.00)', '($600.00)', '(Dec 20, 2026)']) expect(pdfHas(pdf.body, s), s).toBe(true);
    expect(pdfHas(pdf.body, 'secret note')).toBe(false);
    const other = await c.download(`/documents/${inv.id}/payments/${second.id}/receipt?inline=1`);
    expect(other.headers['content-disposition']).toMatch(/^inline;/);
    for (const s of ['($100.00)', '($500.00)', '(Dec 1, 2026)']) expect(pdfHas(other.body, s), s).toBe(true);

    // A removed payment has no receipt any more, and its number isn't given to another one.
    await c.del(`/documents/${inv.id}/payments/${second.id}`);
    expect((await c.get(`/documents/${inv.id}/payments/${second.id}/receipt`)).status).toBe(404);
    await c.put('/settings/documents', { ...(await c.get('/settings/documents')).body, receiptPrefix: 'REC-', customerLanguage: 'both' });
    // "Mark as paid" records the rest as one payment; how it was recorded isn't printed for the customer.
    const paid = (await c.post(`/documents/${inv.id}/status`, { status: 'paid' })).body;
    expect(paid.payments.map((p: any) => p.receiptNo).sort()).toEqual(['R-0001', 'REC-0003']);
    const rest = paid.payments.find((p: any) => p.receiptNo === 'REC-0003');
    const bilingual = (await c.download(`/documents/${inv.id}/payments/${rest.id}/receipt`)).body as Buffer;
    for (const s of ['($600.00)', '($0.00)', 'បង្កាន់ដៃ']) expect(pdfHas(bilingual, s), s).toBe(true);
    expect(pdfHas(bilingual, 'Marked as paid')).toBe(false);

    // Two payments at the same moment, on different invoices, get different numbers.
    const [a, b] = [await invoice(c), await invoice(c)];
    const both = await Promise.all([a, b].map((i) => pay(c, i.id, '10')));
    expect(both.map((p) => p.receiptNo).sort()).toEqual(['REC-0004', 'REC-0005']);
  });

  it('emails the receipt with a link to the invoice, and says so in the deal’s and customer’s history', async () => {
    const { c } = await signup();
    const inv = await invoice(c);
    const p = await pay(c, inv.id, '400');
    const url = `/documents/${inv.id}/payments/${p.id}/email`;
    expect((await c.post(url, { to: ['not-an-address'], subject: 'Receipt' })).status).toBe(400);
    const sent = await c.post(url, { to: ['ap@globex.test'], subject: 'Receipt R-0001', message: 'Thank you!' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const mail = JSON.stringify((await pool.query(`SELECT payload FROM jobs WHERE type = 'email.send' ORDER BY id DESC LIMIT 1`)).rows[0].payload);
    for (const s of ['ap@globex.test', 'Receipt R-0001.pdf', inv.customerUrl, 'View the invoice online']) expect(mail).toContain(s);
    // Payment reminders keep going to the people who got the invoice.
    expect((await c.get(`/documents/${inv.id}`)).body).toMatchObject({ lastEmailedAt: null });
    const deal = (await c.get(`/deals/${inv.dealId}`)).body;
    for (const at of [`/timeline/deal/${inv.dealId}`, `/timeline/company/${deal.company.id}`]) {
      const r = await c.get(at);
      expect(r.status, at).toBe(200);
      const text = JSON.stringify(r.body);
      expect(text.match(/receipt_emailed/g), at).toHaveLength(1);
      expect(text).toContain('"receipt":"R-0001"');
    }
  });

  it('customers get the receipts of their own invoice only, without the team’s notes', async () => {
    const { app, c } = await signup();
    const inv = await invoice(c);
    const p = await pay(c, inv.id, '400', { method: 'KHQR', note: 'secret note for the team' });
    const another = await invoice(c);
    const q = await pay(c, another.id, '5');
    const page = await app.inject({ url: `/api/v1/public/documents/${tokenOf(inv.customerUrl)}` });
    expect(page.json().payments).toEqual([{ id: p.id, receiptNo: 'R-0001', amount: '400.00', paidOn: '2026-12-20', method: 'KHQR' }]);
    expect(page.body).not.toContain('secret note');
    const pdf = await app.inject({ url: `/api/v1/public/documents/${tokenOf(inv.customerUrl)}/payments/${p.id}/receipt` });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-disposition']).toBe('attachment; filename="Receipt R-0001.pdf"');
    for (const path of [`${tokenOf(inv.customerUrl)}/payments/${q.id}`, `${tokenOf(inv.customerUrl)}/payments/x`, `${'x'.repeat(32)}/payments/${p.id}`])
      expect((await app.inject({ url: `/api/v1/public/documents/${path}/receipt` })).statusCode, path).toBe(404);
  });

  it('follows the deal’s permissions, and stays inside the workspace', async () => {
    const { c, me } = await signup();
    const inv = await invoice(c, me.user.id);
    const p = await pay(c, inv.id, '400');
    const pdf = `/documents/${inv.id}/payments/${p.id}/receipt`;
    const mail = `/documents/${inv.id}/payments/${p.id}/email`;
    const body = { to: ['x@example.com'], subject: 'X' };
    const viewer = await inviteUser(c, 'Viewer');
    expect((await viewer.c.get(pdf)).status).toBe(200);
    expect((await viewer.c.post(mail, body)).status).toBe(403);
    // Someone who may open their own deals only.
    const roles = (await c.get('/roles')).body.data;
    const rep = roles.find((r: any) => r.name === 'Sales rep');
    await c.patch(`/roles/${rep.id}`, { grants: { ...rep.grants, deal: Object.fromEntries(Object.keys(rep.grants.deal).map((a) => [a, 'own'])) } });
    const own = await inviteUser(c, 'Sales rep');
    expect((await own.c.get(pdf)).status).toBe(403);
    expect((await own.c.post(mail, body)).status).toBe(403);
    const other = await signup('Other');
    const theirs = await invoice(other.c);
    expect((await other.c.get(pdf)).status).toBe(404);
    expect((await other.c.post(mail, body)).status).toBe(404);
    // Their own invoice with a payment of ours.
    expect((await other.c.get(`/documents/${theirs.id}/payments/${p.id}/receipt`)).status).toBe(404);
    expect((await pay(other.c, theirs.id, '1')).receiptNo).toBe('R-0001'); // numbers are per workspace
  });

  it('the migration numbers payments from before, in order, and new ones go on from there', async () => {
    const { c, me } = await signup();
    const inv = await invoice(c);
    for (const n of ['1', '2', '3']) await pay(c, inv.id, n);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('ALTER TABLE document_payments DROP COLUMN receipt_no');
      await db.query(`DELETE FROM document_counters WHERE kind = 'receipt'`);
      await db.query(readFileSync(new URL('../src/db/migrations/0058_payment_receipts.sql', import.meta.url), 'utf8'));
      const rows = (await db.query('SELECT amount, receipt_no FROM document_payments WHERE workspace_id = $1 ORDER BY id', [me.workspace.id])).rows;
      expect(rows).toEqual([{ amount: '1.00', receipt_no: 'R-0001' }, { amount: '2.00', receipt_no: 'R-0002' }, { amount: '3.00', receipt_no: 'R-0003' }]);
      expect((await db.query(`SELECT last_no FROM document_counters WHERE workspace_id = $1 AND kind = 'receipt'`, [me.workspace.id])).rows).toEqual([{ last_no: 3 }]);
    } finally { await db.query('ROLLBACK'); db.release(); }
  });
});
