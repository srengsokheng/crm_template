/** Lays out a quote or invoice on A4 pages with the tiny PDF writer. */
import qrcode from 'qrcode-generator';
import { ct, ctLabel, customerDate, lineAmount, moneyMinus, sumRows, type CustomerLanguage, type TextKey, SIGNATURE_BOX } from '@crm/shared';
import { fitInto, type LogoImage } from './logo.ts';
import { A4, fitSize, PdfDoc, textWidth, winAnsi, wrapText } from './pdf.ts';

export interface PdfInput {
  kind: 'quote' | 'invoice';
  number: string | null;
  status: string;
  currency: string;
  issueDate: string | null;
  dueDate: string | null;
  billToName: string;
  billToDetails: string;
  notes: string;
  total: string;
  /** Invoices: payments received so far (prints "Paid" and "Balance due" when > 0). */
  paidAmount?: string;
  items: { name: string; quantity: string | number; unit: string; unitPrice: string; discountType: 'percent' | 'amount' | null; discountValue: string | number | null; taxRate: string | number | null; taxIncluded: boolean }[];
  seller: { name: string; details: string; footer: string; /** Printed above the name. */ logo?: LogoImage | null };
  /** Invoices: a KHQR (Bakong) payment QR for the balance due. */
  khqr?: { payload: string; expiresAt: string };
  /** Language of the labels (Settings → Quotes & invoices); English when not given. */
  lang?: CustomerLanguage;
  /** Quotes accepted online: who accepted, when, and their drawn signature (strokes in SIGNATURE_BOX units). */
  acceptance?: { name: string; at: string; signature: number[][] | null };
}

export const GREY: [number, number, number] = [0.42, 0.44, 0.5];
export const BRAND: [number, number, number] = [0.31, 0.27, 0.9];
export const M = 48; // page margin
export const RIGHT = A4.width - M;

/** Small section headings: capitals in English; Khmer has no case. */
export const heading = (lang: CustomerLanguage, k: TextKey) =>
  (lang === 'en' ? ct('en', k).toUpperCase() : lang === 'km' ? ct('km', k) : `${ct('km', k)} / ${ct('en', k).toUpperCase()}`);

/** The top of a document: the seller on the left, its title and facts on the right. Returns where the page goes on. */
export function drawHeader(pdf: PdfDoc, o: { seller: PdfInput['seller']; title: TextKey; facts: [string, string][]; lang: CustomerLanguage }): number {
  let ly = M;
  const { logo } = o.seller;
  if (logo) {
    const { width, height } = fitInto(logo, 220, 56);
    pdf.image(M, ly, width, height, logo);
    ly += height + 10;
  }
  // With a logo the name is the smaller of the two; it still has to be there, a logo is no legal name.
  for (const line of wrapText(o.seller.name, logo ? 12 : 16, 260, true)) { pdf.text(M, ly, line, { size: logo ? 12 : 16, bold: true }); ly += logo ? 17 : 22; }
  for (const line of wrapText(o.seller.details, 9, 260)) { pdf.text(M, ly, line, { size: 9, color: GREY }); ly += 12; }
  pdf.text(RIGHT, M, heading(o.lang, o.title), { size: o.lang === 'both' ? 17 : 20, bold: true, color: BRAND, align: 'right' });
  let ry = M + 28;
  for (const [label, value] of o.facts) {
    pdf.text(RIGHT - 110, ry, label, { size: fitSize(label, 9, 180), color: GREY, align: 'right' });
    pdf.text(RIGHT, ry, value, { size: fitSize(value, 9, 104, true), bold: true, align: 'right' });
    ry += 13;
  }
  return Math.max(ly, ry) + 18;
}

/** The seller's footer and "Page 1 of 2" on every page. */
export function drawFooter(pdf: PdfDoc, text: string, lang: CustomerLanguage) {
  const footer = wrapText(text, 8, RIGHT - M - 70).slice(0, 2);
  for (let p = 0; p < pdf.pageCount; p++) {
    pdf.goToPage(p);
    const fy = A4.height - M - 6;
    pdf.line(M, fy - 8, RIGHT, fy - 8);
    footer.forEach((l, i) => pdf.text(M, fy + i * 10, l, { size: 8, color: GREY }));
    pdf.text(RIGHT, fy, ct(lang, 'page', { n: p + 1, total: pdf.pageCount }), { size: 8, color: GREY, align: 'right' });
  }
}

/** Currency symbol when the PDF font can draw it ($, €, £, ¥), otherwise the ISO code (VND, INR, KRW…). */
export function formatMoney(v: string | number, currency: string): string {
  try {
    const withSymbol = new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(v));
    if (!winAnsi(withSymbol).includes(63)) return withSymbol; // 63 = "?" = not encodable
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' }).format(Number(v)).replace(/\u00a0/g, ' ');
  } catch { return `${currency} ${Number(v).toFixed(2)}`; }
}
export function formatDate(d: string | null): string {
  if (!d) return '—';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}
