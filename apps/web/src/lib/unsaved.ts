import { useEffect } from 'react';

/** The forms on screen with changes nobody has saved. `LeaveGuard` (app/unsaved.tsx) asks before they are lost. */
export const unsaved = new Set<symbol>();
let ask: ((then: () => void) => void) | null = null;
export const onAsk = (f: typeof ask) => { ask = f; };

/** For forms on a page (not in a window): while `dirty`, leaving the page asks first. */
export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const form = Symbol('form');
    unsaved.add(form);
    return () => { unsaved.delete(form); };
  }, [dirty]);
}
/** Runs `then`, after asking when it would throw away unsaved changes: another role, another chat … on the same page. */
export const leaveSafely = (then: () => void) => { if (unsaved.size && ask) ask(then); else then(); };
/** The record itself is gone: nothing is left to save. */
export const discardUnsaved = () => unsaved.clear();
