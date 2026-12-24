// A customer's history also shows their deals and leads. What was written there (notes, calls, tasks, amounts) is only
// for people who may open that deal or lead; others see at most a neutral line that it was created, won or lost.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { getApp, inviteUser, signup } from './helpers.ts';

type Client = Awaited<ReturnType<typeof signup>>['c'];
type User = Awaited<ReturnType<typeof inviteUser>>;
let owner: Client;
let rep: User; // sees deals and leads of their team only: here, their own
let mate: User; // in the rep's team
let viewer: User; // sees all shared deals and leads
let contact: { id: number }, company: { id: number }, hidden: { id: number }, own: { id: number };

const now = () => new Date().toISOString();
const call = async (c: Client, subject: string, links: { entityType: string; entityId: number }[], more: Record<string, unknown> = {}) => {
  const r = await c.post('/activities', { kind: 'call', subject, description: `${subject} details`, status: 'done', dueAt: now(), links, ...more });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: number };
};
const note = async (c: Client, entityType: string, entityId: number, body: string) =>
  expect((await c.post('/notes', { entityType, entityId, body })).status).toBe(201);
/** The whole history over all pages, as text (everything the browser receives) and as items. */
const history = async (c: Client, type: string, id: number, kind = 'all', limit = 100) => {
  const items: any[] = [];
  let before = '', text = '', pages = 0;
  do {
    const r = await c.get(`/timeline/${type}/${id}?kind=${kind}&limit=${limit}${before ? `&before=${before}` : ''}`);
    expect(r.status).toBe(200);
    text += JSON.stringify(r.body); items.push(...r.body.items); before = r.body.nextCursor ?? ''; pages += 1;
  } while (before && pages < 50);
  return { items, text, pages, notes: items.filter((i) => i.type === 'note').map((i) => i.data.body), activities: items.filter((i) => i.type === 'activity').map((i) => i.data.subject) };
};

