import { describe, expect, it } from 'vitest';
import { bookingCreateSchema, checkCustomValue, contactCreateSchema, dealCreateSchema, documentSettingsSchema, fieldErrors, isHostPattern, lineItemsSchema, paymentSchema, productCreateSchema, ruleErrors, toOrigin, workspaceUpdateSchema } from '../src/index.ts';

describe('what is wrong per field, in plain words', () => {
  it('names each field once, with rows by number', () => {
    expect(fieldErrors(contactCreateSchema, { firstName: 'Dara', methods: [{ kind: 'phone', value: '012 345 678' }, { kind: 'email', value: 'dara@' }] })).toEqual({ 'methods.1.value': 'Invalid email address' });
    expect(fieldErrors(contactCreateSchema, {})).toEqual({ firstName: 'Enter a first or last name' });
    expect(fieldErrors(contactCreateSchema, { firstName: 'Dara' })).toEqual({});
  });
  it('has words for rules without a message of their own', () => {
    expect(fieldErrors(dealCreateSchema, {})).toEqual({ title: 'Required' });
    expect(fieldErrors(dealCreateSchema, { title: 'x'.repeat(201), amount: '12,5', probability: 101 }))
      .toEqual({ title: 'At most 200 characters', amount: 'Enter an amount like 1500 or 1500.50', probability: 'At most 100' });
    expect(fieldErrors(workspaceUpdateSchema, { name: ' ' })).toEqual({ name: 'Required' });
  });
  it('refuses a tax rate that is no number from 0 to 100', () => {
    for (const taxRate of ['ten', '10%', '101', -1]) expect(fieldErrors(productCreateSchema, { name: 'Arm', taxRate })).toEqual({ taxRate: 'Enter a number from 0 to 100' });
    for (const taxRate of ['10', 7.5, null, undefined]) expect(fieldErrors(productCreateSchema, { name: 'Arm', taxRate })).toEqual({});
  });
  it('reads the details of a booking the way people type them', () => {
    const b = { start: '2026-12-01T03:00:00Z', name: ' Dara ', email: ' dara@example.com ' };
    expect(bookingCreateSchema.parse(b)).toMatchObject({ name: 'Dara', email: 'dara@example.com', phone: '' });
    for (const [typed, kept] of [['012 345 678', '012 345 678'], ['+855 (0)12-345-678', '+855 (0)12-345-678'], ['០១២៣៤៥៦៧៨', '012345678'], ['  ', '']]) expect(bookingCreateSchema.parse({ ...b, phone: typed }).phone).toBe(kept);
    for (const phone of ['abc', '12', '- - - - -', '012 345 678 ask for Bo']) expect(fieldErrors(bookingCreateSchema, { ...b, phone }), phone).toEqual({ phone: 'Invalid phone number' });
  });
  it('checks every cell of a row, also when another one is wrong', () => {
    const row = { name: 'Arm', unitPrice: '100', quantity: 1, discountType: 'percent', discountValue: 10 };
    expect(fieldErrors(lineItemsSchema, { items: [row, { ...row, name: ' ', unitPrice: '12,5', quantity: '', discountValue: '150', taxRate: 'ten' }] })).toEqual({
      'items.1.name': 'Required', 'items.1.unitPrice': 'Enter an amount like 1500 or 1500.50', 'items.1.quantity': 'Must be more than 0',
      'items.1.discountValue': 'Enter a number from 0 to 100', 'items.1.taxRate': 'Enter a number from 0 to 100' });
    expect(fieldErrors(lineItemsSchema, { items: [{ ...row, discountType: 'amount', discountValue: 150 }, { ...row, discountValue: 100 }] })).toEqual({});
  });
  it('puts each mistake at its own field', () => {
    expect(fieldErrors(documentSettingsSchema.pick({ khqr: true }), { khqr: { enabled: true } })).toEqual({ 'khqr.accountId': 'Enter the Bakong account ID', 'khqr.merchantName': 'Enter the name banks show' });
    expect(fieldErrors(paymentSchema, { amount: '1,000', paidOn: '' })).toEqual({ amount: 'Enter an amount like 1500 or 1500.50', paidOn: 'Choose a date' });
  });
});

describe('the workspace’s own fields', () => {
  const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
  const run = (type: string, v: unknown) => { const r = checkCustomValue({ type, options }, v); return r.ok ? r.value : r; };
  it('stores good values tidily', () => {
    expect(run('text', '  hi ')).toBe('hi');
    expect(run('url', ' https://acme.example ')).toBe('https://acme.example');
    expect(run('number', '4.5')).toBe(4.5);
    expect(run('money', 1500)).toBe('1500');
    expect(run('datetime', '2026-05-01T09:00:00+07:00')).toBe('2026-05-01T02:00:00.000Z');
    expect(run('multiselect', ['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(run('user', '7')).toBe(7);
  });
  it('says what is wrong with the others', () => {
    const wrong: [string, unknown][] = [['text', 5], ['text', 'x'.repeat(501)], ['url', 'acme.example'], ['number', 'four'], ['money', '1,500'], ['date', '1/5/2026'], ['datetime', 'soon'],
      ['boolean', 'yes'], ['select', 'c'], ['multiselect', ['a', 'c']], ['multiselect', 'a'], ['user', 0]];
    for (const [type, v] of wrong) expect(run(type, v), `${type} ${JSON.stringify(v)}`).toEqual({ ok: false, message: expect.stringMatching(/^(must|is|contains) /) });
  });
});

describe('settings', () => {
  it('a rule: only what the chosen action needs', () => {
    expect(ruleErrors({ action: 'create_activity', config: { subject: 'Call {{ title }}', dueInDays: 0 } })).toEqual({});
    expect(ruleErrors({ action: 'create_activity', config: { subject: 'Call', dueInDays: 'soon' } })).toEqual({ 'config.dueInDays': 'Use a whole number from 0 to 365' });
    expect(ruleErrors({ action: 'notify', config: { message: 'New: {{name}}' } })).toEqual({ 'config.message': 'There is no {{name}}. Use {{title}}, {{amount}} or {{owner}}' });
    expect(ruleErrors({ action: 'webhook', config: { url: 'hooks.example.com' } })).toEqual({ 'config.url': 'Enter a full URL, like https://hooks.example.com/crm' });
    expect(ruleErrors({ action: 'add_note', config: { text: 'x' }, conditions: [{ op: 'empty' }] })).toEqual({});
    expect(ruleErrors({ action: 'add_note', config: { text: 'x' }, conditions: [{ op: 'eq', value: false }] })).toEqual({});
  });
  it('a website is known by its address, also when a page of it was pasted', () => {
    for (const [typed, origin] of [['www.example.com', 'https://www.example.com'], ['example.com.kh/contact?x=1', 'https://example.com.kh'], [' http://localhost:3000/a ', 'http://localhost:3000'], ['shop', 'shop']]) expect(toOrigin(typed)).toBe(origin);
  });
  it('a host of the webhook list, or everything under one', () => {
    for (const ok of ['hooks.example.com', '*.example.com']) expect(isHostPattern(ok), ok).toBe(true);
    for (const no of ['https://hooks.example.com', 'localhost', '*', 'a.*.com', 'hooks.example.com/x']) expect(isHostPattern(no), no).toBe(false);
  });
});
