/** A receipt for one payment on an invoice (one A4 page), in the workspace's customer language. */
import { ct, ctLabel, customerDate, type CustomerLanguage } from '@crm/shared';
import { drawFooter, drawHeader, formatMoney, GREY, heading, M, RIGHT, type PdfInput } from './documentPdf.ts';
import { fitSize, PdfDoc, wrapText } from './pdf.ts';

export interface ReceiptInput {
  number: string; paidOn: string; amount: string; method: string; currency: string;
  invoiceNumber: string; invoiceTotal: string;
  /** Paid up to and including this payment, and what was left after it. */
  paidSoFar: string; balance: string;
  receivedFrom: string; receivedFromDetails: string;
  seller: PdfInput['seller']; lang: CustomerLanguage;
}

export function renderReceiptPdf(r: ReceiptInput): Buffer {
  const { lang } = r;
  const pdf = new PdfDoc(`Receipt ${r.number}`);
  const money = (v: string) => formatMoney(v, r.currency);
  let y = drawHeader(pdf, { seller: r.seller, title: 'receipt', lang, facts: [[ctLabel(lang, 'number'), r.number], [ctLabel(lang, 'paidOn'), customerDate(lang, r.paidOn)]] });

  pdf.text(M, y, heading(lang, 'receivedFrom'), { size: 8, bold: true, color: GREY });
  y += 13;
  if (r.receivedFrom) { pdf.text(M, y, r.receivedFrom, { size: fitSize(r.receivedFrom, 11, RIGHT - M, true), bold: true }); y += 15; }
  for (const line of wrapText(r.receivedFromDetails, 9, 300)) { if (line) pdf.text(M, y, line, { size: 9, color: GREY }); y += 12; }
  y += 14;

  // The amount, large: what people look for on a receipt.
  pdf.rect(M, y, RIGHT - M, 58, [0.95, 0.95, 0.98]);
  pdf.text(M + 14, y + 11, heading(lang, 'amountReceived'), { size: 8, bold: true, color: GREY });
  pdf.text(M + 14, y + 26, money(r.amount), { size: 20, bold: true });
  y += 78;

  const row = (label: string, value: string, strong = false) => {
    pdf.text(M, y, label, { size: 10, color: strong ? undefined : GREY, bold: strong });
    pdf.text(RIGHT, y, value, { size: fitSize(value, 10, 300, strong), bold: strong, align: 'right' });
    y += 14;
    pdf.line(M, y, RIGHT, y);
    y += 8;
  };
  if (r.method) row(ctLabel(lang, 'paymentMethod'), r.method);
  row(ctLabel(lang, 'forInvoice'), r.invoiceNumber);
  row(ctLabel(lang, 'invoiceTotal'), money(r.invoiceTotal));
  row(ctLabel(lang, 'paidSoFar'), money(r.paidSoFar));
  row(ctLabel(lang, 'balanceDue'), money(r.balance), true);
  y += 14;
  pdf.text(M, y, ct(lang, 'receiptThanks'), { size: 10 });

  drawFooter(pdf, r.seller.footer, lang);
  return pdf.toBuffer();
}
