/** What a workspace's own fields accept. One set of rules: the API saves by them, forms show them while filling in. */
export interface CustomFieldRule { type: string; options: { id: string; label: string }[] }
export type CustomValueCheck = { ok: true; value: unknown } | { ok: false; message: string };

export const isEmptyValue = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Checks one value (not an empty one) and gives it in the form it is stored in. */
export function checkCustomValue(def: CustomFieldRule, v: unknown): CustomValueCheck {
  const good = (value: unknown): CustomValueCheck => ({ ok: true, value });
  const bad = (message: string): CustomValueCheck => ({ ok: false, message });
  const known = (x: unknown) => def.options.some((o) => o.id === x);
  switch (def.type) {
    case 'text': case 'textarea': {
      if (typeof v !== 'string') return bad('must be text');
      const s = v.trim();
      return s.length > (def.type === 'text' ? 500 : 10000) ? bad('is too long') : good(s);
    }
    case 'url': return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v.trim()) ? good(v.trim()) : bad('must be a link starting with http:// or https://');
    case 'number': return Number.isFinite(Number(v)) ? good(Number(v)) : bad('must be a number');
    case 'money': return /^\d{1,16}(\.\d{1,2})?$/.test(String(v).trim()) ? good(String(v).trim()) : bad('must be an amount like 1500.00');
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? good(v) : bad('must be a date');
    case 'datetime': return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? good(new Date(v).toISOString()) : bad('must be a date and time');
    case 'boolean': return typeof v === 'boolean' ? good(v) : bad('must be yes or no');
    case 'select': return known(v) ? good(v) : bad('is not one of the options');
    case 'multiselect': return Array.isArray(v) && v.every(known) ? good([...new Set(v as string[])]) : bad('contains an unknown option');
    case 'user': return Number.isInteger(Number(v)) && Number(v) > 0 ? good(Number(v)) : bad('must be a user');
    default: return good(v);
  }
}
