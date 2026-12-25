import { useEffect } from 'react';

const PRODUCT = 'Acme CRM';

/**
 * Names the browser tab. `PageHeader` and `RecordShell` do this themselves; other pages render it once. Pages for
 * customers pass `company`, so their tab shows whose page it is and never the CRM's name.
 */
export function PageTitle({ text, company }: { text: string; company?: string }) {
  const title = [text, company ?? PRODUCT].filter(Boolean).join(' · ');
  useEffect(() => { document.title = title; }, [title]);
  return null;
}
