/**
 * Single-key shortcuts: N (new), E (edit) and / (search). The page that is open says what a key does (`useShortcut`);
 * the app layout has a fallback for N and /. They stay quiet while someone types or a window or menu is open, and can be
 * turned off under Your account: speech input and shaky hands set them off by accident (WCAG 2.1.4).
 */
import { useEffect, useRef } from 'react';

export type ShortcutKey = 'n' | 'e' | '/';
const handlers: { key: ShortcutKey; run: () => void }[] = [];

const STORE = 'crm-shortcuts';
export const shortcutsOn = (): boolean => { try { return localStorage.getItem(STORE) !== 'off'; } catch { return true; } };
export const turnShortcuts = (on: boolean) => { try { if (on) localStorage.removeItem(STORE); else localStorage.setItem(STORE, 'off'); } catch { /* private window: stays on */ } };

/** What `key` does while this component is on the page (the latest one wins); nothing while `run` is empty. */
export function useShortcut(key: ShortcutKey, run: (() => void) | false | null | undefined, { fallback = false } = {}) {
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  const on = !!run;
  useEffect(() => {
    if (!on) return;
    const h = { key, run: () => { if (latest.current) latest.current(); } };
    if (fallback) handlers.unshift(h); else handlers.push(h);
    return () => { handlers.splice(handlers.indexOf(h), 1); };
  }, [key, on, fallback]);
}

/** The key by its Latin name, also when the keyboard is set to Khmer (where the N key types ន). */
const PLACES: Record<string, string> = { KeyN: 'n', KeyE: 'e', KeyK: 'k', Slash: '/' };
export const latinKey = (e: Pick<KeyboardEvent, 'key' | 'code'>): string => (e.key.length === 1 && e.key > '~' ? PLACES[e.code] ?? e.key : e.key.toLowerCase());

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const OPEN = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** For the layout's keydown listener. */
export function runShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  const key = latinKey(e);
  const h = handlers.findLast((x) => x.key === key);
  if (!h || !shortcutsOn() || (e.target instanceof Element && e.target.closest(TYPING)) || document.querySelector(OPEN)) return;
  e.preventDefault(); // so the key isn't typed into the field that gets the focus (and Firefox doesn't open its search)
  h.run();
}
