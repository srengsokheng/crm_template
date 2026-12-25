/* global AbortSignal */
/*
 * The offline page: opens the app again as soon as the server answers (or when "Try again" is pressed).
 * The browser's "online" event alone is not enough: it can come just before the network really works, and it comes
 * only once. So while this page is open it also asks the server every few seconds, one request at a time.
 */
const PAUSE = 3000; // between two checks
const PATIENCE = 10000; // a check without an answer is given up
let timer;
let busy = false;

async function check() {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  // Pages also work while only background work is stuck (503 with that reason).
  const ok = await fetch('/api/v1/health', { cache: 'no-store', signal: AbortSignal.timeout(PATIENCE) })
    .then(async (r) => r.ok || (await r.json()).problem === 'worker').catch(() => false);
  // Stays busy from here: another check could start a slow page load over again and again.
  if (ok) { window.location.reload(); return; }
  busy = false;
  timer = setTimeout(check, PAUSE);
}

document.getElementById('retry').addEventListener('click', () => window.location.reload());
window.addEventListener('online', check);
// Not at once: if the page itself still can't be fetched, this one comes back, and must not reload in a tight loop.
timer = setTimeout(check, PAUSE);
