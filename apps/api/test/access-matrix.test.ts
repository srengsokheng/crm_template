/**
 * Who can reach what, checked on every route of the API: signed out, from another workspace, and with a role that may
 * do nothing or only look. The routes are read from the server, so a new one is checked as soon as it exists; one with
 * an id needs a line in `target` (whose record it is about), or the test says so.
 */
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { client, getApp, inviteUser, signup, uniq, type Client } from './helpers.ts';

/** In every text of the owner's workspace; must never be in an answer to anyone else. */
const MARK = 'Zebra';
type Ids = Record<string, number | string>;
interface Route { method: string; url: string }
let routes: Route[] = [], all: Route[] = [];
let slug = '', chatKey = '', otherCookie = '';
let owner: Awaited<ReturnType<typeof signup>>, other: Awaited<ReturnType<typeof signup>>;
let nothing: Client, viewer: Client, ownOnly: Client;
let a: Ids, b: Ids;

const today = new Date().toISOString().slice(0, 10);
const soon = new Date(Date.now() + 3 * 86400_000).toISOString();
const ok = async <T = any>(r: Promise<{ status: number; body: T }>): Promise<T> => {
  const x = await r;
  if (x.status >= 300) throw new Error(`setup: ${x.status} ${JSON.stringify(x.body)}`);
  return x.body;
};

