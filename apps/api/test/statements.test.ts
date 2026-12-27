import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { pdfUnicodeString } from '../src/lib/pdfFonts.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const pdfHas = (pdf: Buffer, text: string) => pdf.toString('latin1').includes(text) || pdf.toString('latin1').includes(pdfUnicodeString(text).slice(5, -1));
/** A sent invoice, billed on a day and due on another, on a new deal of the customer. */
async function invoice(c: Client, deal: Record<string, unknown>, amount: string, issued: string, due: string) {
  const d = (await c.post('/deals', { title: 'Order', ...deal })).body;
  await c.put(`/deals/${d.id}/line-items`, { items: [{ name: 'Work', unitPrice: amount, quantity: 1, unit: 'pcs' }] });
  const doc = (await c.post(`/deals/${d.id}/documents`, { kind: 'invoice' })).body;
  const sent = await c.post(`/documents/${doc.id}/status`, { status: 'sent' });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  await pool.query('UPDATE documents SET issue_date = $2, due_date = $3 WHERE id = $1', [doc.id, issued, due]);
  return sent.body as { id: number; number: string; dealId: number };
}
const pay = async (c: Client, id: number, amount: string, paidOn: string) => expect((await c.post(`/documents/${id}/payments`, { amount, paidOn, method: 'KHQR' })).status).toBe(201);

