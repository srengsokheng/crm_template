import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool.ts';
import { fieldLabel } from '../src/lib/validate.ts';
import { getApp, signup } from './helpers.ts';

afterAll(async () => { await (await getApp()).close(); await pool.end(); });

describe('what a refused form says', () => {
  it('names fields in words', () => {
    expect(Object.fromEntries(['title', 'firstName', 'typeId', 'contactIds', 'address.city', 'methods.0.value', 'items.2.unitPrice', 'whatsappCancel.name', 'custom.tax_code', 'name', 'id']
      .map((p) => [p, fieldLabel(p)]))).toEqual({
      title: 'Title', firstName: 'First name', typeId: 'Type', contactIds: 'Contact', 'address.city': 'City', 'methods.0.value': 'Methods', 'items.2.unitPrice': 'Unit price',
      'whatsappCancel.name': 'WhatsApp cancel', 'custom.tax_code': 'Tax code', name: 'Name', id: 'Id',
    });
  });

  it('the message is for people, `fields` keeps the exact names for forms and programs', async () => {
    const { c } = await signup();
    const r = await c.post('/contacts', { firstName: 'x'.repeat(101) });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/^First name: /);
    expect(Object.keys(r.body.error.fields)).toEqual(['firstName']);
    expect((await c.post('/deals', { title: '' })).body.error).toMatchObject({ code: 'VALIDATION_FAILED', message: 'Title: Required', fields: { title: 'Required' } });
  });
});