/** One of everything in a workspace, with `mark` in the texts. */
async function furnish(w: Awaited<ReturnType<typeof signup>>, mark: string): Promise<Ids> {
  const { c, app } = w;
  const type = w.dict('contact_type')[0]?.id ?? w.meta.dictionaries[0].id;
  const stage = w.dealPipeline.stages[0].id;
  const company = (await ok(c.post('/companies', { name: `${mark} Ltd` }))).id;
  const contact = (await ok(c.post('/contacts', { firstName: mark, lastName: 'One', companyIds: [company], methods: [{ kind: 'email', value: `${uniq(mark.toLowerCase())}@example.com` }] }))).id;
  const contact2 = (await ok(c.post('/contacts', { firstName: mark, lastName: 'Two' }))).id;
  const merged = (await ok(c.post('/contacts', { firstName: mark, lastName: 'Three' }))).id;
  const kept = (await ok(c.post('/contacts', { firstName: mark, lastName: 'Four' }))).id;
  await ok(c.post('/merge/contact', { survivorId: kept, mergedId: merged }));
  const undoable = (await pool.query('SELECT max(id)::int AS id FROM merge_snapshots WHERE workspace_id = $1', [w.me.workspace.id])).rows[0].id;
  const category = (await ok(c.post('/product-categories', { name: `${mark} things` }))).id;
  const product = (await ok(c.post('/products', { name: `${mark} food`, unitPrice: '10', categoryId: category }))).id;
  const deal = (await ok(c.post('/deals', { title: `${mark} deal`, companyId: company, contactIds: [contact], currency: 'USD' }))).id;
  await ok(c.put(`/deals/${deal}/line-items`, { items: [{ productId: product, name: `${mark} food`, unitPrice: '10', quantity: 2 }] }));
  const won = (await ok(c.post('/deals', { title: `${mark} won`, contactIds: [contact] }))).id;
  await ok(c.post(`/deals/${won}/close`, { outcome: 'won' }));
  const lead = (await ok(c.post('/leads', { title: `${mark} lead`, lastName: mark }))).id;
  const activity = (await ok(c.post('/activities', { kind: 'meeting', subject: `${mark} meeting`, dueAt: soon, links: [{ entityType: 'deal', entityId: deal }] }))).id;
  const note = (await ok(c.post('/notes', { entityType: 'deal', entityId: deal, body: `${mark} note` }))).id;
  const attachment = (await ok(c.upload(`/attachments?entityType=deal&entityId=${deal}&fileName=${mark}.txt`, Buffer.from(`${mark} file`), { 'x-file-type': 'text/plain' }))).id;
  const document = (await ok(c.post(`/deals/${deal}/documents`, { kind: 'invoice' }))).id;
  await ok(c.patch(`/documents/${document}`, { billToName: mark, notes: mark }));
  await ok(c.post(`/documents/${document}/status`, { status: 'sent' }));
  await ok(c.post(`/documents/${document}/payments`, { amount: '5', paidOn: today, note: mark }));
  const payment = (await pool.query('SELECT max(id)::int AS id FROM document_payments WHERE document_id = $1', [document])).rows[0].id;
  const recurring = (await ok(c.post('/recurring-invoices', { sourceId: document, everyMonths: 1, startOn: soon.slice(0, 10), mode: 'draft' }))).id;
  const page = (await ok(c.post('/booking-pages', { title: `${mark} visit`, slug: uniq('page-'), hostId: w.me.user.id, durationMinutes: 30, days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:30', minNoticeHours: 1, daysAhead: 5 })));
  const slots = await ok(client(app).get(`/public/book/${page.slug}`));
  await ok(client(app).post(`/public/book/${page.slug}`, { start: slots.days.at(-1).slots[0], name: mark, email: `${uniq(mark.toLowerCase())}@example.com`, note: mark }));
  const booking = (await pool.query('SELECT max(id)::int AS id FROM bookings WHERE workspace_id = $1', [w.me.workspace.id])).rows[0].id;
  const channel = await ok(c.post('/channels', { kind: 'webchat', name: `${mark} chat` }));
  await ok(client(app).post(`/public/webchat/${channel.publicKey}/messages`, { visitorId: uniq('visitor-aaaaaaaaaaaaaaaa'), body: `${mark} hello`, name: mark }));
  const conversation = (await pool.query('SELECT max(id)::int AS id FROM conversations WHERE workspace_id = $1', [w.me.workspace.id])).rows[0].id;
  const comment = (await ok(c.post(`/inbox/conversations/${conversation}/comments`, { body: `${mark} comment` }))).id;
  const message = (await ok(c.post(`/inbox/conversations/${conversation}/messages`, { body: `${mark} reply` }))).id;
  await ok(c.upload(`/inbox/conversations/${conversation}/files?fileName=${mark}.txt`, Buffer.from(mark), { 'x-file-type': 'text/plain' }));
  const chatFile = (await pool.query('SELECT max(id)::int AS id FROM message_files WHERE workspace_id = $1', [w.me.workspace.id])).rows[0].id;
  const call = (await ok(c.post('/calls', { title: `${mark} call`, activityId: activity }))).id;
  const reply = (await ok(c.post('/inbox/saved-replies', { title: `${mark}`, body: mark, shared: true }))).id;
  const view = (await ok(c.post('/views', { entityType: 'deal', name: mark, query: {}, shared: true }))).id;
  const rule = (await ok(c.post('/automation-rules', { entityType: 'deal', pipelineId: w.dealPipeline.id, trigger: 'stage_entered', stageId: stage, action: 'add_note', config: { text: mark } }))).id;
  const imported = (await ok(c.post('/imports', { entityType: 'contact', fileName: `${mark}.csv`, content: `First name\n${mark}\n` }))).id;
  const broadcast = (await ok(c.post('/broadcasts', { name: mark, channelKind: 'email', subject: mark, body: mark }))).id;
  const pipeline = await ok(c.post('/pipelines', { entityType: 'deal', name: `${mark} pipeline` }));
  const field = (await ok(c.post('/fields', { entityType: 'deal', label: `${mark} field`, type: 'text' }))).id;
  const item = (await ok(c.post('/dictionaries', { kind: 'contact_type', label: `${mark} type` }))).id;
  const role = (await ok(c.post('/roles', { name: `${mark} role`, grants: {} }))).id;
  const team = (await ok(c.post('/teams', { name: `${mark} team`, memberIds: [] }))).id;
  const rate = (await ok(c.post('/exchange-rates', { currency: 'EUR', rate: '1.1', validFrom: today }))).id;
  const user = (await inviteUser(c, 'Sales rep', `${mark} Rep`)).id;
  const calendar = (await pool.query(`INSERT INTO outside_calendars (workspace_id, user_id, name, host, url_hash, url_sealed, next_check_at)
    VALUES ($1, $2, $3, 'calendar.example.test', $3, 'x', now() + interval '1 day') RETURNING id::int`, [w.me.workspace.id, w.me.user.id, mark])).rows[0].id;
  return { company, contact, contact2, undoable, category, product, deal, won, lead, activity, note, attachment, document, payment, recurring, page: page.id, booking, channel: channel.id, conversation, comment,
    message, chatFile, call, reply, view, rule, imported, broadcast, pipeline: pipeline.id, stage, field, item, role, team, rate, user, type, calendar };
}

/** Whose record a route is about: `:id` (and further ids) from a furnished workspace. */
const target: [RegExp, (i: Ids) => Ids][] = [
  [/^\/contacts\//, (i) => ({ id: i.contact })], [/^\/companies\//, (i) => ({ id: i.company })], [/^\/deals\/:id\/reopen/, (i) => ({ id: i.won })], [/^\/deals\//, (i) => ({ id: i.deal })], [/^\/leads\//, (i) => ({ id: i.lead })],
  [/^\/activities\//, (i) => ({ id: i.activity })], [/^\/notes\//, (i) => ({ id: i.note })], [/^\/(history|timeline|automation-runs)\/:type/, (i) => ({ type: 'deal', id: i.deal })],
  [/^\/inbox\/conversations\//, (i) => ({ id: i.conversation, commentId: i.comment, messageId: i.message })], [/^\/inbox\/files\//, (i) => ({ id: i.chatFile })], [/^\/inbox\/saved-replies\//, (i) => ({ id: i.reply })],
  [/^\/products\//, (i) => ({ id: i.product })], [/^\/product-categories\//, (i) => ({ id: i.category })], [/^\/pipelines\//, (i) => ({ id: i.pipeline })], [/^\/stages\//, (i) => ({ id: i.stage })],
  [/^\/fields\//, (i) => ({ id: i.field })], [/^\/dictionaries\//, (i) => ({ id: i.item })], [/^\/users\//, (i) => ({ id: i.user })], [/^\/roles\//, (i) => ({ id: i.role })], [/^\/teams\//, (i) => ({ id: i.team })],
  [/^\/automation-rules\//, (i) => ({ id: i.rule })], [/^\/imports\//, (i) => ({ id: i.imported })], [/^\/merge\/:entity\/undo\//, (i) => ({ entity: 'contact', id: i.undoable })], [/^\/merge\//, (i) => ({ entity: 'contact', id: i.contact })],
  [/^\/views\//, (i) => ({ id: i.view })], [/^\/exchange-rates\//, (i) => ({ id: i.rate })], [/^\/attachments\//, (i) => ({ id: i.attachment })], [/^\/documents\//, (i) => ({ id: i.document, pid: i.payment })],
  [/^\/channels\//, (i) => ({ id: i.channel })], [/^\/calls\//, (i) => ({ id: i.call })], [/^\/recurring-invoices\//, (i) => ({ id: i.recurring })], [/^\/broadcasts\//, (i) => ({ id: i.broadcast })],
  [/^\/booking-pages\//, (i) => ({ id: i.page })], [/^\/bookings\//, (i) => ({ id: i.booking })], [/^\/reports\//, () => ({ key: 'won-deals' })], [/^\/settings\/email\/failures\//, () => ({ id: 1 })],
  [/^\/account\/outside-calendars\//, (i) => ({ id: i.calendar })],
  [/^\/:entity\//, (i) => ({ entity: 'deals', id: i.deal })],
];
/** Needs no session: each checks its own secret, and has tests of its own. */
const open = (r: Route) => /^\/(public|hooks)\//.test(r.url) || /^\/auth\/(signup|login|forgot-password|reset|reset-password|confirm-email|invite|accept-invite|logout)(\/|$)/.test(r.url) || r.url === '/health' || r.method === 'OPTIONS';
const fill = (r: Route, i: Ids) => {
  if (!r.url.includes(':')) return r.url;
  const t = target.find(([re]) => re.test(r.url));
  if (!t) throw new Error(`${r.method} ${r.url}: add it to "target" in access-matrix.test.ts`);
  const p = t[1](i);
  return r.url.replace(/:(\w+)/g, (_m, k: string) => { if (p[k] === undefined) throw new Error(`${r.url}: no value for :${k}`); return String(p[k]); });
};

/** Your own things, which every role has. */
const personal = (r: Route) => r.url.startsWith('/auth/') || r.url.startsWith('/account/') || r.url.startsWith('/notifications');
/** What the whole team may see: the names of colleagues, pipelines and lists, and the booking links. */
const forAll = new Set(['GET /meta', 'GET /booking-pages']);
/** What someone who may only see their own may do without touching a colleague’s; saved replies are shared. */
const ownWork = new Set(['POST /companies', 'POST /leads', 'POST /imports', 'GET /inbox/saved-replies']);
/** Who may look may also say something about it to the team, and join a call. */
const joinIn = new Set(['POST /notes', 'POST /inbox/conversations/:id/comments', 'POST /inbox/conversations/:id/read', 'POST /calls/:id/join', 'POST /calls/:id/leave', 'POST /calls']);

/** A valid body for a route, with the ids of the given workspace. */
const body = (r: Route, i: Ids): unknown => {
  const link = { entityType: 'deal', entityId: i.deal };
  const page = { title: 'Taken', slug: uniq('s-'), hostId: i.user, durationMinutes: 30, days: [1] };
  const rule = { entityType: 'deal', pipelineId: i.pipeline, trigger: 'created', action: 'add_note', config: { text: 'x' } };
  const bodies: Record<string, unknown> = {
    'POST /contacts': { firstName: 'X', companyIds: [i.company], primaryCompanyId: i.company, ownerId: i.user, typeId: i.item },
    'PATCH /contacts/:id': { firstName: 'Taken' }, 'POST /companies': { name: 'X', ownerId: i.user, typeId: i.item }, 'PATCH /companies/:id': { name: 'Taken' },
    'POST /deals': { title: 'X', companyId: i.company, contactIds: [i.contact], ownerId: i.user }, 'PATCH /deals/:id': { title: 'Taken' },
    'POST /deals/:id/move': { stageId: i.stage }, 'POST /deals/:id/close': { outcome: 'won' }, 'PUT /deals/:id/line-items': { items: [] }, 'PUT /leads/:id/line-items': { items: [] },
    'POST /leads': { title: 'X', ownerId: i.user }, 'PATCH /leads/:id': { title: 'Taken' }, 'POST /leads/:id/move': { stageId: i.stage },
    'POST /leads/:id/convert': { contact: { mode: 'existing', id: i.contact }, company: { mode: 'existing', id: i.company }, deal: { create: false } },
    'POST /activities': { kind: 'task', subject: 'X', assigneeId: i.user, links: [link] }, 'PATCH /activities/:id': { subject: 'Taken' },
    'POST /notes': { ...link, body: 'X' }, 'PATCH /notes/:id': { body: 'Taken' }, 'POST /inbox/conversations/:id/comments': { body: 'X' },
    'POST /products': { name: 'X', categoryId: i.category }, 'PATCH /products/:id': { name: 'Taken' }, 'POST /product-categories': { name: 'X' }, 'PATCH /product-categories/:id': { name: 'Taken' },
    'PATCH /workspace': { name: 'Taken' }, 'POST /pipelines': { entityType: 'deal', name: 'X' }, 'PATCH /pipelines/:id': { name: 'Taken' }, 'POST /pipelines/:id/stages': { name: 'X' },
    'PATCH /stages/:id': { name: 'Taken' }, 'POST /pipelines/:id/stages/reorder': { ids: [i.stage] }, 'POST /fields': { entityType: 'deal', label: 'X', type: 'text' }, 'PATCH /fields/:id': { label: 'Taken' },
    'POST /fields/reorder': { ids: [i.field] }, 'POST /dictionaries': { kind: 'contact_type', label: 'X' }, 'PATCH /dictionaries/:id': { label: 'Taken' },
    'POST /users/invite': { email: `${uniq('x')}@example.com`, name: 'X', roleId: i.role }, 'PATCH /users/:id': { status: 'disabled' }, 'PUT /settings/email': { senderName: 'Taken' },
    'POST /roles': { name: uniq('X') }, 'PATCH /roles/:id': { name: 'Taken' }, 'POST /teams': { name: uniq('X'), memberIds: [i.user] }, 'PATCH /teams/:id': { name: 'Taken', memberIds: [] },
    'PUT /settings/webhooks': { allowedHosts: [] }, 'POST /automation-rules': rule, 'PATCH /automation-rules/:id': { isEnabled: false },
    'POST /imports': { entityType: 'contact', fileName: 'x.csv', content: 'First name\nX\n' }, 'POST /imports/:id/preview': { mapping: ['firstName'] }, 'POST /imports/:id/run': { mapping: ['firstName'] },
    'POST /merge/:entity': { survivorId: i.contact, mergedId: i.contact2 }, 'POST /views': { entityType: 'deal', name: 'X', query: {}, shared: true }, 'PATCH /views/:id': { name: 'Taken' },
    'POST /duplicates/dismiss': { entityType: 'contact', ids: [i.contact, i.contact2] }, 'POST /exchange-rates': { currency: 'GBP', rate: '1.2', validFrom: today },
    'POST /deals/:id/documents': { kind: 'quote' }, 'POST /documents/:id/payments': { amount: '1', paidOn: today }, 'POST /documents/:id/email': { to: ['x@example.com'], subject: 'X' },
    'POST /documents/:id/payments/:pid/email': { to: ['x@example.com'], subject: 'X' }, 'POST /companies/:id/statement/email': { to: ['x@example.com'], subject: 'X', until: today }, 'POST /contacts/:id/statement/email': { to: ['x@example.com'], subject: 'X', until: today },
    'PATCH /documents/:id': { notes: 'Taken' }, 'POST /documents/:id/status': { status: 'void' }, 'PUT /settings/documents': { footer: 'Taken' }, 'POST /documents/:id/reminders': { off: true },
    'POST /inbox/conversations/:id/messages': { body: 'X' }, 'POST /inbox/conversations/:id/templates': { name: 'x', language: 'en', params: [] }, 'PATCH /inbox/conversations/:id': { status: 'closed' },
    'POST /inbox/conversations/:id/contact': { firstName: 'X' }, 'POST /channels': { kind: 'webchat', name: 'X' }, 'PATCH /channels/:id': { name: 'Taken' }, 'POST /calls': { conversationId: i.conversation },
    'PUT /targets': { month: today.slice(0, 7), targets: [{ userId: i.user, amount: '5' }] }, 'POST /recurring-invoices': { sourceId: i.document, everyMonths: 1, startOn: soon.slice(0, 10), mode: 'draft' },
    'PATCH /recurring-invoices/:id': { status: 'ended' }, 'POST /broadcasts': { name: 'X', channelKind: 'telegram_bot', channelId: i.channel, body: 'X' },
    'PUT /broadcasts/:id': { name: 'Taken', channelKind: 'email', subject: 'X', body: 'X' }, 'POST /contacts/:id/email-opt-out': { optedOut: true }, 'POST /contacts/:id/chat-opt-out': { conversationId: i.conversation, optedOut: true },
    'POST /booking-pages': page, 'PUT /booking-pages/:id': page, 'POST /bookings/:id/reschedule': { start: soon }, 'PUT /settings/feedback': { enabled: true },
    'POST /inbox/saved-replies': { title: 'X', body: 'X', shared: true }, 'PATCH /inbox/saved-replies/:id': { title: 'Taken', body: 'X' }, 'PATCH /auth/profile': { name: 'Someone' },
    'POST /calls/:id/signal': { peer: 'aaaaaaaaaa', secret: 'a'.repeat(24), to: 'bbbbbbbbbb', kind: 'offer', data: {} }, 'POST /calls/:id/leave': { peer: 'aaaaaaaaaa', secret: 'a'.repeat(24) },
  };
  return bodies[`${r.method} ${r.url}`] ?? {};
};
const publicBody = (r: Route): unknown => ({
  '/auth/signup': { workspaceName: 'X', name: 'X', email: `${uniq('x')}@example.com`, password: 'password123' }, '/auth/login': { email: 'x@example.com', password: 'x' }, '/auth/forgot-password': { email: 'x@example.com' },
  '/auth/reset-password': { token: 'x'.repeat(40), password: 'password123' }, '/auth/confirm-email': { token: 'x'.repeat(40) }, '/auth/accept-invite': { token: 'x'.repeat(40), name: 'X', password: 'password123' },
  '/public/webchat/:key/messages': { visitorId: 'visitor-nonsense-aaaaaaaa', body: 'x', name: 'x', email: 'x@example.com', page: 'https://example.com' }, '/public/webchat/:key/typing': { visitorId: 'visitor-nonsense-aaaaaaaa' },
  '/public/book/:slug': { start: soon, name: 'x', email: 'x@example.com', phone: '012345678', note: 'x' }, '/public/calls/:token/join': { name: 'x' },
  '/public/documents/:token/accept': { name: 'x' }, '/public/documents/:token/decline': { reason: 'x' }, '/public/bookings/:token/reschedule': { start: soon }, '/public/feedback/:token': { rating: 5, comment: 'x' },
  '/hooks/telegram/:key': { update_id: 1, message: { message_id: 1, date: 1, text: 'x', chat: { id: 1, type: 'private' }, from: { id: 1 } } }, '/hooks/meta/:key': { object: 'page', entry: [] },
} as Record<string, unknown>)[r.url] ?? {};
const call = (c: Client, r: Route, i: Ids) => {
  const url = fill(r, i);
  if (r.method === 'POST' && r.url === '/attachments') return c.upload(`/attachments?entityType=deal&entityId=${i.deal}&fileName=x.txt`, Buffer.from('x'), { 'x-file-type': 'text/plain' });
  if (r.method === 'POST' && r.url.endsWith('/files')) return c.upload(`${url}?fileName=x.txt`, Buffer.from('x'), { 'x-file-type': 'text/plain' });
  const query = ({ '/attachments': `?entityType=deal&entityId=${i.deal}`, '/companies/:id/statement': `?until=${today}`, '/contacts/:id/statement': `?until=${today}`, '/duplicates': `?entityType=contact&email=zebra%40example.com&name=${MARK}`, '/search': `?q=${MARK}`, '/merge/:entity': `?ids=${i.contact},${i.contact2}`,
    '/calendar': `?from=${today}&to=${soon.slice(0, 10)}`, '/targets': `?month=${today.slice(0, 7)}`, '/broadcasts/audience': '?channelKind=email', '/broadcasts/templates': `?channelId=${i.channel}` } as Record<string, string>)[r.url] ?? '';
  return c.raw(r.method, url + (r.method === 'GET' ? query : ''), { headers: { 'x-requested-with': 'crm' }, ...(r.method === 'GET' ? {} : { body: body(r, i) }) });
};
/** Say "done", "nothing" or "invalid" about a record of another workspace, without doing or showing anything. */
const harmless = new Set(['DELETE /product-categories/:id', 'DELETE /teams/:id', 'DELETE /automation-rules/:id', 'GET /merge/:entity/undoable/:id', 'POST /pipelines/:id/stages/reorder',
  'POST /channels/:id/login', 'PUT /booking-pages/:id']);
/** Live streams never end; who may open them is checked in inbox-events.test.ts and calls.test.ts. */
const stream = (r: Route) => r.method === 'GET' && r.url.endsWith('/events');

/** Tables that belong to a workspace through another one. */
const PARTS = [['stages', 'pipelines', 'pipeline_id'], ['team_members', 'teams', 'team_id'], ['role_grants', 'roles', 'role_id'], ['deal_contacts', 'deals', 'deal_id'], ['contact_companies', 'contacts', 'contact_id'],
  ['activity_links', 'activities', 'activity_id'], ['document_items', 'documents', 'document_id'], ['broadcast_recipients', 'broadcasts', 'broadcast_id'], ['call_peers', 'calls', 'call_id']] as const;
/** Everything a workspace has in the database, as text. */
async function stateOf(workspaceId: number): Promise<Record<string, string>> {
  const tables = (await pool.query(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'workspace_id' AND table_name NOT IN ('sessions') ORDER BY 1`)).rows;
  const out: Record<string, string> = {};
  for (const { t } of tables) out[t] = (await pool.query(`SELECT coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '') AS s FROM ${t} x WHERE workspace_id = $1`, [workspaceId])).rows[0].s;
  out.workspaces = (await pool.query('SELECT x::text AS s FROM workspaces x WHERE id = $1', [workspaceId])).rows[0].s;
  for (const [t, parent, key] of PARTS) out[t] = (await pool.query(`SELECT coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '') AS s FROM ${t} x JOIN ${parent} p ON p.id = x.${key} WHERE p.workspace_id = $1`, [workspaceId])).rows[0].s;
  return out;
}

beforeAll(async () => {
  const probe = Fastify();
  probe.addHook('onRoute', (r) => { for (const method of [r.method].flat()) if (method !== 'HEAD') routes.push({ method, url: r.url.replace('/api/v1', '') }); });
  await probe.register(cookie); await probe.register(rateLimit, { global: false });
  await probe.register(registerRoutes, { prefix: '/api/v1' });
  await probe.ready(); await probe.close();
  all = routes; routes = routes.filter((r) => !open(r));
  owner = await signup('Owner'); other = await signup('Other');
  a = await furnish(owner, MARK); b = await furnish(other, 'Panda');
  slug = (await pool.query('SELECT slug FROM booking_pages WHERE id = $1', [b.page])).rows[0].slug;
  chatKey = (await pool.query('SELECT public_key FROM channels WHERE id = $1', [b.channel])).rows[0].public_key;
  const signedIn = await (await getApp()).inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-requested-with': 'crm' }, payload: { email: other.email, password: 'password123' } });
  otherCookie = String(signedIn.headers['set-cookie']).split(';')[0];
  await ok(owner.c.post('/roles', { name: 'Nothing', grants: {} }));
  nothing = (await inviteUser(owner.c, 'Nothing', 'Nora')).c;
  viewer = (await inviteUser(owner.c, 'Viewer', 'Vic')).c;
  const own = { view: 'own', create: 'own', edit: 'own', delete: 'own', export: 'own', import: 'own' };
  await ok(owner.c.post('/roles', { name: 'Own', grants: Object.fromEntries(['lead', 'deal', 'contact', 'company', 'activity', 'conversation'].map((e) => [e, own])) }));
  ownOnly = (await inviteUser(owner.c, 'Own', 'Olga')).c;
}, 60_000);
afterAll(async () => {
  // Their recurring invoices, bookings and jobs would be picked up by the background work that other tests run.
  await pool.query('DELETE FROM workspaces WHERE id = ANY($1)', [[owner.me.workspace.id, other.me.workspace.id]]);
  await (await getApp()).close(); await pool.end();
});

describe('every route of the API', () => {
  it('needs a session', async () => {
    expect(routes.length).toBeGreaterThan(200);
    const wrong: string[] = [];
    const out = client(await getApp());
    for (const r of routes) {
      const x = await call(out, r, a);
      if (x.status !== 401) wrong.push(`${r.method} ${r.url} → ${x.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('needs our header for changes, which other websites can’t send', async () => {
    const wrong: string[] = [];
    for (const r of routes) {
      if (r.method === 'GET') continue;
      const x = await owner.c.raw(r.method, fill(r, a), { headers: {}, body: body(r, a) });
      if (x.status !== 403 || x.body.error.code !== 'CSRF') wrong.push(`${r.method} ${r.url} → ${x.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('gives another workspace’s admin nothing and changes nothing', async () => {
    const before = await stateOf(owner.me.workspace.id);
    const wrong: string[] = [];
    for (const r of routes) {
      if (stream(r)) continue;
      const x = await call(other.c, r, a);
      const own = r.url.includes('/:id') || r.url.includes('/:entity') || r.url.includes('/:type');
      if (own && x.status !== 404 && x.status !== 403 && !harmless.has(`${r.method} ${r.url}`)) wrong.push(`${r.method} ${r.url} → ${x.status} ${JSON.stringify(x.body)?.slice(0, 120)}`);
      if (JSON.stringify(x.body ?? '').includes(MARK)) wrong.push(`${r.method} ${r.url} shows data: ${JSON.stringify(x.body).slice(0, 200)}`);
      if (x.status >= 500) wrong.push(`${r.method} ${r.url} → ${x.status}`);
    }
    const after = await stateOf(owner.me.workspace.id);
    for (const t of Object.keys(before)) if (before[t] !== after[t]) wrong.push(`changed: ${t}`);
    expect(wrong).toEqual([]);
  });

  it('answers nonsense without an unexpected error', async () => {
    const wrong: string[] = [];
    const app = await getApp();
    const nul = 'a\u0000b', odd = '\ud800';
    const say = (r: Route, what: string, status: number) => { if (status >= 500) wrong.push(`${r.method} ${r.url} ${what} → ${status}`); };
    for (const r of all) {
      if (stream(r) || r.method === 'OPTIONS') continue;
      for (const v of ['abc', '-1', '99999999999999999999', '%00']) {
        if (!r.url.includes(':')) break;
        const url = r.url.replace(/:(\w+)/g, (_m, k: string) => (k === 'type' ? 'deal' : k === 'entity' ? (r.url.startsWith('/merge') ? 'contact' : 'deals') : v));
        const x = await owner.c.raw(r.method, url, { headers: { 'x-requested-with': 'crm' }, ...(r.method === 'GET' ? {} : { body: open(r) ? {} : body(r, a) }) });
        say(r, `with ${v}`, x.status);
      }
      if (r.method === 'GET') {
        for (const v of [nul, '99999999999999999999', '-1']) {
          const url = (r.url.includes(':') ? (open(r) ? r.url.replace(/:(\w+)/g, 'x') : fill(r, a)) : r.url);
          const query = ['q', 'page', 'pageSize', 'sort', 'ownerId', 'stageId', 'pipelineId', 'status', 'from', 'to', 'month', 'before', 'limit', 'cursor', 'entityType', 'entityId', 'channelId', 'ids', 'name', 'email', 'visitorId', 'after', 'kind', 'userId', 'day', 'format'];
          const x = await owner.c.raw('GET', `${url}?${query.map((k) => `${k}=${encodeURIComponent(k === 'entityType' ? 'deal' : v)}`).join('&')}`);
          say(r, `with a query of ${JSON.stringify(v)}`, x.status);
          if (r.url.includes(':')) continue;
          for (const k of query) { const y = await owner.c.raw('GET', `${url}?${k}=${encodeURIComponent(v)}`); say(r, `with ${k}=${JSON.stringify(v)}`, y.status); }
        }
        continue;
      }
      // Every text and number of a valid body, one after the other, and bodies of the wrong kind.
      const good = open(r) ? publicBody(r) : body(r, a);
      const url = open(r) ? r.url.replace(':slug', slug).replace(':key', chatKey).replace(/:(\w+)/g, 'x') : r.url.startsWith('/auth/') ? r.url : fill(r, b);
      const bad: unknown[] = [null, [], 'text', 5];
      if (good && typeof good === 'object') for (const k of Object.keys(good)) for (const v of [nul, odd, 1e300, -5, {}, null]) bad.push({ ...good, [k]: v });
      for (const x of bad) say(r, `with ${JSON.stringify(x)?.slice(0, 160)}`, (await app.inject({ method: r.method as 'POST', url: `/api/v1${url}`, headers: { 'x-requested-with': 'crm', 'content-type': 'application/json', cookie: open(r) ? '' : otherCookie }, payload: JSON.stringify(x) })).statusCode);
    }
    expect([...new Set(wrong)]).toEqual([]);
  }, 60_000);

  it('refuses another workspace’s ids in the workspace’s own records', async () => {
    const wrong: string[] = [];
    // Changes only what the ids are about; without deleting, so there is something left to look at.
    for (const r of routes) {
      if (r.method === 'GET' || r.method === 'DELETE') continue;
      const url = fill(r, b);
      const x = r.url.endsWith('/files') || r.url === '/attachments' ? await call(other.c, r, r.url === '/attachments' ? a : b) : await other.c.raw(r.method, url, { headers: { 'x-requested-with': 'crm' }, body: body(r, a) });
      if (x.status >= 500) wrong.push(`${r.method} ${r.url} → ${x.status}`);
      if (JSON.stringify(x.body ?? '').includes(MARK)) wrong.push(`${r.method} ${r.url} shows data`);
    }
    // Every link in the database stays inside one workspace.
    const has = new Set((await pool.query(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'workspace_id'`)).rows.map((x) => x.t));
    const links = (await pool.query(`SELECT c.conrelid::regclass::text AS child, a.attname AS col, c.confrelid::regclass::text AS parent FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1`)).rows;
    const wsOf = (t: string, alias: string) => {
      if (has.has(t)) return `${alias}.workspace_id`;
      const p = PARTS.find(([name]) => name === t);
      return p ? `(SELECT workspace_id FROM ${p[1]} WHERE id = ${alias}.${p[2]})` : null;
    };
    for (const l of links) {
      const child = wsOf(l.child, 'c');
      if (!child || l.parent === 'workspaces') continue;
      if (l.parent === 'users') {
        const n = (await pool.query(`SELECT count(*)::int AS n FROM ${l.child} c WHERE ${child} = $1 AND c.${l.col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = c.${l.col} AND m.workspace_id = $1)`, [other.me.workspace.id])).rows[0].n;
        if (n) wrong.push(`${l.child}.${l.col}: ${n} people of another workspace`);
        continue;
      }
      const parent = wsOf(l.parent, 'p');
      if (!parent) continue;
      const n = (await pool.query(`SELECT count(*)::int AS n FROM ${l.child} c JOIN ${l.parent} p ON p.id = c.${l.col} WHERE ${child} <> ${parent}`)).rows[0].n;
      if (n) wrong.push(`${l.child}.${l.col} → ${l.parent}: ${n} of another workspace`);
    }
    expect(wrong).toEqual([]);
  });

  it('lets a role without permissions see and change nothing of the team’s', async () => {
    const before = await stateOf(owner.me.workspace.id);
    const wrong: string[] = [];
    for (const r of routes) {
      if (stream(r) || personal(r)) continue;
      const x = await call(nothing, r, a);
      if (x.status >= 500) wrong.push(`${r.method} ${r.url} → ${x.status}`);
      if (r.method !== 'GET' && x.status !== 403 && x.status !== 404) wrong.push(`${r.method} ${r.url} → ${x.status} ${JSON.stringify(x.body)?.slice(0, 120)}`);
      if (!forAll.has(`${r.method} ${r.url}`) && JSON.stringify(x.body ?? '').includes(MARK)) wrong.push(`${r.method} ${r.url} shows ${JSON.stringify(x.body).slice(0, 200)}`);
    }
    const after = await stateOf(owner.me.workspace.id);
    for (const t of Object.keys(before)) if (before[t] !== after[t]) wrong.push(`changed: ${t}`);
    expect(wrong).toEqual([]);
  });

  it('keeps a colleague’s records from someone who may only see their own', async () => {
    const before = await stateOf(owner.me.workspace.id);
    const wrong: string[] = [];
    for (const r of routes) {
      if (stream(r) || personal(r) || ownWork.has(`${r.method} ${r.url}`)) continue;
      const x = await call(ownOnly, r, a);
      if (x.status >= 500) wrong.push(`${r.method} ${r.url} → ${x.status}`);
      // A new deal or contact with a colleague's customer in it is refused as "not found".
      if (r.method !== 'GET' && x.status !== 403 && x.status !== 404 && !(x.status === 400 && / not found$/.test(x.body.error.message))) wrong.push(`${r.method} ${r.url} → ${x.status} ${JSON.stringify(x.body)?.slice(0, 120)}`);
      if (!forAll.has(`${r.method} ${r.url}`) && JSON.stringify(x.body ?? '').includes(MARK)) wrong.push(`${r.method} ${r.url} shows ${JSON.stringify(x.body).slice(0, 200)}`);
    }
    const after = await stateOf(owner.me.workspace.id);
    for (const t of Object.keys(before)) if (before[t] !== after[t]) wrong.push(`changed: ${t}`);
    expect(wrong).toEqual([]);
  });

  it('lets nobody read a customer they may not see by linking them to a record of their own', async () => {
    const deal = (await ok(ownOnly.post('/deals', { title: 'Mine' }))).id, contact = (await ok(ownOnly.post('/contacts', { firstName: 'Mine' }))).id;
    const lead = (await ok(ownOnly.post('/leads', { title: 'Mine', lastName: 'Mine' }))).id;
    const linking: [string, string, unknown][] = [
      ['PATCH', `/deals/${deal}`, { companyId: a.company }], ['PATCH', `/deals/${deal}`, { contactIds: [a.contact] }], ['PATCH', `/contacts/${contact}`, { companyIds: [a.company] }],
      ['PATCH', `/contacts/${contact}`, { primaryCompanyId: a.company }], ['POST', '/deals', { title: 'X', contactIds: [a.contact] }], ['POST', '/contacts', { firstName: 'X', primaryCompanyId: a.company }],
      ['POST', `/leads/${lead}/convert`, { contact: { mode: 'existing', id: a.contact }, company: { mode: 'skip' }, deal: { create: true } }],
      ['POST', `/leads/${lead}/convert`, { contact: { mode: 'skip' }, company: { mode: 'existing', id: a.company }, deal: { create: true } }],
    ];
    for (const [method, url, b] of linking) expect((await ownOnly.raw(method, url, { headers: { 'x-requested-with': 'crm' }, body: b })).status, `${method} ${url} ${JSON.stringify(b)}`).toBe(400);
    // An import can't be used for it either: it makes a company of its own instead of finding the colleague's.
    const imp = (await ok(ownOnly.post('/imports', { entityType: 'contact', fileName: 'x.csv', content: `First name,Company\nImported,${MARK} Ltd\n` })));
    const preview = await ok(ownOnly.post(`/imports/${imp.id}/preview`, { mapping: imp.mapping, options: { ...imp.options, createCompanies: false } }));
    expect(preview.problems[0].message).toContain(`"${MARK} Ltd" doesn't exist`);

    // Those a colleague linked stay when the record is changed, and are shown: they are part of the work.
    const me = (await ownOnly.get('/auth/me')).body.user.id;
    const given = (await ok(owner.c.post('/deals', { title: 'For Olga', companyId: a.company, contactIds: [a.contact], ownerId: me }))).id;
    expect((await ownOnly.patch(`/deals/${given}`, { title: 'Hers', companyId: a.company, contactIds: [a.contact] })).status).toBe(200);
    expect((await ownOnly.patch(`/deals/${given}`, { contactIds: [a.contact, a.contact2] })).status).toBe(400);
    expect((await ownOnly.get(`/deals/${given}`)).body.contacts).toHaveLength(1);
  });

  it('leaves private contacts out of their company’s page and count', async () => {
    const company = (await ok(owner.c.post('/companies', { name: 'Open Ltd' }))).id;
    await ok(owner.c.post('/contacts', { firstName: 'Seen', companyIds: [company] }));
    await ok(owner.c.post('/contacts', { firstName: 'Secret', companyIds: [company], visibility: 'private' }));
    const look = async (c: Client) => [(await c.get(`/companies/${company}`)).body.contacts.map((x: any) => x.firstName), (await c.get('/companies?q=Open')).body.data[0].contactsCount];
    expect(await look(viewer)).toEqual([['Seen'], 1]);
    expect(await look(owner.c)).toEqual([['Secret', 'Seen'], 2]);
  });

  it('lets a viewer change nothing', async () => {
    const before = await stateOf(owner.me.workspace.id);
    const wrong: string[] = [];
    for (const r of routes) {
      if (r.method === 'GET' || personal(r) || joinIn.has(`${r.method} ${r.url}`)) continue;
      const x = await call(viewer, r, a);
      if (x.status !== 403 && x.status !== 404) wrong.push(`${r.method} ${r.url} → ${x.status} ${JSON.stringify(x.body)?.slice(0, 120)}`);
    }
    const after = await stateOf(owner.me.workspace.id);
    for (const t of Object.keys(before)) if (before[t] !== after[t]) wrong.push(`changed: ${t}`);
    expect(wrong).toEqual([]);
  });
});