describe('customer balance and statement', () => {
  it('adds up what a company was billed, paid and owes, per currency', async () => {
    const { c } = await signup();
    const company = (await c.post('/companies', { name: 'Globex', methods: [{ kind: 'email', value: 'ap@globex.test' }] })).body;
    const url = `/companies/${company.id}`;
    expect((await c.get(`${url}/balance`)).body).toEqual({ currencies: [], unpaid: [], hidden: false, canEmail: true, lang: 'en', suggestedRecipients: [] });
    expect((await c.get(`${url}/statement?until=2026-12-31`)).status).toBe(409); // nothing billed yet

    const a = await invoice(c, { companyId: company.id }, '1000', '2026-10-05', '2026-10-19');
    const b = await invoice(c, { companyId: company.id }, '500', '2026-11-10', '2099-01-01');
    const riel = await invoice(c, { companyId: company.id, currency: 'KHR' }, '400000', '2026-11-12', '2099-01-01');
    await pay(c, a.id, '300', '2026-10-20');
    await pay(c, a.id, '200', '2026-11-20');
    await pay(c, riel.id, '400000', '2026-11-13');
    // These don't count: a draft, a void invoice, a quote, a deleted deal, another customer.
    const void1 = await invoice(c, { companyId: company.id }, '7777', '2026-11-01', '2026-11-02');
    await c.post(`/documents/${void1.id}/status`, { status: 'void' });
    await c.post(`/deals/${a.dealId}/documents`, { kind: 'invoice' });
    await c.post(`/deals/${a.dealId}/documents`, { kind: 'quote' });
    const gone = await invoice(c, { companyId: company.id }, '8888', '2026-11-01', '2026-11-02');
    await c.del(`/deals/${gone.dealId}`);
    await invoice(c, {}, '9999', '2026-11-01', '2026-11-02');

    const r = (await c.get(`${url}/balance`)).body;
    expect(r.currencies).toEqual([
      { currency: 'USD', invoiced: '1500.00', paid: '500.00', balance: '1000.00', overdue: '500.00', unpaidCount: 2, invoiceCount: 2 },
      { currency: 'KHR', invoiced: '400000.00', paid: '400000.00', balance: '0.00', overdue: '0', unpaidCount: 0, invoiceCount: 1 },
    ].map((x) => ({ ...x, overdue: expect.stringMatching(new RegExp(`^${x.overdue}`)) })));
    expect(r.unpaid.map((i: any) => [i.number, i.balance, i.overdue])).toEqual([[a.number, '500.00', true], [b.number, '500.00', false]]); // most urgent first
    expect(r).toMatchObject({ hidden: false, canEmail: true, suggestedRecipients: ['ap@globex.test'] });
    // The list of documents can show this customer's only, totals included.
    const list = (await c.get(`/documents?companyId=${company.id}&kind=invoice&status=unpaid`)).body;
    expect(list.data.map((d: any) => d.id).sort()).toEqual([a.id, b.id].sort());
    expect(Number(list.totals.outstanding)).toBe(1000);

    // November: what was open before, then each invoice and payment with the balance after it.
    const nov = await c.download(`${url}/statement?from=2026-11-01&until=2026-11-30`);
    expect(nov.status).toBe(200);
    expect(nov.headers['content-disposition']).toBe('attachment; filename="Statement 2026-11-30.pdf"');
    for (const s of ['(STATEMENT)', '(Globex)', '(Opening balance)', '($700.00)', `(Invoice ${b.number})`, '($1,200.00)', '($200.00)', '($1,000.00)', '400,000.00)']) expect(pdfHas(nov.body, s), s).toBe(true);
    for (const s of [`(Invoice ${a.number})`, '7,777', '8,888', '9,999', 'Of which overdue']) expect(pdfHas(nov.body, s), s).toBe(false);
    // Everything until today: no opening balance, and what is overdue.
    const all = await c.download(`${url}/statement?until=2099-01-01&inline=1`);
    for (const s of [`(Invoice ${a.number})`, '(Of which overdue)', '($500.00)']) expect(pdfHas(all.body, s), s).toBe(true);
    expect(pdfHas(all.body, 'Opening balance')).toBe(false);
    // A quiet period still says where the customer stands.
    const quiet = await c.download(`${url}/statement?from=2026-12-01&until=2026-12-02`);
    for (const s of ['(No invoices or payments in this period.)', '($1,000.00)']) expect(pdfHas(quiet.body, s), s).toBe(true);
    const early = await c.download(`${url}/statement?from=2020-01-01&until=2020-02-01`);
    expect(early.status).toBe(200);
    expect(pdfHas(early.body, '(No invoices or payments in this period.)')).toBe(true);

    for (const bad of ['', '?until=soon', '?from=2026-12-02&until=2026-12-01', '?until=2026-02-31']) expect((await c.get(`${url}/statement${bad}`)).status, bad).toBe(400);
  });

  it('a person is billed for deals without a company; with one, the company is', async () => {
    const { c } = await signup();
    const company = (await c.post('/companies', { name: 'Globex' })).body;
    const ada = (await c.post('/contacts', { firstName: 'Ada', companyIds: [company.id], methods: [{ kind: 'email', value: 'ada@home.test' }] })).body;
    await invoice(c, { contactIds: [ada.id] }, '100', '2026-11-01', '2099-01-01');
    const theirs = await invoice(c, { contactIds: [ada.id], companyId: company.id }, '900', '2026-11-01', '2099-01-01');
    expect((await c.get(`/contacts/${ada.id}/balance`)).body.currencies).toMatchObject([{ invoiced: '100.00', balance: '100.00' }]);
    // The company's people are offered too, after whoever got the last invoice.
    await c.post(`/documents/${theirs.id}/email`, { to: ['billing@globex.test'], subject: 'Invoice' });
    expect((await c.get(`/companies/${company.id}/balance`)).body).toMatchObject({ currencies: [{ invoiced: '900.00' }], suggestedRecipients: ['billing@globex.test', 'ada@home.test'] });
    expect((await c.get(`/documents?contactId=${ada.id}`)).body.total).toBe(1);
  });

  it('emails the statement and writes it in the customer’s history', async () => {
    const { c } = await signup();
    const company = (await c.post('/companies', { name: 'Globex' })).body;
    await invoice(c, { companyId: company.id }, '100', '2026-11-01', '2099-01-01');
    await c.put('/settings/documents', { ...(await c.get('/settings/documents')).body, customerLanguage: 'both' });
    const r = await c.post(`/companies/${company.id}/statement/email`, { to: ['ap@globex.test'], subject: 'Your statement', message: 'Hello', from: '2026-11-01', until: '2026-11-30' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const payload = (await pool.query(`SELECT payload FROM jobs WHERE type = 'email.send' ORDER BY id DESC LIMIT 1`)).rows[0].payload;
    expect(payload).toMatchObject({ to: 'ap@globex.test', subject: 'Your statement', attachments: [{ filename: 'Statement 2026-11-30.pdf', contentType: 'application/pdf' }] });
    const pdf = Buffer.from(payload.attachments[0].content, 'base64');
    for (const s of ['របាយការណ៍គណនី', '($100.00)']) expect(pdfHas(pdf, s), s).toBe(true);
    expect(JSON.stringify((await c.get(`/timeline/company/${company.id}`)).body)).toContain('statement_emailed');
    expect((await c.post(`/companies/${company.id}/statement/email`, { to: [], subject: 'x', until: '2026-11-30' })).status).toBe(400);
  });

  it('never leaves invoices out: someone who can’t open all of them gets no statement', async () => {
    const { c, me } = await signup();
    const roles = (await c.get('/roles')).body.data;
    const rep = roles.find((r: any) => r.name === 'Sales rep');
    await c.patch(`/roles/${rep.id}`, { grants: { ...rep.grants, deal: Object.fromEntries(Object.keys(rep.grants.deal).map((a) => [a, 'own'])), company: { ...rep.grants.company, view: 'all', edit: 'all' } } });
    const own = await inviteUser(c, 'Sales rep');
    const viewer = await inviteUser(c, 'Viewer');
    const company = (await c.post('/companies', { name: 'Globex' })).body;
    const url = `/companies/${company.id}`;
    const mail = { to: ['ap@globex.test'], subject: 'x', until: '2026-12-01' };
    await invoice(c, { companyId: company.id, ownerId: own.id }, '100', '2026-11-01', '2026-11-02');
    expect((await own.c.get(`${url}/balance`)).body).toMatchObject({ hidden: false, canEmail: true, currencies: [{ balance: '100.00' }] });
    expect((await own.c.get(`${url}/statement?until=2026-12-01`)).status).toBe(200);

    await invoice(c, { companyId: company.id, ownerId: me.user.id }, '900', '2026-11-01', '2026-11-02');
    const part = (await own.c.get(`${url}/balance`)).body;
    expect(part).toMatchObject({ hidden: true, canEmail: false, suggestedRecipients: [], currencies: [{ balance: '100.00' }] });
    expect(JSON.stringify(part)).not.toContain('900');
    const refused = await own.c.get(`${url}/statement?until=2026-12-01`);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'INCOMPLETE']);
    expect((await own.c.post(`${url}/statement/email`, mail)).status).toBe(403);

    // A viewer sees all of it but sends nothing.
    expect((await viewer.c.get(`${url}/balance`)).body).toMatchObject({ hidden: false, canEmail: false, currencies: [{ balance: '1000.00' }] });
    expect((await viewer.c.get(`${url}/statement?until=2026-12-01`)).status).toBe(200);
    expect((await viewer.c.post(`${url}/statement/email`, mail)).status).toBe(403);
    // A pipeline the role is kept out of counts as "can't open" as well.
    const deal = (await c.get(`/deals?companyId=${company.id}`)).body.data[0];
    await c.patch(`/pipelines/${deal.pipelineId}`, { allowedRoleIds: [roles.find((r: any) => r.name === 'Manager').id] });
    expect((await viewer.c.get(`${url}/balance`)).body).toMatchObject({ hidden: true, currencies: [], unpaid: [] });
    expect((await viewer.c.get(`${url}/statement?until=2026-12-01`)).status).toBe(403);

    const other = await signup('Other');
    for (const path of ['balance', 'statement?until=2026-12-01']) expect((await other.c.get(`${url}/${path}`)).status).toBe(404);
    expect((await other.c.post(`${url}/statement/email`, mail)).status).toBe(404);
    expect((await other.c.get(`/documents?companyId=${company.id}`)).body.total).toBe(0);
  });
});
