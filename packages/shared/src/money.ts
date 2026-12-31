import { Decimal } from 'decimal.js';

export interface LineInput {
  unitPrice: string | number;
  quantity: string | number;
  discountType?: 'percent' | 'amount' | null;
  discountValue?: string | number | null;
  taxRate?: string | number | null;
  taxIncluded?: boolean | null;
}

export interface LineResult {
  listTotal: string;
  discount: string;
  net: string;
  tax: string;
  lineTotal: string;
}

const D = (v: string | number | null | undefined) => new Decimal(v === null || v === undefined || v === '' ? 0 : v);
const money = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/**
 * Line math (all decimal-safe):
 *   list = price × qty; discount = percent ? list × p% : fixed (capped at list);
 *   net = list − discount; tax = included ? net − net/(1+r) : net × r;
 *   total = included ? net : net + tax.
 */
export function calcLine(l: LineInput): LineResult {
  const list = D(l.unitPrice).mul(D(l.quantity));
  let discount = new Decimal(0);
  if (l.discountType === 'percent') discount = list.mul(Decimal.min(D(l.discountValue), 100)).div(100);
  else if (l.discountType === 'amount') discount = Decimal.min(D(l.discountValue), list);
  const net = list.minus(discount);
  const rate = D(l.taxRate).div(100);
  const tax = l.taxIncluded ? net.minus(net.div(rate.plus(1))) : net.mul(rate);
  const total = l.taxIncluded ? net : net.plus(tax);
  return {
    listTotal: money(list).toFixed(2),
    discount: money(discount).toFixed(2),
    net: money(net).toFixed(2),
    tax: money(tax).toFixed(2),
    lineTotal: money(total).toFixed(2),
  };
}

export function calcTotals(lines: LineInput[]) {
  const acc = { listTotal: new Decimal(0), discount: new Decimal(0), tax: new Decimal(0), total: new Decimal(0) };
  for (const l of lines) {
    const r = calcLine(l);
    acc.listTotal = acc.listTotal.plus(r.listTotal);
    acc.discount = acc.discount.plus(r.discount);
    acc.tax = acc.tax.plus(r.tax);
    acc.total = acc.total.plus(r.lineTotal);
  }
  return {
    listTotal: acc.listTotal.toFixed(2),
    discount: acc.discount.toFixed(2),
    tax: acc.tax.toFixed(2),
    total: acc.total.toFixed(2),
  };
}

/** What a line shows: after its discount and before tax that is added on top, so the lines add up to the subtotal. */
export function lineAmount(l: LineInput): string {
  const r = calcLine(l);
  return l.taxIncluded ? r.lineTotal : moneyMinus(r.lineTotal, r.tax);
}

export interface SumRow { key: 'beforeDiscount' | 'discount' | 'subtotal' | 'tax' | 'total' | 'taxIncluded'; amount: string }
/**
 * The sums under the lines, the same on screen, on the customer's page and in the PDF, and always adding up:
 * before discount − discount = subtotal (= the lines above); subtotal + tax = total. Tax that is already in the
 * prices adds nothing, so it comes after the total ("Tax included in prices"). Rows that say nothing are left out.
 */
export function sumRows(lines: LineInput[]): SumRow[] {
  const t = calcTotals(lines);
  const included = sumMoney(lines.filter((l) => l.taxIncluded).map((l) => calcLine(l).tax));
  const added = moneyMinus(t.tax, included);
  const subtotal = moneyMinus(t.total, added);
  const some = (v: string) => moneyCompare(v, 0) > 0;
  const rows: (SumRow | false)[] = [
    some(t.discount) && { key: 'beforeDiscount', amount: sumMoney([subtotal, t.discount]) },
    some(t.discount) && { key: 'discount', amount: moneyMinus(0, t.discount) },
    { key: 'subtotal', amount: subtotal },
    some(added) && { key: 'tax', amount: added },
    { key: 'total', amount: t.total },
    some(included) && { key: 'taxIncluded', amount: included },
  ];
  return rows.filter((r) => r !== false);
}

export function sumMoney(values: (string | number | null | undefined)[]): string {
  return values.reduce<Decimal>((a, v) => a.plus(D(v)), new Decimal(0)).toFixed(2);
}

/** a − b, decimal-safe, as a 2-decimal string. */
export function moneyMinus(a: string | number | null | undefined, b: string | number | null | undefined): string {
  return D(a).minus(D(b)).toFixed(2);
}

/** Compare two amounts: −1, 0 or 1 (decimal-safe). */
export function moneyCompare(a: string | number | null | undefined, b: string | number | null | undefined): number {
  return D(a).comparedTo(D(b));
}
