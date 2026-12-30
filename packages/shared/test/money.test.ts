import { describe, expect, it } from 'vitest';
import { calcLine, calcTotals, lineAmount, type LineInput, normalizeContactValue, sumMoney, sumRows } from '../src/index.ts';

describe('line item math', () => {
  it('handles discounts and exclusive tax', () => {
    expect(calcLine({ unitPrice: '1500', quantity: 1, discountType: 'percent', discountValue: 10, taxRate: 10 })).toEqual({
      listTotal: '1500.00', discount: '150.00', net: '1350.00', tax: '135.00', lineTotal: '1485.00',
    });
  });
  it('handles inclusive tax (total equals net)', () => {
    const r = calcLine({ unitPrice: '110', quantity: 1, taxRate: 10, taxIncluded: true });
    expect(r).toMatchObject({ net: '110.00', tax: '10.00', lineTotal: '110.00' });
  });
  it('caps fixed and percentage discounts at the list total', () => {
    expect(calcLine({ unitPrice: '10', quantity: 2, discountType: 'amount', discountValue: 999 }).lineTotal).toBe('0.00');
    expect(calcLine({ unitPrice: '10', quantity: 2, discountType: 'percent', discountValue: 150 }).lineTotal).toBe('0.00');
  });
  it('avoids floating point drift', () => {
    expect(calcLine({ unitPrice: '0.1', quantity: 3 }).lineTotal).toBe('0.30');
    expect(sumMoney(['0.1', '0.2'])).toBe('0.30');
    expect(calcLine({ unitPrice: '19.99', quantity: 3.333 }).lineTotal).toBe('66.63');
  });
  it('the sums under the lines add up, with tax on top, tax in the price, discounts and odd quantities', () => {
    const rows = (lines: LineInput[]) => Object.fromEntries(sumRows(lines).map((r) => [r.key, r.amount]));
    const on: LineInput = { unitPrice: '5628', quantity: 1, taxRate: 10 }, inside: LineInput = { unitPrice: '110', quantity: 1, taxRate: 10, taxIncluded: true };
    expect(lineAmount(on)).toBe('5628.00');
    expect(sumRows([on]).map((r) => [r.key, r.amount])).toEqual([['subtotal', '5628.00'], ['tax', '562.80'], ['total', '6190.80']]);
    expect(sumRows([inside]).map((r) => [r.key, r.amount])).toEqual([['subtotal', '110.00'], ['total', '110.00'], ['taxIncluded', '10.00']]);
    expect(rows([{ unitPrice: '1500', quantity: 1, discountType: 'percent', discountValue: 10, taxRate: 10 }, inside]))
      .toEqual({ beforeDiscount: '1610.00', discount: '-150.00', subtotal: '1460.00', tax: '135.00', total: '1595.00', taxIncluded: '10.00' });
    expect(rows([])).toEqual({ subtotal: '0.00', total: '0.00' });
    for (let n = 1; n < 400; n++) {
      const lines: LineInput[] = [{ unitPrice: (n * 0.37).toFixed(2), quantity: n / 7, taxRate: n % 13, taxIncluded: n % 3 === 0, discountType: n % 2 ? 'percent' : 'amount', discountValue: n % 11 }, { unitPrice: '1.01', quantity: 0.333, taxRate: 10 }];
      const r = rows(lines), cents = (v?: string) => Math.round(Number(v ?? 0) * 100);
      expect(cents(sumMoney(lines.map(lineAmount))), `lines ${n}`).toBe(cents(r.subtotal));
      if (r.discount) expect(cents(r.beforeDiscount) + cents(r.discount)).toBe(cents(r.subtotal));
      expect(cents(r.subtotal) + cents(r.tax)).toBe(cents(r.total));
      expect(r.total).toBe(calcTotals(lines).total);
    }
  });
  it('sums totals', () => {
    expect(calcTotals([{ unitPrice: '4500', quantity: 3 }, { unitPrice: '1500', quantity: 1, discountType: 'percent', discountValue: 10 }]))
      .toEqual({ listTotal: '15000.00', discount: '150.00', tax: '0.00', total: '14850.00' });
  });
});

describe('normalisation', () => {
  it('normalises emails, phones and websites', () => {
    expect(normalizeContactValue('email', ' Alice@Example.COM ')).toBe('alice@example.com');
    expect(normalizeContactValue('phone', '+1 (555) 010-0199')).toBe('+15550100199');
    expect(normalizeContactValue('website', 'https://www.Acme.com/')).toBe('acme.com');
  });
});
