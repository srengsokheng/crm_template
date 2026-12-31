import { afterAll, describe, expect, it } from 'vitest';
import { parseCsv, suggestMapping } from '@crm/shared';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup, type Client } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

const csv = async (c: Client, url: string) => {
  const r = await c.raw('GET', url, { headers: {} });
  return { status: r.status, body: r.status === 200 ? parseCsv(String(r.body)) : null };
};

describe('list CSV export', () => {
  it('exports exactly what the list shows (filters, search, sort), with readable custom fields', async () => {
    const { c, me } = await signup();
    const tier = (await c.post('/fields', { entityType: 'contact', label: 'Tier', type: 'select', options: [{ id: 'g', label: 'Gold' }, { id: 's', label: 'Silver' }] })).body;
    await c.post('/fields', { entityType: 'contact', label: 'VIP', type: 'boolean' });
    const acme = (await c.post('/companies', { name: 'Acme' })).body;
    await c.post('/contacts', { firstName: 'Zed', lastName: 'Buyer', primaryCompanyId: acme.id, custom: { [tier.key]: 'g', vip: true }, methods: [{ kind: 'email', value: 'zed@example.com' }] });
    await c.post('/contacts', { firstName: 'Amy', lastName: 'Buyer', custom: { [tier.key]: 's' } });
    await c.post('/contacts', { firstName: 'Other', lastName: 'Person' });

    const all = await csv(c, '/contacts?format=csv&sort=name');
    expect(all.status).toBe(200);
    expect(all.body!.headers).toEqual(['ID', 'First name', 'Last name', 'Job title', 'Company', 'Email', 'Phone', 'Language', 'Owner', 'Created', 'Updated', 'Tier', 'VIP']);
    expect(all.body!.rows.map((r) => r[1])).toEqual(['Amy', 'Other', 'Zed']);
    const zed = all.body!.rows.find((r) => r[1] === 'Zed')!;
    expect([zed[4], zed[5], zed[8], zed[11], zed[12]]).toEqual(['Acme', 'zed@example.com', me.user.name, 'Gold', 'Yes']);

    const searched = await csv(c, '/contacts?format=csv&q=buyer&sort=-name&page=2&pageSize=1');
    expect(searched.body!.rows.map((r) => r[1])).toEqual(['Zed', 'Amy']); // all matches, not just one page

    const companies = await csv(c, '/companies?format=csv');
    expect(companies.body!.headers.slice(0, 2)).toEqual(['ID', 'Name']);
    expect(companies.body!.rows.map((r) => r[1])).toEqual(['Acme']);

    await c.post('/deals', { title: 'Big order', amount: '1500.50', companyId: acme.id });
    const deals = await csv(c, '/deals?format=csv');
    expect(deals.body!.rows.map((r) => [r[1], r[2], r[4], r[8]])).toEqual([['Big order', 'New', '1500.50', 'Acme']]);
    await c.post('/leads', { title: 'Website form', methods: [{ kind: 'email', value: 'lead@example.com' }] });
    const leads = await csv(c, '/leads?format=csv');
    expect(leads.body!.rows.map((r) => [r[1], r[5], r[7]])).toEqual([['Website form', 'lead@example.com', 'New']]);

    // Each export is in the audit log.
    const log = (await c.get('/audit-log?entityType=export')).body.data;
    expect(log.map((e: any) => [e.changes.entity, e.changes.count])).toEqual([['lead', 1], ['deal', 1], ['company', 1], ['contact', 2], ['contact', 3]]);
    expect(log[3].changes.filters).toMatchObject({ q: 'buyer', sort: '-name' });
  });

  it('products: the catalog as a price list the import understands', async () => {
    const { c } = await signup();
    const category = (await c.post('/product-categories', { name: 'Robots' })).body;
    await c.post('/products', { name: 'Robot arm', sku: 'R-1', unitPrice: '900.50', taxRate: 10, taxIncluded: true, unit: 'pcs', description: 'Six axes', categoryId: category?.id });
    await c.post('/products', { name: 'Gripper', unitPrice: '50', isActive: false });
    const r = await csv(c, '/products?format=csv&active=true');
    expect(r.body!.headers).toEqual(['ID', 'Product name', 'SKU', 'Category', 'Price', 'Currency', 'Unit', 'Tax %', 'Tax included', 'Active', 'Description', 'Created', 'Updated']);
    expect(r.body!.rows.map((x) => x.slice(1, 11))).toEqual([['Robot arm', 'R-1', 'Robots', '900.50', 'USD', 'pcs', '10.00', 'Yes', 'Yes', 'Six axes']]);
    const known = suggestMapping('product', r.body!.headers);
    expect(known).toEqual([null, 'name', 'sku', 'category', 'unitPrice', 'currency', 'unit', 'taxRate', 'taxIncluded', 'isActive', 'description', null, null]);
  });

  it('quotes and invoices: the open tab, what is still owed, and only for deals the person may export', async () => {
    const { c: admin } = await signup();
    await admin.post('/roles', { name: 'Own exporter', grants: { deal: { view: 'all', export: 'own', create: 'all', edit: 'all' } } });
    const rep = await inviteUser(admin, 'Own exporter', 'Exa');
    const viewer = await inviteUser(admin, 'Viewer');
    const invoice = async (c: Client, title: string, send: boolean) => {
      const deal = (await c.post('/deals', { title, amount: '100' })).body;
      const doc = (await c.post(`/deals/${deal.id}/documents`, { kind: 'invoice' })).body;
      const filled = await c.patch(`/documents/${doc.id}`, { billToName: `${title} Ltd`, dueDate: '2020-01-31', items: [{ name: 'Work', unitPrice: '100', quantity: '1' }] });
      expect(filled.status).toBe(200);
      if (send) expect((await c.post(`/documents/${doc.id}/status`, { status: 'sent' })).status).toBeLessThan(300);
      return doc.id as number;
    };
    const paid = await invoice(admin, 'Alpha', true);
    await invoice(admin, 'Beta', false);
    await invoice(rep.c, 'Gamma', true);
    expect((await admin.post(`/documents/${paid}/payments`, { amount: '30', paidOn: '2020-02-01' })).status).toBeLessThan(300);

    const all = await csv(admin, '/documents?format=csv&sort=billTo');
    expect(all.body!.headers).toEqual(['ID', 'Type', 'Number', 'Status', 'Customer', 'Deal', 'Issued', 'Due / valid until', 'Overdue', 'Currency', 'Discount', 'Before tax', 'Tax', 'Total', 'Paid', 'Balance', 'Paid on', 'Last emailed', 'Created']);
    const pick = (r: string[]) => [r[1], r[3], r[4], r[5], r[7], r[8], r[11], r[13], r[14], r[15]];
    expect(all.body!.rows.map(pick)).toEqual([
      ['invoice', 'overdue', 'Alpha Ltd', 'Alpha', '2020-01-31', 'Yes', '100.00', '100.00', '30.00', '70.00'],
      ['invoice', 'draft', 'Beta Ltd', 'Beta', '2020-01-31', 'No', '100.00', '100.00', '0.00', ''], // nobody owes a draft
      ['invoice', 'overdue', 'Gamma Ltd', 'Gamma', '2020-01-31', 'Yes', '100.00', '100.00', '0.00', '100.00'],
    ]);
    expect((await csv(admin, '/documents?format=csv&kind=invoice&status=overdue&q=alpha')).body!.rows.map((r) => r[5])).toEqual(['Alpha']);
    expect((await rep.c.get('/documents')).body.total).toBe(3); // sees all of them
    expect((await csv(rep.c, '/documents?format=csv')).body!.rows.map((r) => r[5])).toEqual(['Gamma']); // exports their own deals'
    expect((await csv(viewer.c, '/documents?format=csv')).status).toBe(403);
  });

  it('activities: the open tab in the reader’s time, with the records they belong to', async () => {
    const { c: admin } = await signup();
    await admin.patch('/workspace', { timezone: 'Asia/Phnom_Penh' });
    await admin.post('/roles', { name: 'Own exporter', grants: { activity: { view: 'all', export: 'own', create: 'all' } } });
    const exp = await inviteUser(admin, 'Own exporter', 'Exa');
    const rep = await inviteUser(admin, 'Sales rep');
    const deal = (await admin.post('/deals', { title: 'Robots', amount: '1' })).body;
    const contact = (await admin.post('/contacts', { firstName: 'Dara' })).body;
    await admin.post('/activities', { kind: 'call', subject: 'Call Dara', dueAt: '2035-03-01T01:30:00Z', durationMinutes: 15, priority: 'high', links: [{ entityType: 'deal', entityId: deal.id }, { entityType: 'contact', entityId: contact.id }] });
    await admin.post('/activities', { kind: 'task', subject: 'Hers', dueAt: '2035-03-02T20:00:00Z', assigneeId: exp.id });
    await admin.post('/activities', { kind: 'task', subject: 'No date yet' });

    const mine = await csv(admin, '/activities?format=csv&bucket=upcoming&assigneeId=me');
    expect(mine.body!.headers).toEqual(['ID', 'Type', 'Subject', 'Status', 'Due', 'Minutes', 'Priority', 'Assigned to', 'Records', 'Description', 'Location', 'Direction', 'Outcome', 'Completed', 'Created']);
    expect(mine.body!.rows).toHaveLength(1);
    expect(mine.body!.rows[0]!.slice(1, 7)).toEqual(['call', 'Call Dara', 'open', '2035-03-01 08:30', '15', 'high']); // 01:30 UTC
    expect(mine.body!.rows[0]![8]!.split('; ').sort()).toEqual(['Contact: Dara', 'Deal: Robots']);
    // Their own time zone wins over the workspace's.
    await exp.c.patch('/auth/profile', { name: 'Exa', timezone: 'Europe/Berlin' });
    const hers = await csv(exp.c, '/activities?format=csv&bucket=upcoming&assigneeId=all'); // sees both, exports own
    expect(hers.body!.rows.map((r) => [r[2], r[4]])).toEqual([['Hers', '2035-03-02 21:00']]);
    expect((await csv(rep.c, '/activities?format=csv')).status).toBe(403);
    const log = (await admin.get('/audit-log?entityType=export')).body.data;
    expect(log.map((e: any) => [e.changes.entity, e.changes.count])).toEqual([['activity', 1], ['activity', 1]]);
  });

  it('neutralises spreadsheet formulas in exported values', async () => {
    const { c } = await signup();
    await c.post('/contacts', { firstName: '=HYPERLINK("http://evil")', lastName: 'X' });
    const r = await c.raw('GET', '/contacts?format=csv', { headers: {} });
    expect(String(r.body)).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('needs the Export permission and only includes records in the export scope', async () => {
    const { c: admin } = await signup();
    const rep = await inviteUser(admin, 'Sales rep'); // view contacts: all, export: none
    expect((await csv(rep.c, '/contacts?format=csv')).status).toBe(403);
    expect((await rep.c.get('/contacts')).status).toBe(200); // the list itself still works
    await admin.post('/roles', { name: 'Own exporter', grants: { contact: { view: 'all', export: 'own', create: 'all' } } });
    const exp = await inviteUser(admin, 'Own exporter', 'Exa');
    await admin.post('/contacts', { firstName: 'Admin', lastName: 'Owned' });
    await exp.c.post('/contacts', { firstName: 'Exa', lastName: 'Owned' });
    expect((await exp.c.get('/contacts')).body.total).toBe(2); // sees both
    expect((await csv(exp.c, '/contacts?format=csv')).body!.rows.map((r) => r[1])).toEqual(['Exa']); // exports only own
  });

  it('never exports another workspace', async () => {
    const a = await signup('Alpha');
    const b = await signup('Beta');
    await b.c.post('/contacts', { firstName: 'Secret' });
    expect((await csv(a.c, '/contacts?format=csv')).body!.rows).toEqual([]);
  });
});
