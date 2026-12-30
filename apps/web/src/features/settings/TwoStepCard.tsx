import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { twoStepChangeSchema } from '@crm/shared';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { date } from '../../lib/format.ts';
import { Button, Card, ErrorState, Field, Input, Skeleton } from '../../components/ui/primitives.tsx';
import { Dialog } from '../../components/ui/overlays.tsx';
import { QrSvg } from '../documents/Khqr.tsx';
import { downloadText } from '../imports/importUi.tsx';
import { check, useForm } from '../records/form.tsx';

interface State { on: boolean; required: boolean; since: string | null; codesLeft: number }
type Doing = 'on' | 'codes' | 'off';

/** Your account → Two-step sign-in: a code from an app on your phone after the password. */
export function TwoStepCard({ email }: { email: string }) {
  const q = useQuery({ queryKey: ['two-step'], queryFn: () => api.get<State>('/auth/two-step') });
  const [doing, setDoing] = useState<Doing | null>(null);
  const s = q.data;
  return (
    <Card title={<span className="flex items-center gap-1.5"><ShieldCheck className="size-4 text-muted" />Two-step sign-in</span>}>
      {q.isLoading ? <Skeleton className="h-16" /> : q.isError ? <ErrorState message={errorMessage(q.error)} onRetry={() => q.refetch()} /> : !s!.on ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="max-w-prose text-muted">After your password, also enter a code from an app on your phone. Someone who finds out your password still can’t get in.</p>
          <Button variant="primary" onClick={() => setDoing('on')}>Set up</Button>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <p><span className="font-medium text-emerald-700 dark:text-emerald-300">On</span> since {date(s!.since!)}. Signing in needs your password and a code from your authenticator app.</p>
          <p className={s!.codesLeft <= 3 ? 'text-amber-700 dark:text-amber-300' : 'text-muted'}>
            {s!.codesLeft === 0 ? 'You have no recovery codes left. Without them, losing your phone locks you out: make new ones now.'
              : `${s!.codesLeft} recovery code${s!.codesLeft === 1 ? '' : 's'} left${s!.codesLeft <= 3 ? ': make new ones soon.' : ', for when you don’t have your phone.'}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setDoing('codes')}>New recovery codes</Button>
            {!s!.required && <Button onClick={() => setDoing('off')}>Turn off</Button>}
          </div>
          {s!.required && <p className="text-muted">Everyone in your workspace uses it, so it can’t be turned off.</p>}
        </div>
      )}
      {doing === 'on' && <SetUp email={email} onClose={() => setDoing(null)} />}
      {(doing === 'codes' || doing === 'off') && <Change what={doing} email={email} onClose={() => setDoing(null)} />}
    </Card>
  );
}

/** The form of these dialogs: sends it, puts the server's answer next to the right field and refreshes the card. */
function useCodeForm() {
  const qc = useQueryClient();
  const f = useForm({ currentPassword: '', code: '' }, (v) => check(twoStepChangeSchema, v));
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const send = async <T,>(path: string, body: Record<string, string>, then: (r: T) => void) => {
    const empty = Object.keys(body).filter((k) => !body[k].trim());
    setProblem(undefined);
    if (empty.length) { f.refuse(Object.fromEntries(empty.map((k) => [k, 'Required']))); return; }
    setBusy(true); f.setErrors({});
    try {
      const r = await api.post<T>(path, body);
      qc.invalidateQueries({ queryKey: ['two-step'] }); qc.invalidateQueries({ queryKey: ['sessions'] });
      then(r);
    } catch (e) {
      // "This code isn't right. Use the newest one…" says more than the field's own words.
      if (e instanceof ApiError && e.fields) f.refuse(Object.fromEntries(Object.keys(e.fields).map((k) => [k, errorMessage(e)])));
      else setProblem(errorMessage(e));
    } finally { setBusy(false); }
  };
  return { send, busy, problem, bind: f.bind, values: f.values,
    password: { value: f.values.currentPassword, onChange: (v: string) => f.set('currentPassword', v), error: f.errors.currentPassword },
    code: { value: f.values.code, onChange: (v: string) => f.set('code', v), error: f.errors.code } };
}

const PasswordField = ({ email, value, onChange, error }: { email: string; value: string; onChange: (v: string) => void; error?: string }) => (
  <>
    {/* Lets password managers fill in the right account's password. */}
    <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
    <Field label="Your password" htmlFor="ts-password" name="currentPassword" required error={error}>
      <Input id="ts-password" type="password" autoComplete="current-password" autoFocus value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  </>
);

const CodeField = ({ value, onChange, error, label, hint, autoFocus, numeric }: { value: string; onChange: (v: string) => void; error?: string; label: string; hint?: ReactNode; autoFocus?: boolean; numeric?: boolean }) => (
  <Field label={label} htmlFor="ts-code" name="code" required error={error} hint={hint}>
    <Input id="ts-code" autoComplete="one-time-code" inputMode={numeric ? 'numeric' : undefined} autoCapitalize="none" spellCheck={false} maxLength={40} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} className="max-w-52 tabular" />
  </Field>
);

const FormError = ({ message }: { message?: string }) => (message ? <p className="text-sm text-rose-600 dark:text-rose-400" role="alert">{message}</p> : null);

/** The steps to turn it on: password, QR code, recovery codes. */
export function SetUp({ email, onClose }: { email: string; onClose: () => void }) {
  const { send, busy, problem, bind, values, password, code } = useCodeForm();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <RecoveryCodes codes={codes} email={email} title="Two-step sign-in is on" onClose={onClose} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (setup) void send<{ recoveryCodes: string[] }>('/auth/two-step/on', { code: values.code }, (r) => setCodes(r.recoveryCodes));
    else void send<{ secret: string; uri: string }>('/auth/two-step/start', { currentPassword: values.currentPassword }, setSetup);
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Set up two-step sign-in"
      description={setup ? 'Connect your app, then enter the code it shows.' : 'You need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 2FAS.'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="ts-form" variant="primary" loading={busy}>{setup ? 'Turn on' : 'Continue'}</Button></>}>
      <form id="ts-form" {...bind} onSubmit={submit} className="space-y-4" noValidate>
        {!setup ? <PasswordField email={email} {...password} /> : (
          <>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <QrSvg text={setup.uri} label="QR code for your authenticator app" className="size-44 shrink-0 rounded-md border border-base" />
              <div className="min-w-48 flex-1 space-y-2">
                <p>Scan this code with the app.</p>
                <p className="text-muted">On the phone you’re using now? <a className="font-medium text-brand-600 hover:underline dark:text-brand-200" href={setup.uri}>Open it in the app</a>, or type this key there:</p>
                <p className="font-mono text-[13px] wrap-anywhere">{setup.secret.match(/.{1,4}/g)!.join(' ')}</p>
              </div>
            </div>
            <CodeField label="Code from the app" hint="6 digits. A new one appears every 30 seconds." numeric autoFocus {...code} />
            <p className="text-xs text-muted">Turning it on signs you out on your other devices.</p>
          </>
        )}
        <FormError message={problem} />
      </form>
    </Dialog>
  );
}

function Change({ what, email, onClose }: { what: 'codes' | 'off'; email: string; onClose: () => void }) {
  const { send, busy, problem, bind, values, password, code } = useCodeForm();
  const [codes, setCodes] = useState<string[] | null>(null);
  if (codes) return <RecoveryCodes codes={codes} email={email} title="Your new recovery codes" onClose={onClose} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (what === 'codes') void send<{ recoveryCodes: string[] }>('/auth/two-step/recovery-codes', values, (r) => setCodes(r.recoveryCodes));
    else void send('/auth/two-step/off', values, () => { toast.success('Two-step sign-in is off'); onClose(); });
  };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={what === 'codes' ? 'New recovery codes' : 'Turn off two-step sign-in?'}
      description={what === 'codes' ? 'The old ones stop working.' : 'Your password alone will be enough to sign in.'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="ts-form" variant={what === 'off' ? 'danger' : 'primary'} loading={busy}>{what === 'codes' ? 'Make new codes' : 'Turn off'}</Button></>}>
      <form id="ts-form" {...bind} onSubmit={submit} className="space-y-4" noValidate>
        <PasswordField email={email} {...password} />
        <CodeField label="Code from the app" hint="Or one of your recovery codes." {...code} />
        <FormError message={problem} />
      </form>
    </Dialog>
  );
}

function RecoveryCodes({ codes, email, title, onClose }: { codes: string[]; email: string; title: string; onClose: () => void }) {
  const text = codes.join('\n');
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast.success('Codes copied'); } catch { toast.error('Copy failed — select the codes and copy them'); } };
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={title}
      description="Keep these recovery codes somewhere safe, not only on your phone. If you lose it, each one lets you in once. They are shown only now."
      footer={<Button variant="primary" onClick={onClose}>I saved them</Button>}>
      <ul className="grid gap-x-6 gap-y-1.5 rounded-md bg-[var(--surface-2)] px-4 py-3 font-mono text-sm sm:grid-cols-2" aria-label="Recovery codes">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button icon={<Copy className="size-4" />} onClick={copy}>Copy</Button>
        <Button icon={<Download className="size-4" />} onClick={() => downloadText('acme-crm-recovery-codes.txt', `Acme CRM recovery codes for ${email}\nEach one works once.\n\n${text}\n`, 'text/plain')}>Download</Button>
      </div>
    </Dialog>
  );
}
