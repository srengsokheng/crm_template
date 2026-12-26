import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '../lib/api.ts';
import { useMe } from '../lib/hooks.ts';
import { Button } from '../components/ui/primitives.tsx';
import { SetUp } from '../features/settings/TwoStepCard.tsx';
import { AuthShell } from './AuthPages.tsx';

/** In place of the app while the workspace wants two-step sign-in and this person hasn't set it up. */
export function TwoStepGate({ onDone }: { onDone: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const close = async () => {
    setOpen(false);
    if ((await me.refetch()).data?.needsTwoStep) return;
    void qc.invalidateQueries(); // what was refused meanwhile
    onDone();
  };
  const signOut = async () => { try { await api.post('/auth/logout'); qc.clear(); window.location.assign('/login'); } catch (e) { toast.error(errorMessage(e)); } };
  return (
    <AuthShell title="Set up two-step sign-in" subtitle={<>Everyone at <strong className="font-medium text-[var(--text)]">{me.data!.workspace.name}</strong> uses it. After your password you also enter a code from an app on your phone, so a stolen password isn’t enough to get in.</>}
      footer={<button type="button" className="font-medium text-brand-600 hover:underline dark:text-brand-200" onClick={signOut}>Sign out</button>}>
      <p className="mb-4 text-sm text-muted">It takes about two minutes. You need your phone and your password.</p>
      <Button variant="primary" className="w-full" onClick={() => setOpen(true)}>Set up</Button>
      {open && <SetUp email={me.data!.user.email} onClose={() => void close()} />}
    </AuthShell>
  );
}
