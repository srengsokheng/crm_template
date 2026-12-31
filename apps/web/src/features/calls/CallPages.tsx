import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, EmptyState, ErrorState, Field, Input, Skeleton } from '../../components/ui/primitives.tsx';
import { CallRoom } from './CallRoom.tsx';
import { PublicProblem } from '../../components/PublicProblem.tsx';
import { PageTitle } from '../../components/ui/PageTitle.tsx';
import { useForm } from '../records/form.tsx';
import type { Transport } from './useCallRoom.ts';
import { ct, type CustomerLanguage } from '@crm/shared';

interface CallInfo { id: number; title: string; status: 'open' | 'ended'; activityId: number | null; conversationId: number | null; guestUrl: string | null; minutes: number | null; createdBy?: number }

/** A team member's view of a call (/calls/:id). */
export function CallPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const { data: me } = useMe();
  const call = useQuery({ queryKey: ['call', id], queryFn: () => api.get<CallInfo & { createdBy?: number }>(`/calls/${id}`) });
  const transport = useMemo<Transport>(() => ({
    join: () => api.post(`/calls/${id}/join`),
    eventsUrl: (peer, secret) => `/api/v1/calls/${id}/events?peer=${encodeURIComponent(peer)}&secret=${encodeURIComponent(secret)}`,
    signal: (b) => api.post(`/calls/${id}/signal`, b),
    leave: (b) => api.post(`/calls/${id}/leave`, b),
  }), [id]);
  if (call.isLoading) return <Skeleton className="h-96" />;
  if (call.isError) return <ErrorState message={errorMessage(call.error)} onRetry={() => call.refetch()} />;
  const c = call.data!;
  if (c.status === 'ended') {
    return <EmptyState main title="This call has ended" description={c.minutes ? `It lasted ${c.minutes} minute${c.minutes === 1 ? '' : 's'}.` : 'Nobody joined it.'}
      action={c.activityId ? <Link className="text-brand-600 hover:underline dark:text-brand-200" to="/activities">Go to activities</Link> : undefined} />;
  }
  return <>
    <PageTitle text={c.title} />
    <CallRoom transport={transport} title={c.title} myName={me?.user.name ?? 'You'} guestUrl={c.guestUrl}
      canEnd={!!me && (me.role.isAdmin || c.createdBy === me.user.id)}
      onEnd={async () => {
        try { await api.post(`/calls/${id}/end`); qc.invalidateQueries({ queryKey: ['call', id] }); toast.success('Call ended for everyone'); } catch (e) { toast.error(errorMessage(e)); }
      }} />
  </>;
}

/** The customer's page (/join/:token): no account needed, just a name. */
export function GuestCallPage() {
  const token = useParams().token ?? '';
  const info = useQuery({ queryKey: ['guest-call', token], retry: false, queryFn: async () => {
    const r = await fetch(`/api/v1/public/calls/${encodeURIComponent(token)}`);
    if (!r.ok) throw new Error(r.status === 404 ? 'bad' : 'error');
    return (await r.json()) as { title: string; status: 'open' | 'ended'; host: string; lang: CustomerLanguage };
  } });
  const lang = info.data?.lang ?? 'en';
  const form = useForm({ name: '' }, (v): Record<string, string> => (v.name.trim() ? {} : { name: ct(lang, 'callEnterName') }));
  const { name } = form.values;
  const transport = useMemo<Transport>(() => {
    const post = async (path: string, body: unknown) => {
      const failed = ct(lang, 'somethingWrong');
      const r = await fetch(`/api/v1/public/calls/${encodeURIComponent(token)}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { throw new Error(failed); });
      const data = r.status === 204 ? null : await r.json().catch(() => null);
      if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? failed), { code: data?.error?.code });
      return data;
    };
    return {
      join: () => post('/join', { name: name.trim() }),
      eventsUrl: (peer, secret) => `/api/v1/public/calls/${encodeURIComponent(token)}/events?peer=${encodeURIComponent(peer)}&secret=${encodeURIComponent(secret)}`,
      signal: (b) => post('/signal', b),
      leave: (b) => post('/leave', b),
    };
  }, [token, name, lang]);
  return (
    <main className="mx-auto min-h-screen max-w-5xl px-4 py-6">
      {info.isLoading ? <Skeleton className="h-96" />
        : info.isError ? <PublicProblem error={info.error} bad="callBadLink" title="callCantOpen" />
        : info.data!.status === 'ended' ? <EmptyState main title={ct(info.data!.lang, 'callEnded')} description={ct(info.data!.lang, 'callThanks', { host: info.data!.host })} />
        : (
          <>
            <p className="mb-2 text-sm text-muted" lang={info.data!.lang === 'en' ? 'en' : 'km'}>{ct(info.data!.lang, 'callWith', { host: info.data!.host })}</p>
            <PageTitle text={info.data!.title} company={info.data!.host} />
            <CallRoom transport={transport} title={info.data!.title} myName={name.trim() || '…'} lang={info.data!.lang}
              mayJoin={() => { const wrong = form.check(); if (wrong.name) form.refuse(wrong); return !wrong.name; }}
              extra={<div {...form.bind}><Field label={ct(info.data!.lang, 'callYourName')} htmlFor="guest-name" name="name" required error={form.errors.name}><Input id="guest-name" autoComplete="name" maxLength={80} value={name} onChange={(e) => form.set('name', e.target.value)} /></Field></div>}
              joinLabel={name.trim() ? ct(info.data!.lang, 'callJoin') : ct(info.data!.lang, 'callEnterName')} />
          </>
        )}
    </main>
  );
}

/** "Video call" buttons: starts a call (optionally on a meeting or a conversation) and returns it. */
export async function startCall(body: { activityId?: number; conversationId?: number; title?: string }) {
  return api.post<CallInfo & { guestUrl: string }>('/calls', body);
}

export function StartCallButton({ label = 'Video call', body, onStarted }: { label?: string; body: { activityId?: number; conversationId?: number }; onStarted: (c: CallInfo & { guestUrl: string }) => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button size="sm" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await onStarted(await startCall(body)); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
    }}>{busy ? 'Starting…' : label}</Button>
  );
}
