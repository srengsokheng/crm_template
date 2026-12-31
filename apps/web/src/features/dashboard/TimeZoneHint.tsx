import { useQueryClient } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useAction, useLocalStorage, useMe } from '../../lib/hooks.ts';
import { Button } from '../../components/ui/primitives.tsx';

/** Home, for admins: the workspace still counts its days in UTC, which nobody chose, although the shop is somewhere else. */
export function TimeZoneHint() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [kept, setKept] = useLocalStorage(`keep-utc-${me?.workspace.id}`, false);
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const use = useAction(() => api.patch('/workspace', { timezone: here }), { success: 'Time zone saved', onSuccess: () => qc.invalidateQueries() });
  if (!me?.role.isAdmin || me.workspace.timezone !== 'UTC' || kept || !here || new Date().getTimezoneOffset() === 0) return null;
  const name = here.replace(/_/g, ' ');
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-base surface px-4 py-3 text-sm" role="region" aria-label="Time zone">
      <Clock className="size-5 shrink-0 text-muted" aria-hidden="true" />
      <p className="min-w-[14rem] flex-1"><span className="font-medium">Your workspace is on UTC time, this device on {name}.</span>{' '}
        <span className="text-muted">It decides when a day starts: due dates, invoice dates, reports and reminders.</span></p>
      <span className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setKept(true)}>Keep UTC</Button><Button size="sm" loading={use.isPending} onClick={() => use.mutate(undefined)}>Use {name}</Button></span>
    </div>
  );
}
