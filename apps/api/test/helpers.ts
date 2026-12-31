 
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { processJobs, processOutbox } from '../src/automation/engine.ts';

let appPromise: Promise<FastifyInstance> | null = null;
export const getApp = () => (appPromise ??= buildApp({ logger: false }));

/**
 * Runs the outbox and every due job until nothing is left. Test files share one database, so jobs left by earlier
 * files can be ahead of ours in the queue: running it once (20–50 jobs) may not reach them.
 */
export async function drainJobs(now?: Date): Promise<void> {
  for (let i = 0; i < 50; i++) if (!((await processOutbox()) + (await processJobs(100, now)))) return;
}

let seq = 0;
export const uniq = (p = 'u') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

type Res<T = any> = Promise<{ status: number; body: T }>;
export interface Client {
  get: <T = any>(url: string) => Res<T>;
  post: <T = any>(url: string, body?: unknown) => Res<T>;
  patch: <T = any>(url: string, body?: unknown) => Res<T>;
  put: <T = any>(url: string, body?: unknown) => Res<T>;
  del: <T = any>(url: string, body?: unknown) => Res<T>;
  raw: (method: string, url: string, opts?: { headers?: Record<string, string>; body?: unknown }) => Res<any>;
  /** Send raw bytes (file uploads). */
  upload: (url: string, data: Buffer, headers?: Record<string, string>, method?: 'POST' | 'PUT') => Res<any>;
  /** GET returning the raw response (bytes + headers). */
  download: (url: string) => Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>;
}

export function client(app: FastifyInstance): Client {
  const jar = new Map<string, string>(); // like a browser: also the cookie that says this browser signed in before
  const cookies = (): Record<string, string> => (jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {});
  const send = async (method: string, url: string, body?: unknown, headers: Record<string, string> = { 'x-requested-with': 'crm' }) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      headers: { ...cookies(), ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of [res.headers['set-cookie'] ?? []].flat()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (value) jar.set(name, value); else jar.delete(name);
    }
    let parsed: unknown = res.body;
    try { parsed = res.body ? JSON.parse(res.body) : undefined; } catch { /* non-JSON (csv) */ }
    return { status: res.statusCode, body: parsed as any };
  };
  return {
    get: (u) => send('GET', u),
    post: (u, b) => send('POST', u, b ?? {}),
    patch: (u, b) => send('PATCH', u, b ?? {}),
    put: (u, b) => send('PUT', u, b ?? {}),
    del: (u, b) => send('DELETE', u, b),
    raw: (m, u, o = {}) => send(m, u, o.body, o.headers ?? {}),
    upload: async (u, data, headers = {}, method = 'POST') => {
      const res = await app.inject({ method, url: `/api/v1${u}`, payload: data,
        headers: { ...cookies(), 'x-requested-with': 'crm', 'content-type': 'application/octet-stream', ...headers } });
      let body: unknown = res.body; try { body = JSON.parse(res.body); } catch { /* not JSON */ }
      return { status: res.statusCode, body: body as any };
    },
    download: async (u) => {
      const res = await app.inject({ method: 'GET', url: `/api/v1${u}`, headers: cookies() });
      return { status: res.statusCode, headers: res.headers, body: res.rawPayload };
    },
  };
}

/** Sign up a fresh workspace and return an admin client plus reference data. */
export async function signup(name = 'Admin') {
  const app = await getApp();
  const c = client(app);
  const email = `${uniq('admin')}@example.com`;
  const r = await c.post('/auth/signup', { workspaceName: `${name} Inc`, name, email, password: 'password123' });
  if (r.status !== 201) throw new Error(`signup failed ${JSON.stringify(r.body)}`);
  const meta = (await c.get('/meta')).body;
  const me = (await c.get('/auth/me')).body;
  const dealPipeline = meta.pipelines.find((p: any) => p.entityType === 'deal');
  const leadPipeline = meta.pipelines.find((p: any) => p.entityType === 'lead');
  const stage = (pl: any, n: string) => pl.stages.find((s: any) => s.name === n);
  const dict = (kind: string) => meta.dictionaries.filter((d: any) => d.kind === kind);
  return { app, c, email, meta, me, dealPipeline, leadPipeline, stage, dict };
}

/** Invite a user with the given role and return a signed-in client for them. */
export async function inviteUser(admin: Client, roleName: string, name = 'Rep') {
  const app = await getApp();
  const roles = (await admin.get('/roles')).body.data;
  const role = roles.find((r: any) => r.name === roleName);
  const email = `${uniq('user')}@example.com`;
  const inv = await admin.post('/users/invite', { email, name, roleId: role.id });
  if (inv.status !== 201) throw new Error(JSON.stringify(inv.body));
  const token = inv.body.inviteUrl.split('/invite/')[1];
  const u = client(app);
  const acc = await u.post('/auth/accept-invite', { token, name, password: 'password123' });
  if (acc.status !== 200) throw new Error(JSON.stringify(acc.body));
  const me = (await u.get('/auth/me')).body;
  return { c: u, id: me.user.id as number, email, token };
}
