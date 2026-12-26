import type { z } from 'zod';
import { AppError } from './errors.ts';

/**
 * A field's name for people: "firstName" → "First name", "typeId" → "Type", "address.city" → "City". Parts that say
 * little by themselves give way to what they belong to: "methods.0.value" → "Methods".
 */
export function fieldLabel(path: string): string {
  const parts = path.split('.').filter((p) => p && !/^\d+$/.test(p));
  while (parts.length > 1 && ['value', 'name', 'label', 'id', 'kind', 'key'].includes(parts.at(-1)!)) parts.pop();
  const words = (parts.at(-1) ?? '').replace(/Ids?$/, '').replace(/_/g, ' ').replace(/([a-z\d])([A-Z])/g, (_m, a: string, b: string) => `${a} ${b.toLowerCase()}`).trim();
  return words.replace(/^whatsapp/, 'WhatsApp').replace(/^./, (c) => c.toUpperCase());
}

/** Checks `data`; the error names each field in `fields` (exact path) and the first one in its message (in words). */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const key = issue.path.map(String).join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  const [key, message] = Object.entries(fields)[0] ?? ['_', 'Invalid input'];
  const label = key === '_' ? '' : fieldLabel(key);
  throw new AppError(400, 'VALIDATION_FAILED', label ? `${label}: ${message}` : message, fields);
}
