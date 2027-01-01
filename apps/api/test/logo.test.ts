import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, q1, sql } from '../src/db/index.ts';
import { files } from '../src/lib/files.ts';
import { fitInto, readLogo } from '../src/lib/logo.ts';
import { outbox } from '../src/lib/mailer.ts';
import { client, drainJobs, getApp, inviteUser, signup, type Client } from './helpers.ts';

beforeEach(() => { outbox.length = 0; });
afterAll(async () => { await (await getApp()).close(); await pool.end(); });

type Pixel = [number, number, number, number];
const chunk = (type: string, body: Buffer) => {
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]), sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(named));
  return Buffer.concat([head, named, sum]);
};
/** A PNG whose rows use all five PNG filters in turn, as real programs do. */
function png(width: number, height: number, at: (x: number, y: number) => Pixel, o: { alpha?: boolean; header?: Partial<Record<8 | 9 | 12, number>>; extra?: Buffer[]; packed?: Buffer } = {}) {
  const bpp = o.alpha === false ? 3 : 4, stride = width * bpp, px = Buffer.alloc(stride * height), raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) px.set(at(x, y).slice(0, bpp), y * stride + x * bpp);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp] : 0, b = y ? px[(y - 1) * stride + i] : 0, c = i >= bpp && y ? px[(y - 1) * stride + i - bpp] : 0;
      const near = [a, b, c].map((v) => Math.abs(a + b - c - v));
      const paeth = near[0] <= near[1] && near[0] <= near[2] ? a : near[1] <= near[2] ? b : c;
      raw[y * (stride + 1) + 1 + i] = px[y * stride + i] - [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = bpp === 4 ? 6 : 2;
  for (const [i, v] of Object.entries(o.header ?? {})) header[Number(i)] = v;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...(o.extra ?? []), chunk('IDAT', o.packed ?? deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** Blue with a pattern, clear in the left half. */
const pattern = (x: number, y: number): Pixel => (x < 10 ? [0, 0, 0, 0] : [(x * 7 + y * 13) % 200, (x * y) % 256, 180, x < 14 ? 128 : 255]);
const LOGO = png(40, 20, pattern);
const put = (c: Client, data = LOGO, name = 'shop.png') => c.upload(`/settings/logo?fileName=${encodeURIComponent(name)}`, data, { 'content-type': 'image/png' }, 'PUT');
const keyOf = async (workspaceId: number) => (await q1<{ key: string | null }>(sql`SELECT settings #>> '{logo,key}' AS key FROM workspaces WHERE id = ${workspaceId}`))!.key;

describe('reading a logo', () => {
  it('gives back every pixel, whichever way the rows were packed, and leaves out everything that is not the picture', () => {
    const secret = chunk('tEXt', Buffer.from('Comment\0taken at home, 11.5564 N 104.9282 E'));
    const l = readLogo(png(40, 20, pattern, { extra: [secret] }));
    const rgb = inflateSync(l.rgb), alpha = inflateSync(l.alpha!);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) {
      const i = y * 40 + x, [r, g, b, a] = pattern(x, y);
      expect([...rgb.subarray(i * 3, i * 3 + 3), alpha[i]]).toEqual(a ? [r, g, b, a] : [255, 255, 255, 0]);
    }
    expect(l.png.includes('taken at home')).toBe(false);
    const rows = png(40, 20, pattern), at = rows.indexOf('IDAT'), packed = rows.subarray(at + 4, at + 4 + rows.readUInt32BE(at - 4));
    const behind = readLogo(png(40, 20, pattern, { packed: Buffer.concat([packed, Buffer.from('hidden behind the end')]) }));
    expect(behind.rgb.equals(l.rgb)).toBe(true);
    expect(behind.png.includes('hidden')).toBe(false);
    expect(readLogo(l.png).rgb.equals(l.rgb)).toBe(true);

    const solid = readLogo(png(12, 11, (x, y) => [x * 20, y * 20, 90, 255], { alpha: false }));
    expect(solid.alpha).toBeNull();
    expect([...inflateSync(solid.rgb).subarray((10 * 12 + 11) * 3)]).toEqual([220, 200, 90]);
    expect(readLogo(png(12, 11, () => [10, 20, 30, 255])).alpha).toBeNull(); // nothing is clear: no need to say so in every PDF
  });

  it('says in plain words what is wrong with a picture', () => {
    const refused = (data: Buffer) => { try { readLogo(data); } catch (e) { return (e as Error).message; } return 'accepted'; };
    expect(refused(Buffer.from('GIF89a and more'))).toContain('has to be a PNG');
    expect(refused(Buffer.alloc(0))).toContain('has to be a PNG');
    expect(refused(LOGO.subarray(0, LOGO.length - 40))).toContain('damaged');
    expect(refused(png(40, 20, pattern, { packed: deflateSync(Buffer.alloc(10)) }))).toContain('damaged');
    expect(refused(png(40, 20, pattern, { packed: deflateSync(Buffer.alloc(50_000_000)) }))).toContain('damaged'); // unpacks to far more than 40 × 20
    expect(refused(png(40, 20, pattern, { header: { 8: 16 } }))).toContain('8 bits per color');
    expect(refused(png(40, 20, pattern, { header: { 9: 3 } }))).toContain('palette');
    expect(refused(png(40, 20, pattern, { header: { 12: 1 } }))).toContain('interlaced');
    expect(refused(png(1001, 1, () => [0, 0, 0, 255]))).toContain('1000 × 1000');
    expect(refused(png(20, 20, () => [0, 0, 0, 0]))).toContain('empty');
    expect(refused(png(20, 20, (x) => [255, 255, 255, x < 10 ? 255 : 0]))).toContain('almost white');
    expect(refused(png(20, 20, (x) => (x < 10 ? [255, 255, 255, 255] : [20, 60, 200, 255])))).toBe('accepted'); // white on a color
  });

  it('fits a box without changing the proportions or blowing a small picture up', () => {
    expect(fitInto({ width: 800, height: 200 }, 220, 56)).toEqual({ width: 220, height: 55 });
    expect(fitInto({ width: 200, height: 400 }, 220, 56)).toEqual({ width: 28, height: 56 });
    expect(fitInto({ width: 40, height: 20 }, 220, 56)).toEqual({ width: 40, height: 20 });
  });
});

describe('the logo setting', () => {
  it('is set, replaced and removed by admins only; customers can load it, and the old file is gone', async () => {
    const { c, me } = await signup();
    const rep = (await inviteUser(c, 'Sales rep')).c;
    expect((await c.get('/settings/logo')).body).toEqual({ logo: null });
    for (const r of [await put(rep), await rep.get('/settings/logo'), await rep.del('/settings/logo')]) expect(r.status).toBe(403);
    const visitor = client(await getApp());
    expect((await put(visitor)).status).toBe(401);

    const first = await put(c, LOGO, '../../etc/shop "1".png');
    expect(first.status).toBe(200);
    expect(first.body.logo).toEqual({ url: expect.stringMatching(/^\/api\/v1\/public\/logo\/[0-9a-f-]{36}$/), width: 40, height: 20, name: 'shop _1_.png' });
    const address = first.body.logo.url.replace('/api/v1', ''), firstKey = (await keyOf(me.workspace.id))!;
    const seen = await visitor.download(address);
    expect(seen.status).toBe(200);
    expect(seen.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" });
    expect(readLogo(seen.body).width).toBe(40);

    // Nothing wrong gets in the place of a good one.
    expect((await put(c, Buffer.from('<svg onload="alert(1)"/>'))).body.error.message).toContain('has to be a PNG');
    expect((await put(c, Buffer.alloc(600_000))).status).toBe(413);
    expect((await c.upload('/settings/logo', LOGO, {}, 'PUT')).status).toBe(415);
    expect((await c.get('/settings/logo')).body.logo.url).toBe(first.body.logo.url);

    const second = await put(c, png(30, 30, () => [200, 30, 30, 255]), 'new.png');
    expect(second.body.logo).toMatchObject({ width: 30, height: 30, name: 'new.png' });
    expect(second.body.logo.url).not.toBe(first.body.logo.url);
    expect((await visitor.download(address)).status).toBe(404);
    expect(await files().get(firstKey)).toBeNull();
    expect((await put(c, png(31, 30, () => [200, 30, 30, 255]), 'new.png')).status).toBe(200);

    // Other settings leave it alone, and don't tell where the file is.
    const saved = await c.patch('/workspace', { name: 'Angkor Coffee' });
    expect(JSON.stringify(saved.body)).not.toContain('logo');
    const docs = (await c.get('/settings/documents')).body;
    expect((await c.put('/settings/documents', { ...docs, footer: 'Thank you' })).status).toBe(200);
    expect((await c.get('/settings/logo')).body.logo.width).toBe(31);

    const lastKey = (await keyOf(me.workspace.id))!;
    expect((await c.del('/settings/logo')).status).toBe(204);
    expect((await c.del('/settings/logo')).status).toBe(204);
    expect((await c.get('/settings/logo')).body).toEqual({ logo: null });
    expect(await files().get(lastKey)).toBeNull();

    const log = (await c.get('/audit-log?entityType=workspace')).body.data.map((e: any) => e.changes);
    const logos = log.flatMap((x: any) => (x.Logo ? [x.Logo] : x['Logo replaced'] ? [x['Logo replaced']] : []));
    expect(logos).toEqual([['new.png', null], [null, 'new.png'], ['shop _1_.png', 'new.png'], [null, 'shop _1_.png']]);
  });

  it('belongs to one workspace; made-up addresses lead nowhere', async () => {
    const a = await signup('A'), b = await signup('B');
    await put(a.c);
    expect((await b.c.get('/settings/logo')).body).toEqual({ logo: null });
    await b.c.del('/settings/logo');
    expect((await a.c.get('/settings/logo')).body.logo.width).toBe(40);
    for (const id of ['x', '%2e%2e%2fsecret', '00000000-0000-4000-8000-000000000000', "'; DROP TABLE workspaces; --"]) expect((await b.c.download(`/public/logo/${encodeURIComponent(id)}`)).status).toBe(404);
  });
});

describe('the logo on what customers get', () => {
  /** A sent invoice with one payment, and a contact who owes the rest. */
  async function invoice(c: Client) {
    const contact = (await c.post('/contacts', { firstName: 'Sok', methods: [{ kind: 'email', value: 'sok@example.com' }] })).body;
    const deal = (await c.post('/deals', { title: 'Chairs', contactIds: [contact.id] })).body;
    await c.put(`/deals/${deal.id}/line-items`, { items: [{ name: 'Chair', unitPrice: '25', quantity: 4, unit: 'pcs' }] });
    const doc = (await c.post(`/deals/${deal.id}/documents`, { kind: 'invoice' })).body;
    expect((await c.post(`/documents/${doc.id}/status`, { status: 'sent' })).status).toBe(200);
    const paid = (await c.post(`/documents/${doc.id}/payments`, { amount: '40', paidOn: '2026-12-01', method: 'Cash' })).body;
    return { contact, doc, paid };
  }
  const toCustomer = () => outbox.filter((m) => m.to === 'sok@example.com');
  const images = (pdf: Buffer) => [...pdf.toString('latin1').matchAll(/\/Subtype \/Image \/Width (\d+) \/Height (\d+) \/ColorSpace \/(\w+)/g)].map((m) => m.slice(1).join(' '));

  it('is on the PDFs, on the customer’s page and in the email; without one everything stays as it was', async () => {
    const { c } = await signup();
    const { contact, doc, paid } = await invoice(c);
    const pdfs = [`/documents/${doc.id}/pdf`, `/documents/${doc.id}/payments/${paid.payments[0].id}/receipt`, `/contacts/${contact.id}/statement?until=2099-01-01`];
    const token = paid.customerUrl.split('/d/')[1];
    for (const u of pdfs) { const r = await c.download(u); expect(r.status, u).toBe(200); expect(images(r.body)).toEqual([]); expect(r.body.includes('/XObject')).toBe(false); }
    expect((await c.get(`/public/documents/${token}`)).body.seller.logo).toBeNull();
    const mail = { to: ['sok@example.com'], subject: 'Your invoice', message: 'Please find it attached.' };
    const sent = await c.post(`/documents/${doc.id}/email`, mail); expect(sent.status, JSON.stringify(sent.body)).toBe(200); await drainJobs();
    expect(toCustomer()).toHaveLength(1);
    expect(toCustomer()[0].attachments).toHaveLength(1);
    expect(toCustomer()[0].html).not.toContain('<img');

    const { logo } = (await put(c)).body;
    for (const u of pdfs) {
      const r = await c.download(u), s = r.body.toString('latin1');
      // The transparency comes first, the picture refers to it, and it is drawn 40 × 20 points in the corner.
      expect(images(r.body), u).toEqual(['40 20 DeviceGray', '40 20 DeviceRGB']);
      const [, mask] = /\/SMask (\d+) 0 R/.exec(s)!;
      expect(s).toContain(`${mask} 0 obj\n<< /Length `);
      expect(s).toContain('q 40 0 0 20 48 773.89 cm /Im1 Do Q');
      expect(s.match(/\/XObject << \/Im1 \d+ 0 R >>/g)).toHaveLength(1);
    }
    expect((await c.get(`/public/documents/${token}`)).body.seller.logo).toEqual({ url: logo.url, width: 40, height: 20 });

    outbox.length = 0;
    await c.post(`/documents/${doc.id}/email`, mail);
    await c.post(`/documents/${doc.id}/payments/${paid.payments[0].id}/email`, mail);
    await c.post(`/contacts/${contact.id}/statement/email`, { ...mail, until: '2099-01-01' });
    await drainJobs();
    expect(toCustomer()).toHaveLength(3);
    for (const m of toCustomer()) {
      expect(m.attachments!.map((a) => [a.contentType, a.cid])).toEqual([['application/pdf', undefined], ['image/png', 'logo']]);
      expect(readLogo(Buffer.from(m.attachments![1].content, 'base64')).width).toBe(40);
      expect(m.html).toContain('<img src="cid:logo" alt="Admin Inc" width="40" height="20"');
      expect(m.text).not.toContain('logo');
    }
  });

  it('never holds up an invoice: when the file is gone, the PDF comes without it', async () => {
    const { c, me } = await signup();
    const { doc } = await invoice(c);
    await put(c);
    await files().remove((await keyOf(me.workspace.id))!);
    const r = await c.download(`/documents/${doc.id}/pdf`);
    expect(r.status).toBe(200);
    expect(images(r.body)).toEqual([]);
  });
});
