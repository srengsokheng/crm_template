import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ct, customerDate, customerLetter, formatFilters, parseLanguageCell } from '@crm/shared';
import { pool } from '../src/db/pool.ts';
import { customerLanguage } from '../src/lib/customerLanguage.ts';
import { pdfUnicodeString } from '../src/lib/pdfFonts.ts';
import { runRecurringInvoices } from '../src/routes/recurring.ts';
import { drainJobs, getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const pdfHas = (pdf: Buffer, text: string) => pdf.toString('latin1').includes(pdfUnicodeString(text).slice(5, -1)) || pdf.toString('latin1').includes(text);
const ok = async (r: Promise<{ status: number; body: any }>) => { const x = await r; if (x.status >= 300) throw new Error(JSON.stringify(x.body)); return x.body; };
const pub = async (method: 'GET' | 'POST', url: string, body?: unknown) =>
  (await (await getApp()).inject({ method, url: `/api/v1/public${url}`, ...(body ? { payload: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })).json();
const lastMail = async (to: string) => JSON.stringify((await pool.query(`SELECT payload FROM jobs WHERE type = 'email.send' AND payload::text LIKE $1 ORDER BY id DESC LIMIT 1`, [`%${to}%`])).rows[0]?.payload);
const KM = 'វិក្កយបត្រ';

describe('a customer’s own language', () => {
  let s: Awaited<ReturnType<typeof signup>>, c: Client;
  const setWorkspace = async (customerLanguage: string) => ok(c.put('/settings/documents', { ...(await ok(c.get('/settings/documents'))), customerLanguage }));
  beforeAll(async () => { s = await signup(); c = s.c; });

  async function sentInvoice(deal: { id: number }) {
    await ok(c.put(`/deals/${deal.id}/line-items`, { items: [{ name: 'Robot arm', unitPrice: '100', quantity: 1, unit: 'pcs' }] }));
    const inv = await ok(c.post(`/deals/${deal.id}/documents`, { kind: 'invoice' }));
    return ok(c.post(`/documents/${inv.id}/status`, { status: 'sent' }));
  }

  it('goes: the person’s, else their company’s, else the workspace’s', async () => {
    const ws = s.me.workspace.id;
    const company = await ok(c.post('/companies', { name: 'Umbrella', language: 'both' }));
    const sok = await ok(c.post('/contacts', { firstName: 'Sok', primaryCompanyId: company.id, language: 'km' }));
    const ann = await ok(c.post('/contacts', { firstName: 'Ann', primaryCompanyId: company.id }));
    const bob = await ok(c.post('/contacts', { firstName: 'Bob' }));
    const deal = await ok(c.post('/deals', { title: 'Arms', companyId: company.id, contactIds: [ann.id, sok.id] }));
    const alone = await ok(c.post('/deals', { title: 'Company only', companyId: company.id }));
    const none = await ok(c.post('/deals', { title: 'Nobody' }));
    const all = async () => Promise.all([{ contactId: sok.id }, { contactId: ann.id }, { contactId: bob.id }, { companyId: company.id }, { dealId: deal.id }, { dealId: alone.id }, { dealId: none.id }, {}].map((w) => customerLanguage(ws, w)));
    expect(await all()).toEqual(['km', 'both', 'en', 'both', 'both', 'both', 'en', 'en']);
    // Sok becomes the main contact of the deal; the workspace changes to Khmer.
    await pool.query('UPDATE deal_contacts SET is_primary = (contact_id = $2) WHERE deal_id = $1', [deal.id, sok.id]);
    await setWorkspace('km');
    expect(await all()).toEqual(['km', 'both', 'km', 'both', 'km', 'both', 'km', 'km']);
    // English is a choice too, not "nothing chosen".
    await ok(c.patch(`/contacts/${sok.id}`, { language: 'en' }));
    expect(await customerLanguage(ws, { dealId: deal.id })).toBe('en');
    // A deleted contact no longer decides.
    await ok(c.del(`/contacts/${sok.id}`));
    expect(await customerLanguage(ws, { dealId: deal.id })).toBe('both');
    await setWorkspace('en');
    // Another workspace learns nothing about these.
    const other = await signup();
    await pool.query(`UPDATE contacts SET language = 'km' WHERE id = $1`, [ann.id]);
    expect(await Promise.all([{ contactId: ann.id }, { companyId: company.id }, { dealId: deal.id }].map((w) => customerLanguage(other.me.workspace.id, w)))).toEqual(['en', 'en', 'en']);
  });

  it('decides the invoice PDF, its page, email, receipt and statement; others keep theirs', async () => {
    const sok = await ok(c.post('/contacts', { firstName: 'Sokha', language: 'km', methods: [{ kind: 'email', value: 'sokha@umbrella.test' }] }));
    const ann = await ok(c.post('/contacts', { firstName: 'Anna', methods: [{ kind: 'email', value: 'anna@umbrella.test' }] }));
    const deals = [await ok(c.post('/deals', { title: 'Khmer', contactIds: [sok.id] })), await ok(c.post('/deals', { title: 'English', contactIds: [ann.id] }))];
    const [km, en] = [await sentInvoice(deals[0]), await sentInvoice(deals[1])];
    expect([km.lang, en.lang]).toEqual(['km', 'en']);
    const pdf = async (url: string) => (await c.download(url)).body as Buffer;
    expect(pdfHas(await pdf(`/documents/${km.id}/pdf`), KM)).toBe(true);
    expect(pdfHas(await pdf(`/documents/${en.id}/pdf`), KM)).toBe(false);
    const page = (d: any) => pub('GET', `/documents/${d.customerUrl.split('/d/')[1]}`);
    expect([(await page(km)).lang, (await page(en)).lang]).toEqual(['km', 'en']);
    for (const [d, to] of [[km, 'sokha@umbrella.test'], [en, 'anna@umbrella.test']] as const) await ok(c.post(`/documents/${d.id}/email`, { to: [to], subject: 'Hi', message: 'Hi' }));
    expect(await lastMail('sokha@umbrella.test')).toContain(ct('km', 'viewPay'));
    expect(await lastMail('anna@umbrella.test')).toContain(ct('en', 'viewPay'));
    // The reminder is written for them.
    await ok(c.post(`/documents/${km.id}/remind`, {}));
    expect(await lastMail('sokha@umbrella.test')).toContain(ct('km', 'reminderSubject', { number: km.number, company: s.me.workspace.name }));

    const paid = await ok(c.post(`/documents/${km.id}/payments`, { amount: '40', paidOn: '2026-12-01', method: 'KHQR' }));
    expect(pdfHas(await pdf(`/documents/${km.id}/payments/${paid.payments[0].id}/receipt`), ct('km', 'receipt'))).toBe(true);
    expect((await ok(c.get(`/contacts/${sok.id}/balance`))).lang).toBe('km');
    expect(pdfHas(await pdf(`/contacts/${sok.id}/statement?until=2026-12-31`), ct('km', 'statement'))).toBe(true);
    expect(pdfHas(await pdf(`/contacts/${ann.id}/statement?until=2026-12-31`), ct('km', 'statement'))).toBe(false);
  });

  it('a recurring invoice’s email is written in it', async () => {
    const sok = await ok(c.post('/contacts', { firstName: 'Dara', language: 'km', methods: [{ kind: 'email', value: 'dara@umbrella.test' }] }));
    const inv = await sentInvoice(await ok(c.post('/deals', { title: 'Monthly', contactIds: [sok.id] })));
    const today = new Date().toISOString().slice(0, 10);
    await ok(c.post('/recurring-invoices', { sourceId: inv.id, everyMonths: 1, startOn: today, endsAfter: 1, mode: 'send', emailTo: ['dara@umbrella.test'] }));
    expect(await runRecurringInvoices()).toBe(1);
    const mail = await lastMail('dara@umbrella.test');
    for (const t of [ct('km', 'mailInvoice'), ct('km', 'mailRegards'), ct('km', 'viewPay')]) expect(mail).toContain(t);
    expect(mail).not.toContain('Please find');
  });

  it('a booking: the email is in it; the page behind the link says nothing to a stranger who typed their email', async () => {
    const sok = await ok(c.post('/contacts', { firstName: 'Bopha', language: 'km', methods: [{ kind: 'email', value: 'bopha@umbrella.test' }, { kind: 'phone', value: '+855 12 345 678' }] }));
    const p = await ok(c.post('/booking-pages', { title: 'Visit', slug: `lang-${Date.now().toString(36)}`, hostId: s.me.user.id, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 3, video: true }));
    const info = await pub('GET', `/book/${p.slug}`);
    expect(info.lang).toBe('en'); // nobody known yet
    const slots = info.days.flatMap((d: any) => d.slots) as string[];
    const book = async (i: number, phone: string) => {
      const r = await pub('POST', `/book/${p.slug}`, { start: slots[i], name: 'B', email: 'bopha@umbrella.test', phone, note: '' });
      expect(r, JSON.stringify(r)).toMatchObject({ email: 'bopha@umbrella.test' });
      expect(JSON.stringify(r)).not.toContain('km');
      const mail = await lastMail('bopha@umbrella.test');
      expect(mail).toContain(customerDate('km', slots[i]).split(' ')[1]); // their month name
      const token = /\/booking\/([A-Za-z0-9_-]+)/.exec(mail)![1];
      const b = await pub('GET', `/bookings/${token}`);
      return [b.lang, (await pub('GET', `/calls/${b.videoUrl.split('/join/')[1]}`)).lang];
    };
    expect((await pool.query('SELECT count(*)::int AS n FROM contacts WHERE id = $1', [sok.id])).rows[0].n).toBe(1);
    expect(await book(3, '+85512345678')).toEqual(['km', 'km']);
    expect(await book(8, '')).toEqual(['km', 'km']);
    expect(await book(13, '+85599999999')).toEqual(['en', 'en']);
  });

  it('is a field like others: checked, exported, filtered, merged, changed in bulk, imported, and lockable', async () => {
    expect((await c.post('/contacts', { firstName: 'X', language: 'fr' })).body.error.fields.language).toBe('Pick a language');
    expect((await c.post('/companies', { name: 'X', language: '' })).status).toBe(400);
    const a = await ok(c.post('/contacts', { firstName: 'Lang-A' }));
    const b = await ok(c.post('/contacts', { firstName: 'Lang-B', language: 'km' }));
    expect((await ok(c.get(`/contacts/${b.id}`))).language).toBe('km');
    const names = async (op: 'any' | 'empty', ...values: string[]) => (await ok(c.get(`/contacts?q=Lang-&filter=${encodeURIComponent(formatFilters([{ key: 'language', op, values }]))}`))).data.map((x: any) => x.firstName);
    expect(await names('any', 'km', 'both')).toEqual(['Lang-B']);
    expect(await names('empty')).toEqual(['Lang-A']);
    expect(await names('any', "km'; DROP TABLE contacts; --")).toEqual([]);
    const csv = (await c.download('/contacts?q=Lang-B&format=csv')).body.toString();
    expect(csv.split('\n')[0]).toContain('Language');
    expect(csv).toContain('Khmer');
    // Merge: the kept record's empty language is filled from the other one.
    await ok(c.post('/merge/contact', { survivorId: a.id, mergedId: b.id }));
    expect((await ok(c.get(`/contacts/${a.id}`))).language).toBe('km');
    // Emptying it is possible, and is in the history.
    await ok(c.patch(`/contacts/${a.id}`, { language: null }));
    expect((await ok(c.get(`/contacts/${a.id}`))).language).toBe(null);
    expect(JSON.stringify(await ok(c.get(`/timeline/contact/${a.id}`)))).toContain('"language":["km",null]');

    const { c: rep } = await inviteUser(c, 'Sales rep');
    const mine = await ok(rep.post('/companies', { name: 'Rep & Co', language: 'both' }));
    const role = (await ok(c.get('/roles'))).data.find((r: any) => r.name === 'Sales rep');
    await ok(c.patch(`/roles/${role.id}`, { fieldRules: { company: { language: 'readonly' } } }));
    expect((await rep.patch(`/companies/${mine.id}`, { language: 'en' })).status).toBe(403);
    expect((await ok(rep.get(`/companies/${mine.id}`))).language).toBe('both');
  });

  it('comes along in an import, in any spelling; an unknown one is that row’s error', async () => {
    const up = await ok(c.post('/imports', { entityType: 'contact', fileName: 'p.csv', content: 'Name,Email,Language\nChan,chan@import.test,ខ្មែរ\nDany,dany@import.test,EN\nLuc,luc@import.test,French\nMey,mey@import.test,\n' }));
    expect(up.mapping).toEqual(['fullName', 'email', 'language']);
    const cfg = { mapping: up.mapping, options: up.options };
    expect(JSON.stringify(await ok(c.post(`/imports/${up.id}/preview`, cfg)))).toContain('\\"French\\" is not one of English, Khmer or Both');
    await ok(c.post(`/imports/${up.id}/run`, cfg));
    await drainJobs();
    const rows = (await pool.query(`SELECT first_name, language FROM contacts WHERE workspace_id = $1 AND first_name IN ('Chan', 'Dany', 'Luc', 'Mey') ORDER BY 1`, [s.me.workspace.id])).rows;
    expect(rows).toEqual([{ first_name: 'Chan', language: 'km' }, { first_name: 'Dany', language: 'en' }, { first_name: 'Mey', language: null }]);
  });

  it('cells and letters', () => {
    expect(['Khmer', 'ខ្មែរ', ' KM ', 'english', 'EN', 'Both', 'Khmer + English', 'ខ្មែរ + English', 'French', ''].map(parseLanguageCell)).toEqual(['km', 'km', 'km', 'en', 'en', 'both', 'both', 'both', null, null]);
    expect(customerLetter('en', 'Ann', 'Text.', 'Sok')).toBe('Hello Ann,\n\nText.\n\nKind regards,\nSok');
    expect(customerLetter('en', ' ', 'Text.', 'Sok')).toBe('Hello,\n\nText.\n\nKind regards,\nSok');
    expect(customerLetter('km', '', 'Text.', 'Sok')).toBe('ជម្រាបសួរ,\n\nText.\n\nដោយក្តីគោរព,\nSok');
  });
});
