import { useEffect, useState } from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog } from '../components/ui/overlays.tsx';
import { onAsk, unsaved } from '../lib/unsaved.ts';

/** Asks before unsaved work is lost: by a link, "back", closing the tab, or what a page asks for with `leaveSafely`. */
export function LeaveGuard() {
  const [then, setThen] = useState<(() => void) | null>(null);
  const blocker = useBlocker(({ currentLocation: from, nextLocation: to }) => unsaved.size > 0 && from.pathname !== to.pathname);
  useEffect(() => {
    onAsk((f) => setThen(() => f));
    const closing = (e: BeforeUnloadEvent) => { if (unsaved.size) e.preventDefault(); };
    window.addEventListener('beforeunload', closing);
    return () => { onAsk(null); window.removeEventListener('beforeunload', closing); };
  }, []);
  const stay = () => { setThen(null); if (blocker.state === 'blocked') blocker.reset(); };
  const leave = () => { setThen(null); if (blocker.state === 'blocked') blocker.proceed(); else then?.(); };
  return <ConfirmDialog open={blocker.state === 'blocked' || !!then} onOpenChange={(o) => !o && stay()} danger title="Leave without saving?"
    description="What you changed here isn’t saved yet and would be lost." confirmLabel="Leave" onConfirm={leave} />;
}
