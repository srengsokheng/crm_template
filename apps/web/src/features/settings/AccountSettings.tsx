import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { emailChangeSchema, passwordChangeSchema, profileSchema } from '@crm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api.ts';
import { useMe } from '../../lib/hooks.ts';
import { Button, Card, Field, Input, Select, Skeleton } from '../../components/ui/primitives.tsx';
import { relative } from '../../lib/format.ts';
import { check, useForm } from '../records/form.tsx';
import { CalendarLinkCard } from './CalendarLinkCard.tsx';
import { OutsideCalendarsCard } from './OutsideCalendarsCard.tsx';
import { TelegramAlertsCard } from './TelegramAlertsCard.tsx';
import { InstallAppCard } from './InstallAppCard.tsx';
import { ShortcutsCard } from './ShortcutsCard.tsx';
import { TwoStepCard } from './TwoStepCard.tsx';

/** Settings → Your account (everyone): name, email, password, two-step sign-in, devices. */
export function AccountSettings() {
  const { data: me, isLoading } = useMe();
  if (isLoading || !me) return <Card title="Your account"><Skeleton className="h-24" /></Card>;
  return (
    <div className="space-y-4">
      <ProfileCard name={me.user.name} />
      <TimeZoneCard mine={me.user.timezone} workspace={me.workspace.timezone} />
      <EmailCard email={me.user.email} />
      <PasswordCard />
      <TwoStepCard email={me.user.email} />
      <SessionsCard />
      <TelegramAlertsCard />
      <CalendarLinkCard />
      <OutsideCalendarsCard />
      <ShortcutsCard />
      <InstallAppCard />
    </div>
  );
}

function ProfileCard({ name: saved }: { name: string }) {
  const qc = useQueryClient();
  const f = useForm({ name: saved }, (v) => check(profileSchema, v));
  const [saving, setSaving] = useState(false);
  useEffect(() => f.reset({ name: saved }), [saved]); // eslint-disable-line react-hooks/exhaustive-deps -- only when another name was saved
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.patch('/auth/profile', f.values);
      await qc.invalidateQueries({ queryKey: ['me'] });
      qc.invalidateQueries({ queryKey: ['meta'] });
      toast.success('Name saved');
    } catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  return (
    <Card title="Profile">
      <form {...f.bind} onSubmit={save} className="max-w-md space-y-3" noValidate>
        <Field label="Name" htmlFor="acc-name" name="name" required error={f.errors.name} hint="Shown to your team, on activities and on replies to customers.">
          <Input id="acc-name" maxLength={100} autoComplete="name" value={f.values.name} onChange={(e) => f.set('name', e.target.value)} />
        </Field>
        <Button type="submit" variant="primary" disabled={saving || f.values.name.trim() === saved}>{saving ? 'Saving…' : 'Save name'}</Button>
      </form>
    </Card>
  );
}

/** Your time zone for emails (reminders, the daily digest); empty = the workspace's. The app itself uses this device's. */
function TimeZoneCard({ mine, workspace }: { mine: string | null; workspace: string }) {
  const qc = useQueryClient();
  const zones = useMemo(() => { try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return ['UTC']; } }, []);
  const [saving, setSaving] = useState(false);
  const save = async (tz: string) => {
    setSaving(true);
    try {
      await api.patch('/auth/profile', { timezone: tz || null });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success(tz ? `Emails will use ${tz.replace(/_/g, ' ')} time` : 'Emails will use the workspace time zone');
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <Card title="Time zone">
      <div className="max-w-md space-y-2">
        <Field label="Time zone for your emails" htmlFor="acc-tz" hint={`Reminders and the daily digest show times in this zone. The app uses this device’s time zone (${device.replace(/_/g, ' ')}).`}>
          <Select id="acc-tz" value={mine ?? ''} disabled={saving} onChange={(e) => save(e.target.value)}>
            <option value="">Workspace time zone ({workspace.replace(/_/g, ' ')})</option>
            {(mine && !zones.includes(mine) ? [mine, ...zones] : zones).map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
          </Select>
        </Field>
        {!mine && device !== workspace && <Button size="sm" onClick={() => save(device)} disabled={saving}>Use this device’s ({device.replace(/_/g, ' ')})</Button>}
      </div>
    </Card>
  );
}

/** Where you're signed in, and a way to sign out everywhere else (lost phone, shared computer). */
function SessionsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => api.get<{ data: { current: boolean; userAgent: string | null; createdAt: string }[]; others: number }>('/auth/sessions') });
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ signedOut: number }>('/auth/sessions/sign-out-others', {});
      toast.success(r.signedOut === 1 ? 'Signed out on 1 other device' : `Signed out on ${r.signedOut} other devices`);
      qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const device = (ua: string | null) => {
    if (!ua) return 'Unknown device';
    const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
    return `${br} on ${os}`;
  };
  return (
    <Card title="Where you’re signed in">
      {q.isLoading ? <Skeleton className="h-16" /> : q.error ? <p className="text-sm text-rose-600">{errorMessage(q.error)}</p> : (
        <div className="max-w-md space-y-3">
          <ul className="divide-y divide-[var(--border)] text-sm">
            {q.data!.data.map((s, i) => (
              <li key={i} className="flex items-center justify-between gap-3 py-1.5">
                <span>{device(s.userAgent)}{s.current && <span className="ml-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">· This device</span>}</span>
                <span className="shrink-0 text-xs text-muted">since {relative(s.createdAt)}</span>
              </li>
            ))}
          </ul>
          {q.data!.others > 0
            ? <Button onClick={signOut} loading={busy}>Sign out on {q.data!.others === 1 ? 'the other device' : `${q.data!.others} other devices`}</Button>
            : <p className="text-sm text-muted">You’re only signed in here.</p>}
        </div>
      )}
    </Card>
  );
}

