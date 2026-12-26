/** A statement of account: what a customer was billed, what they paid, and what is left, per currency. */
import { ct, ctLabel, customerDate, type CustomerLanguage, type TextKey } from '@crm/shared';
import { drawFooter, drawHeader, formatMoney, GREY, heading, M, RIGHT, type PdfInput } from './documentPdf.ts';
import { A4, fitSize, PdfDoc, wrapText } from './pdf.ts';

export interface StatementLine { date: string; kind: 'invoice' | 'payment'; number: string; /** Invoices: when it's due. */ dueDate?: string | null; method?: string; amount: string; balance: string }
export interface StatementAccount { currency: string; opening: string; lines: StatementLine[]; invoiced: string; paid: string; closing: string; /** Past the due date today; null when the period ends before today. */ overdue: string | null }
export interface StatementInput {
  customer: { name: string; details: string }; from: string | null; until: string; accounts: StatementAccount[];
  seller: PdfInput['seller']; lang: CustomerLanguage;
}

export function renderStatementPdf(s: StatementInput): Buffer {
  const { lang } = s;
  const date = (v: string | null | undefined) => customerDate(lang, v);
  const pdf = new PdfDoc(`Statement ${s.customer.name}`);
  const bottom = A4.height - M - 40;
  let y = drawHeader(pdf, { seller: s.seller, title: 'statement', lang, facts: s.from ? [[ctLabel(lang, 'periodFrom'), date(s.from)], [ctLabel(lang, 'periodUntil'), date(s.until)]] : [[ctLabel(lang, 'periodUntil'), date(s.until)]] });

  pdf.text(M, y, heading(lang, 'preparedFor'), { size: 8, bold: true, color: GREY });
  y += 13;
  if (s.customer.name) { pdf.text(M, y, s.customer.name, { size: fitSize(s.customer.name, 11, RIGHT - M, true), bold: true }); y += 15; }
  for (const line of wrapText(s.customer.details, 9, 300)) { if (line) pdf.text(M, y, line, { size: 9, color: GREY }); y += 12; }
  y += 14;

  // Right edges of the amount columns; the description takes what is left.
  const col = { date: M + 8, what: M + 84, billed: M + 325, paid: M + 408, balance: RIGHT - 8 };
  const both = lang === 'both';
  const tableHeader = () => {
    pdf.rect(M, y, RIGHT - M, both ? 30 : 20, [0.95, 0.95, 0.98]);
    const cell = (x: number, k: TextKey, align?: 'right') => {
      const o = { size: 8, bold: true, color: GREY, align };
      if (!both) { pdf.text(x, y + 6, heading(lang, k), o); return; }
      pdf.text(x, y + 4, ct('km', k), o);
      pdf.text(x, y + 16, ct('en', k).toUpperCase(), { ...o, size: 7 });
    };
    cell(col.date, 'date');
    cell(col.what, 'description');
    cell(col.billed, 'invoiced', 'right');
    cell(col.paid, 'paidAmount', 'right');
    cell(col.balance, 'balance', 'right');
    y += both ? 36 : 26;
  };

  for (const a of s.accounts) {
    const money = (v: string) => formatMoney(v, a.currency);
    const amount = (x: number, v: string, width: number, bold = false) => pdf.text(x, y, v, { size: fitSize(v, 9.5, width, bold), bold, align: 'right' });
    if (y + 110 > bottom) { pdf.addPage(); y = M; }
    if (s.accounts.length > 1) { pdf.text(M, y, a.currency, { size: 12, bold: true }); y += 18; }
    tableHeader();
    const next = (h: number) => { y += h; pdf.line(M, y - 5, RIGHT, y - 5); };
    const room = (h: number) => { if (y + h > bottom) { pdf.addPage(); y = M; tableHeader(); } };
    if (s.from) {
      pdf.text(col.date, y, date(s.from), { size: 9.5, color: GREY });
      pdf.text(col.what, y, ctLabel(lang, 'openingBalance'), { size: 9.5, color: GREY });
      amount(col.balance, money(a.opening), 76);
      next(18);
    }
    for (const l of a.lines) {
      const what = l.kind === 'invoice' ? `${ct(lang, 'invoice')} ${l.number}` : `${ct(lang, 'payment')} ${l.number}${l.method ? ` · ${l.method}` : ''}`;
      const more = l.kind === 'invoice' && l.dueDate ? `${ct(lang, 'dueDate')} ${date(l.dueDate)}` : '';
      const lines = wrapText(what, 9.5, 165);
      const h = lines.length * 12 + (more ? 11 : 0) + 8;
      room(h);
      pdf.text(col.date, y, date(l.date), { size: fitSize(date(l.date), 9.5, 72) });
      lines.forEach((t, i) => pdf.text(col.what, y + i * 12, t, { size: 9.5 }));
      if (more) pdf.text(col.what, y + lines.length * 12, more, { size: 8.5, color: GREY });
      amount(l.kind === 'invoice' ? col.billed : col.paid, money(l.amount), 74);
      amount(col.balance, money(l.balance), 76);
      next(h);
    }
    if (!a.lines.length) { pdf.text(col.what, y, ct(lang, 'noMovements'), { size: 9.5, color: GREY }); next(18); }
    room(60);
    pdf.text(col.what, y, ctLabel(lang, 'total'), { size: 9.5, color: GREY });
    amount(col.billed, money(a.invoiced), 74);
    amount(col.paid, money(a.paid), 74);
    y += 20;
    pdf.line(col.what, y - 5, RIGHT, y - 5, 1, [0.2, 0.2, 0.25]);
    pdf.text(col.what, y, ctLabel(lang, 'balanceDue'), { size: 11, bold: true });
    pdf.text(col.balance, y, money(a.closing), { size: fitSize(money(a.closing), 11, 150, true), bold: true, align: 'right' });
    y += 17;
    if (a.overdue && Number(a.overdue) > 0) {
      pdf.text(col.what, y, ctLabel(lang, 'ofWhichOverdue'), { size: 9.5, color: GREY });
      amount(col.balance, money(a.overdue), 76);
      y += 15;
    }
    y += 22;
  }

  drawFooter(pdf, s.seller.footer, lang);
  return pdf.toBuffer();
}