beforeAll(async () => {
  owner = (await signup()).c;
  rep = await inviteUser(owner, 'Sales rep', 'Rita');
  mate = await inviteUser(owner, 'Sales rep', 'Mony');
  viewer = await inviteUser(owner, 'Viewer', 'Vuthy');
  expect((await owner.post('/teams', { name: 'North', memberIds: [rep.id, mate.id] })).status).toBe(201);
  company = (await owner.post('/companies', { name: 'Angkor Foods' })).body;
  contact = (await owner.post('/contacts', { firstName: 'Dara' })).body;
  hidden = (await owner.post('/deals', { title: 'Hidden title', amount: '98765.43', contactIds: [contact.id], companyId: company.id })).body;
  own = (await owner.post('/deals', { title: 'Own title', contactIds: [contact.id], companyId: company.id, ownerId: mate.id })).body;
  await note(owner, 'deal', hidden.id, 'Hidden note');
  await call(owner, 'Hidden call', [{ entityType: 'deal', entityId: hidden.id }]);
  await note(owner, 'deal', own.id, 'Team note');
  await call(owner, 'Team call', [{ entityType: 'deal', entityId: own.id }]);
  await note(owner, 'contact', contact.id, 'Customer note');
  await call(owner, 'Customer call', [{ entityType: 'contact', entityId: contact.id }]);
});
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('a customer’s history and deals the reader may not open', () => {
  it('keeps their notes and calls out of the contact page', async () => {
    expect((await rep.c.get(`/deals/${hidden.id}`)).status).toBe(403);
    const h = await history(rep.c, 'contact', contact.id);
    expect(h.notes.sort()).toEqual(['Customer note', 'Team note']);
    expect(h.activities.sort()).toEqual(['Customer call', 'Team call']);
    expect(h.text).not.toMatch(/Hidden|98765/);
  });

  it('and out of the company page', async () => {
    const h = await history(rep.c, 'company', company.id);
    expect(h.notes).toEqual(['Team note']);
    expect(h.activities).toEqual(['Team call']);
    expect(h.text).not.toMatch(/Hidden|98765/);
  });

  it('with each filter and on every page', async () => {
    expect((await history(rep.c, 'contact', contact.id, 'note')).notes.sort()).toEqual(['Customer note', 'Team note']);
    expect((await history(rep.c, 'contact', contact.id, 'activity')).activities.sort()).toEqual(['Customer call', 'Team call']);
    expect((await history(rep.c, 'contact', contact.id, 'event')).text).not.toMatch(/Hidden|98765/);
    const paged = await history(rep.c, 'contact', contact.id, 'all', 1);
    expect(paged.pages).toBeGreaterThan(5);
    expect(paged.text).not.toMatch(/Hidden|98765/);
    expect(paged.items.map((i) => `${i.type}${i.data.id}`)).toEqual((await history(rep.c, 'contact', contact.id)).items.map((i) => `${i.type}${i.data.id}`));
  });

  it('shows only that the deal was created, won or lost: no title, amount, stage or reason', async () => {
    const lost = (await owner.get('/meta')).body.pipelines.find((p: any) => p.entityType === 'deal' && p.isDefault).stages.find((s: any) => s.kind === 'lost');
    const d = (await owner.post('/deals', { title: 'Hidden lost title', amount: '4321.00', contactIds: [contact.id] })).body;
    const moved = await owner.post(`/deals/${d.id}/move`, { stageId: lost.id, lostNote: 'Hidden reason' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const h = await history(rep.c, 'contact', contact.id, 'event');
    const lines = h.items.filter((i) => i.data.entityType === 'deal' && i.data.entityId === d.id);
    expect(lines.map((i) => i.data.action)).toEqual(['lost', 'created']);
    for (const l of lines) { expect(l.data.changes).toEqual({}); expect(l.data.entityTitle).toBeNull(); }
    // Someone who may open it still gets the details.
    const seen = (await history(viewer.c, 'contact', contact.id, 'event')).items.filter((i) => i.data.entityId === d.id && i.data.entityType === 'deal');
    expect(seen.map((i) => i.data.entityTitle)).toEqual(['Hidden lost title', 'Hidden lost title']);
    expect(seen[1].data.changes).toMatchObject({ title: 'Hidden lost title' });
  });

  it('leaves the full history to people who may open every deal', async () => {
    for (const c of [owner, viewer.c]) {
      const h = await history(c, 'contact', contact.id);
      expect(h.notes.sort()).toEqual(['Customer note', 'Hidden note', 'Team note']);
      expect(h.activities.sort()).toEqual(['Customer call', 'Hidden call', 'Team call']);
    }
  });

  it('a private deal is hidden even from people who see all shared deals', async () => {
    const person = (await owner.post('/contacts', { firstName: 'Sokha' })).body;
    const d = (await owner.post('/deals', { title: 'Hidden private', visibility: 'private', contactIds: [person.id] })).body;
    await note(owner, 'deal', d.id, 'Hidden private note');
    expect((await history(viewer.c, 'contact', person.id)).text).not.toContain('Hidden');
    expect((await history(owner, 'contact', person.id)).notes).toEqual(['Hidden private note']);
  });

  it('a deal in a pipeline the role is blocked from does not show at all', async () => {
    const p = await owner.post('/pipelines', { entityType: 'deal', name: 'Board' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const person = (await owner.post('/contacts', { firstName: 'Bopha' })).body;
    const stage = (await owner.get('/meta')).body.pipelines.find((x: any) => x.id === p.body.id).stages[0];
    const d = await owner.post('/deals', { title: 'Hidden board deal', pipelineId: p.body.id, stageId: stage.id, contactIds: [person.id], ownerId: rep.id });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    await note(owner, 'deal', d.body.id, 'Hidden board note');
    const manager = (await owner.get('/roles')).body.data.find((r: any) => r.name === 'Manager');
    expect((await owner.patch(`/pipelines/${p.body.id}`, { allowedRoleIds: [manager.id] })).status).toBe(200);
    const h = await history(rep.c, 'contact', person.id);
    expect(h.text).not.toContain('Hidden');
    expect(h.items.filter((i) => i.data.entityType === 'deal')).toEqual([]);
  });
});

describe('calls and tasks', () => {
  it('someone’s own work on a deal they may not open stays in their view, without the deal’s name', async () => {
    const person = (await owner.post('/contacts', { firstName: 'Vanna' })).body;
    const d = (await owner.post('/deals', { title: 'Hidden handover', contactIds: [person.id] })).body;
    await call(owner, 'Call I made', [{ entityType: 'deal', entityId: d.id }], { assigneeId: rep.id });
    await call(owner, 'Someone else’s call', [{ entityType: 'deal', entityId: d.id }]);
    const h = await history(rep.c, 'contact', person.id);
    expect(h.activities).toEqual(['Call I made']);
    expect(h.text).not.toContain('Hidden');
    expect((await history(mate.c, 'contact', person.id)).activities).toEqual(['Call I made']); // same team
  });

  it('one linked to the customer and to a deal shows, but does not name the deal', async () => {
    const person = (await owner.post('/contacts', { firstName: 'Kosal' })).body;
    const d = (await owner.post('/deals', { title: 'Hidden link', contactIds: [person.id] })).body;
    const links = [{ entityType: 'contact', entityId: person.id }, { entityType: 'deal', entityId: d.id }];
    await call(owner, 'Shared call', links);
    await call(owner, 'Next step', links, { status: 'open' });
    const r = (await rep.c.get(`/timeline/contact/${person.id}`)).body;
    expect(r.items.filter((i: any) => i.type === 'activity').map((i: any) => i.data.subject)).toEqual(['Shared call']);
    expect(r.upcoming.map((a: any) => a.subject)).toEqual(['Next step']);
    expect(JSON.stringify(r)).not.toContain('Hidden');
    expect(r.upcoming[0].links.map((l: any) => l.title).sort()).toEqual(['Kosal', 'Restricted deal']);
    expect(JSON.stringify((await owner.get(`/timeline/contact/${person.id}`)).body.upcoming[0].links)).toContain('Hidden link');
  });
});

describe('leads and deleted records', () => {
  const convert = async (title: string) => {
    const lead = (await owner.post('/leads', { title, firstName: 'Lina', lastName: title.split(' ')[1] })).body;
    await note(owner, 'lead', lead.id, `${title} note`);
    const r = await owner.post(`/leads/${lead.id}/convert`, { contact: { mode: 'create' }, company: { mode: 'skip' }, deal: { create: true, title: `${title} deal` } });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const row = (await pool.query('SELECT converted_contact_id AS contact, (SELECT id FROM deals WHERE lead_id = l.id) AS deal FROM leads l WHERE id = $1', [lead.id])).rows[0];
    return { lead: lead.id as number, contact: Number(row.contact), deal: Number(row.deal) };
  };

  it('a converted lead’s notes show on the contact and the deal only to people who may open the lead', async () => {
    const x = await convert('Hidden Lead');
    expect(x.contact).toBeGreaterThan(0); expect(x.deal).toBeGreaterThan(0);
    expect((await history(rep.c, 'contact', x.contact)).notes).toEqual([]);
    expect((await history(owner, 'contact', x.contact)).notes).toEqual(['Hidden Lead note']);
    // The deal is handed to the rep; the lead it came from is not.
    expect((await owner.patch(`/deals/${x.deal}`, { ownerId: rep.id })).status).toBe(200);
    expect((await history(rep.c, 'deal', x.deal)).notes).toEqual([]);
    expect((await history(owner, 'deal', x.deal)).notes).toEqual(['Hidden Lead note']);
  });

  it('nothing of a deleted deal or lead stays on the customer’s page; restoring brings it back', async () => {
    const x = await convert('Deleted Lead');
    await note(owner, 'deal', x.deal, 'Deleted deal note');
    expect((await history(owner, 'contact', x.contact)).notes.sort()).toEqual(['Deleted Lead note', 'Deleted deal note']);
    expect((await owner.del(`/deals/${x.deal}`)).status).toBe(204);
    const h = await history(owner, 'contact', x.contact);
    expect(h.notes).toEqual(['Deleted Lead note']);
    expect(h.items.filter((i) => i.data.entityType === 'deal')).toEqual([]);
    expect((await owner.post(`/deals/${x.deal}/restore`, {})).status).toBeLessThan(300);
    expect((await history(owner, 'contact', x.contact)).notes.sort()).toEqual(['Deleted Lead note', 'Deleted deal note']);
  });
});
