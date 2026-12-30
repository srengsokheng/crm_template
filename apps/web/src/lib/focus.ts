/**
 * Where the keyboard is. When a window closes, the keyboard goes back to where it was before (WCAG 2.4.3); when that is
 * gone, or the page is another one by now, to the start of the page's content instead of to the top of the menu.
 */
import { useState } from 'react';

const BOX = '[role="menu"], [role="listbox"], [role="dialog"]';
let places: Element[] = [];

const remember = (e: Event) => {
  const el = e.target instanceof Element ? e.target.closest('a, button, input, select, textarea, [tabindex]') : null;
  if (!el) return;
  // An entry of a menu is gone when the window it opened closes: the menu's own button is the place then.
  const box = el.closest(BOX);
  const opener = box?.id ? document.querySelector(`[aria-controls="${CSS.escape(box.id)}"]`) : null;
  places = opener ? [el, opener] : [el];
};
document.addEventListener('focusin', remember);
document.addEventListener('pointerdown', remember, true); // Safari doesn't focus a button that is clicked

/** The start of the page's content. Nothing scrolls. */
export const focusMain = () => document.getElementById('main')?.focus({ preventScroll: true });

/** For a window's `onCloseAutoFocus`: back to where the keyboard was when it opened. */
export function useReturnFocus(open: boolean): (e: Event) => void {
  const [was, setWas] = useState(false);
  const [from, setFrom] = useState<{ places: Element[]; path: string }>({ places: [], path: '' });
  if (open !== was) {
    setWas(open);
    if (open) setFrom({ places, path: window.location.pathname });
  }
  return (e) => {
    e.preventDefault();
    const next = [...document.querySelectorAll('[role="dialog"]')].at(-1); // a window that is still open, or the next one
    const el = from.path === window.location.pathname ? from.places.find((x) => x.isConnected && x.getClientRects().length > 0) : undefined;
    if (next && !(el && next.contains(el))) return;
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    if (!el || document.activeElement !== el) focusMain();
  };
}

/** For a window's `onOpenAutoFocus`: its first field, else its first button (Cancel), never the ✕ in the corner. */
export function focusFirst(e: Event) {
  const box = e.currentTarget as HTMLElement;
  e.preventDefault();
  // On a touch screen a focused field opens the keyboard over the window before anybody has read it.
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const usable = (sel: string) => [...box.querySelectorAll<HTMLElement>(sel)].find((x) => !x.matches(':disabled') && x.getClientRects().length > 0);
  const el = touch ? null : usable('[data-part="body"] :is(input:not([type="hidden"]), select, textarea)') ?? usable('[data-part="footer"] button');
  (el ?? box).focus({ preventScroll: true });
}
