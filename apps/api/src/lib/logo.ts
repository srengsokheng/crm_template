/**
 * The shop's logo (Settings → Quotes & invoices): on quotes, invoices, receipts and statements, on the customer's page
 * and in the emails that go with them. The browser sends it as a small PNG (features/settings/LogoCard.tsx). Here every
 * pixel is read before it is accepted, and only the picture itself is kept: no camera data, no texts, nothing hidden.
 * `workspaces.settings.logo` says where it is; the backup (deploy/backup.sh) finds the file there too.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { pool, q1, sql, type Db } from '../db/index.ts';
import { badRequest } from './errors.ts';
import { files } from './files.ts';

export const LOGO_MAX_BYTES = 500_000;
const MAX_SIDE = 1000;

export interface LogoSetting { key: string; name: string; width: number; height: number }
/** Ready for a PDF (colors and transparency, each deflated) and, as a PNG, for web pages and emails. */
export interface LogoImage { width: number; height: number; rgb: Buffer; alpha: Buffer | null; png: Buffer }

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const damaged = () => badRequest('This picture is damaged. Choose another file.');

function chunk(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8);
  return out;
}

/** Undoes the PNG row filters: returns the plain bytes of all rows. */
function unfilter(raw: Buffer, height: number, stride: number, bpp: number): Buffer {
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1), row = y * stride, filter = raw[from];
    if (filter > 4) throw damaged();
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? px[row + x - bpp] : 0, up = y ? px[row + x - stride] : 0, corner = x >= bpp && y ? px[row + x - stride - bpp] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      px[row + x] = raw[from + 1 + x] + guess;
    }
  }
  return px;
}

/** Reads a PNG completely, or says in plain words why it can't be the logo. */
export function readLogo(data: Buffer): LogoImage {
  if (data.length < 8 || !data.subarray(0, 8).equals(SIGNATURE)) throw badRequest('The logo has to be a PNG picture');
  let header: Buffer | null = null;
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= data.length;) {
    const length = data.readUInt32BE(at), type = data.toString('latin1', at + 4, at + 8);
    if (at + 12 + length > data.length) throw damaged();
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body;
    else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (header?.length !== 13 || !parts.length) throw damaged();
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4), [depth, color, compression, filter, interlaced] = header.subarray(8);
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) throw badRequest(`The logo can be up to ${MAX_SIDE} × ${MAX_SIDE} pixels`);
  if (depth !== 8 || (color !== 2 && color !== 6) || compression || filter || interlaced) throw badRequest('Save the logo as a PNG with 8 bits per color, without a palette and not interlaced');
  const bpp = color === 6 ? 4 : 3, stride = width * bpp, packed = Buffer.concat(parts);
  let raw: Buffer;
  // Never more than the picture needs, so a small file can't fill the memory.
  try { raw = inflateSync(packed, { maxOutputLength: (stride + 1) * height }); } catch { throw damaged(); }
  if (raw.length !== (stride + 1) * height) throw damaged();
  const px = unfilter(raw, height, stride, bpp);

  const rgb = Buffer.alloc(width * height * 3, 255), alpha = Buffer.alloc(width * height, 255);
  let clear = false, seen = 0, dark = 0;
  for (let i = 0; i < width * height; i++) {
    const a = bpp === 4 ? px[i * 4 + 3] : 255;
    alpha[i] = a;
    if (a < 255) clear = true;
    if (!a) continue; // stays white
    px.copy(rgb, i * 3, i * bpp, i * bpp + 3);
    seen++;
    // As on white paper: is any of the three colors clearly less than white?
    if (255 - ((255 - Math.min(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])) * a) / 255 < 225) dark++;
  }
  if (!seen) throw badRequest('This picture is empty');
  if (dark < Math.max(4, width * height * 0.001)) throw badRequest('This logo is almost white, so nobody would see it on white paper. Use a darker version, or one with a colored background.');
  // Packed anew: something could be hidden behind the end of the old data.
  const png = Buffer.concat([SIGNATURE, chunk('IHDR', Buffer.from(header)), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return { width, height, rgb: deflateSync(rgb), alpha: clear ? deflateSync(alpha) : null, png };
}

export async function logoSetting(workspaceId: number, db: Db = pool): Promise<LogoSetting | null> {
  return (await q1<{ logo: LogoSetting | null }>(sql`SELECT settings->'logo' AS logo FROM workspaces WHERE id = ${workspaceId}`, db))?.logo ?? null;
}

/** What pages need to show it. The address is long and random, and a new logo gets a new one. */
export const logoForPages = (l: LogoSetting | null) => l && { url: `/api/v1/public/logo/${l.key.split('/')[1]}`, width: l.width, height: l.height };

/** The last few logos that were used, so not every PDF reads and unpacks the same picture. A stored file never changes. */
const recent = new Map<string, LogoImage>();

/** The logo for a PDF or an email. When the file can't be read, the quote goes out without it: better than no quote. */
export async function loadLogo(workspaceId: number, db: Db = pool): Promise<LogoImage | null> {
  const key = (await logoSetting(workspaceId, db))?.key;
  if (!key) return null;
  let logo = recent.get(key) ?? null;
  if (!logo) {
    try { const data = await files().get(key); logo = data && readLogo(data); } catch (e) { console.warn(`The logo of workspace ${workspaceId} can't be read:`, e instanceof Error ? e.message : e); }
    if (!logo) return null;
  }
  recent.delete(key); recent.set(key, logo);
  if (recent.size > 20) recent.delete(recent.keys().next().value!);
  return logo;
}

/** The size that fits into a box, in the same proportions; small pictures are not blown up. */
export function fitInto(l: { width: number; height: number }, maxWidth: number, maxHeight: number) {
  const scale = Math.min(maxWidth / l.width, maxHeight / l.height, 1);
  const round = (n: number) => Math.round(n * 100) / 100;
  return { width: round(l.width * scale), height: round(l.height * scale) };
}