const qty = (v: string | number) => String(Number(v));

export function renderDocumentPdf(d: PdfInput): Buffer {
  const lang: CustomerLanguage = d.lang ?? 'en';
  const L = (k: TextKey, vars?: Record<string, string | number>) => ctLabel(lang, k, vars);
  const H = (k: TextKey) => heading(lang, k);
  const date = (v: string | null) => customerDate(lang, v);
  const title = ct('en', d.kind);
  const pdf = new PdfDoc(`${title} ${d.number ?? '(draft)'}`);
  const money = (v: string | number) => formatMoney(v, d.currency);

  // ── Header: seller on the left, document facts on the right ──
  const facts: [string, string][] = [[L('number'), d.number ?? ct(lang, 'draft')], [L('date'), date(d.issueDate)], [L(d.kind === 'quote' ? 'validUntil' : 'dueDate'), date(d.dueDate)]];
  if (d.status !== 'sent' && ['draft', 'accepted', 'declined', 'paid', 'void'].includes(d.status)) facts.push([L('status'), ct(lang, d.status as TextKey)]);
  let y = drawHeader(pdf, { seller: d.seller, title: d.kind, facts, lang });

  // ── Bill to ──
  pdf.text(M, y, H(d.kind === 'quote' ? 'preparedFor' : 'billTo'), { size: 8, bold: true, color: GREY });
  y += 13;
  if (d.billToName) { pdf.text(M, y, d.billToName, { size: 11, bold: true }); y += 15; }
  for (const line of wrapText(d.billToDetails, 9, 300)) { if (line) pdf.text(M, y, line, { size: 9, color: GREY }); y += 12; }
  y += 16;

  // ── Items table ──
  // Right edges of the numeric columns; the item column wraps within ITEM_W. Amounts shrink to fit their column.
  const col = { item: M + 8, qty: M + 250, price: M + 340, tax: M + 392, amount: RIGHT - 8 };
  const ITEM_W = 180;
  const W = { qty: 52, price: 84, tax: 46, amount: col.amount - col.tax - 10 };
  const header = () => {
    // Bilingual: Khmer above English in a taller header row (side by side wouldn't fit the number columns).
    const both = lang === 'both';
    pdf.rect(M, y, RIGHT - M, both ? 30 : 20, [0.95, 0.95, 0.98]);
    const o = { size: 8, bold: true, color: GREY };
    const cell = (x: number, k: TextKey, align?: 'right') => {
      if (!both) { pdf.text(x, y + 6, H(k), { ...o, align }); return; }
      pdf.text(x, y + 4, ct('km', k), { ...o, align });
      pdf.text(x, y + 16, ct('en', k).toUpperCase(), { ...o, size: 7, align });
    };
    cell(col.item, 'item');
    cell(col.qty, 'qty', 'right');
    cell(col.price, 'unitPrice', 'right');
    cell(col.tax, 'tax', 'right');
    cell(col.amount, 'amount', 'right');
    y += both ? 36 : 26;
  };
  const bottom = A4.height - M - 40;
  header();
  for (const it of d.items) {
    const nameLines = wrapText(it.name, 9.5, ITEM_W, true);
    const extra: string[] = [];
    if (it.discountType && Number(it.discountValue) > 0) extra.push(`${ct(lang, 'discount')} ${it.discountType === 'percent' ? `${Number(it.discountValue)}%` : money(it.discountValue ?? 0)}`);
    const h = nameLines.length * 12 + extra.length * 11 + 8;
    if (y + h > bottom) { pdf.addPage(); y = M; header(); }
    nameLines.forEach((l, i) => pdf.text(col.item, y + i * 12, l, { size: 9.5, bold: true }));
    extra.forEach((l, i) => pdf.text(col.item, y + nameLines.length * 12 + i * 11, l, { size: 8.5, color: GREY }));
    const q = `${qty(it.quantity)} ${it.unit}`;
    const price = money(it.unitPrice);
    const amount = money(lineAmount(it));
    pdf.text(col.qty, y, q, { size: fitSize(q, 9.5, W.qty), align: 'right' });
    pdf.text(col.price, y, price, { size: fitSize(price, 9.5, W.price), align: 'right' });
    const tax = it.taxRate !== null && it.taxRate !== '' && Number(it.taxRate) > 0 ? `${Number(it.taxRate)}%${it.taxIncluded ? ` ${ct(lang === 'km' ? 'km' : 'en', 'incl')}` : ''}` : '—';
    pdf.text(col.tax, y, tax, { size: fitSize(tax, 9.5, W.tax), align: 'right' });
    pdf.text(col.amount, y, amount, { size: fitSize(amount, 9.5, W.amount, true), bold: true, align: 'right' });
    y += h;
    pdf.line(M, y - 4, RIGHT, y - 4);
  }

  // ── Totals ──
  const rows: [string, string, boolean][] = sumRows(d.items).map((r) => [L(r.key), money(r.amount), r.key === 'total']);
  if (d.paidAmount && Number(d.paidAmount) > 0) {
    rows.push([L('paidAmount'), `-${money(d.paidAmount)}`, false], [L('balanceDue'), money(moneyMinus(d.total, d.paidAmount)), true]);
  }
  if (y + rows.length * 18 + 10 > bottom) { pdf.addPage(); y = M; }
  y += 8;
  // Labels sit left of the widest value so long amounts never touch them.
  const labelX = Math.min(RIGHT - 110, RIGHT - Math.max(...rows.map(([, v, strong]) => textWidth(v, strong ? 11 : 9.5, strong))) - 16);
  for (const [label, value, strong] of rows) {
    if (strong) { pdf.line(Math.min(RIGHT - 200, labelX - 60), y - 4, RIGHT, y - 4, 1, [0.2, 0.2, 0.25]); y += 2; }
    pdf.text(labelX, y, label, { size: strong ? 11 : 9.5, bold: strong, color: strong ? undefined : GREY, align: 'right' });
    pdf.text(RIGHT, y, value, { size: strong ? 11 : 9.5, bold: strong, align: 'right' });
    y += strong ? 20 : 15;
  }

  // ── Notes ──
  if (d.notes.trim()) {
    const lines = wrapText(d.notes.trim(), 9, RIGHT - M);
    if (y + 30 + lines.length * 12 > bottom) { pdf.addPage(); y = M; }
    y += 14;
    pdf.text(M, y, H('notes'), { size: 8, bold: true, color: GREY });
    y += 13;
    for (const l of lines) {
      if (y > bottom) { pdf.addPage(); y = M; }
      pdf.text(M, y, l, { size: 9 }); y += 12;
    }
  }

  // ── Accepted online (and signed) ──
  if (d.acceptance) {
    const a = d.acceptance;
    const boxW = 180;
    const scale = boxW / SIGNATURE_BOX.width;
    const boxH = SIGNATURE_BOX.height * scale;
    if (y + boxH + 60 > bottom) { pdf.addPage(); y = M; }
    y += 18;
    pdf.text(M, y, a.signature ? H('acceptedSigned') : H('accepted'), { size: 8, bold: true, color: GREY });
    y += 12;
    if (a.signature) {
      const top = y;
      for (const st of a.signature) {
        const pts: [number, number][] = [];
        for (let i = 0; i < st.length; i += 2) pts.push([M + st[i] * scale, top + st[i + 1] * scale]);
        pdf.polyline(pts, 1.1, [0.1, 0.12, 0.3]);
      }
      y = top + boxH + 4;
      pdf.line(M, y, M + boxW, y, 0.5, [0.6, 0.6, 0.65]);
      y += 6;
    }
    const signed = ct(lang, a.signature ? 'signedBy' : 'acceptedOnline', { name: a.name, date: date(a.at.slice(0, 10)) });
    pdf.text(M, y, signed, { size: fitSize(signed, 9, RIGHT - M), color: GREY });
    y += 14;
  }

  // ── Pay with KHQR ──
  if (d.khqr) {
    const qr = qrcode(0, 'M');
    qr.addData(d.khqr.payload);
    qr.make();
    const n = qr.getModuleCount();
    const size = 116;
    const cell = size / n;
    if (y + size + 40 > bottom) { pdf.addPage(); y = M; }
    y += 18;
    pdf.text(M, y, H('payWithKhqr'), { size: 8, bold: true, color: GREY });
    y += 12;
    const top = y;
    // Dark modules as squares, run-length merged per row (smaller file, no hairline gaps in viewers).
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n;) {
        if (!qr.isDark(r, c)) { c++; continue; }
        let e = c;
        while (e < n && qr.isDark(r, e)) e++;
        pdf.rect(M + c * cell, top + r * cell, (e - c) * cell + 0.05, cell + 0.05, [0, 0, 0]);
        c = e;
      }
    }
    const tx = M + size + 16;
    const balance = d.paidAmount && Number(d.paidAmount) > 0 ? (Number(d.total) - Number(d.paidAmount)).toFixed(2) : d.total;
    pdf.text(tx, top + 14, money(balance), { size: 14, bold: true });
    pdf.text(tx, top + 32, ct(lang, 'scanLine1'), { size: fitSize(ct(lang, 'scanLine1'), 9, RIGHT - tx) });
    pdf.text(tx, top + 45, ct(lang, 'scanLine2'), { size: fitSize(ct(lang, 'scanLine2'), 9, RIGHT - tx), color: GREY });
    pdf.text(tx, top + 64, `${ct(lang, 'validUntil')} ${date(d.khqr.expiresAt.slice(0, 10))}`, { size: 9, color: GREY });
    y = top + size + 8;
  }

  // ── Footer on every page ──
  drawFooter(pdf, d.seller.footer, lang);
  return pdf.toBuffer();
}