function EmailCard({ email }: { email: string }) {
  const f = useForm({ newEmail: '', currentPassword: '' }, (v) => check(emailChangeSchema, { ...v, newEmail: v.newEmail.trim() }));
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.post<{ sentTo: string }>('/auth/email', { ...f.values, newEmail: f.values.newEmail.trim() });
      setSentTo(r.sentTo); f.reset();
    } catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  return (
    <Card title="Sign-in email">
      <form {...f.bind} onSubmit={save} className="max-w-md space-y-3" noValidate>
        <p className="text-sm text-muted">Currently <span className="font-medium text-[var(--text)]">{email}</span>. We’ll send a confirmation link to the new address; your email changes when you open it.</p>
        {sentTo && <p className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-200" role="status">Check {sentTo} for a confirmation link (valid for 1 hour). Until you open it, you keep signing in with {email}.</p>}
        {/* Password managers fill a saved login into "email + password" forms; give them the current
            address here so they don't put it into "New email". */}
        <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
        <Field label="New email" htmlFor="acc-new-email" name="newEmail" required error={f.errors.newEmail}>
          <Input id="acc-new-email" type="email" name="new-email" autoComplete="off" maxLength={200} value={f.values.newEmail} onChange={(e) => f.set('newEmail', e.target.value)} />
        </Field>
        <Field label="Current password" htmlFor="acc-email-password" name="currentPassword" required error={f.errors.currentPassword} hint="To make sure it’s you.">
          <Input id="acc-email-password" type="password" autoComplete="current-password" value={f.values.currentPassword} onChange={(e) => f.set('currentPassword', e.target.value)} />
        </Field>
        <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Sending…' : 'Send confirmation link'}</Button>
      </form>
    </Card>
  );
}

function PasswordCard() {
  const f = useForm({ currentPassword: '', newPassword: '', confirm: '' }, (v) => ({
    ...check(passwordChangeSchema, v), ...(v.confirm !== v.newPassword && { confirm: 'The passwords don’t match' }) }));
  const [saving, setSaving] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const { confirm, ...body } = f.values;
    if (confirm !== body.newPassword) { f.refuse({ ...check(passwordChangeSchema, body), confirm: 'The passwords don’t match' }); return; } // the server sees only one of the two
    setSaving(true);
    try {
      const r = await api.post<{ signedOutSessions: number }>('/auth/password', body);
      f.reset();
      toast.success(r.signedOutSessions ? `Password changed. You were signed out on ${r.signedOutSessions} other device${r.signedOutSessions === 1 ? '' : 's'}.` : 'Password changed');
    } catch (err) { if (!f.fromError(err)) toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  return (
    <Card title="Password">
      <form {...f.bind} onSubmit={save} className="max-w-md space-y-3" noValidate>
        {/* Lets password managers attach the change to the right account. */}
        <input type="text" name="username" autoComplete="username" value="" readOnly hidden />
        <Field label="Current password" htmlFor="acc-current" name="currentPassword" required error={f.errors.currentPassword}>
          <Input id="acc-current" type="password" autoComplete="current-password" value={f.values.currentPassword} onChange={(e) => f.set('currentPassword', e.target.value)} />
        </Field>
        <Field label="New password" htmlFor="acc-new" name="newPassword" required error={f.errors.newPassword} hint="At least 8 characters.">
          <Input id="acc-new" type="password" autoComplete="new-password" maxLength={200} value={f.values.newPassword} onChange={(e) => f.set('newPassword', e.target.value)} />
        </Field>
        <Field label="Repeat new password" htmlFor="acc-confirm" name="confirm" required error={f.errors.confirm}>
          <Input id="acc-confirm" type="password" autoComplete="new-password" value={f.values.confirm} onChange={(e) => f.set('confirm', e.target.value)} />
        </Field>
        <p className="text-xs text-muted">Changing your password signs you out on your other devices.</p>
        <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Changing…' : 'Change password'}</Button>
      </form>
    </Card>
  );
}
