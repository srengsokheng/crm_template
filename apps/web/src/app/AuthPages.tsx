import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { acceptInviteSchema, forgotPasswordSchema, loginSchema, signupSchema } from '@crm/shared';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { check, useForm } from '../features/records/form.tsx';
import { Button, Checkbox, Field, Input, Spinner } from '../components/ui/primitives.tsx';
import { PageTitle } from '../components/ui/PageTitle.tsx';

export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="size-8" />
          <span className="text-lg font-semibold">Acme CRM</span>
        </div>
        <PageTitle text={title} />
        <div className="surface rounded-[14px] border border-base p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
        {footer && <p className="mt-4 text-center text-sm text-muted">{footer}</p>}
      </div>
    </main>
  );
}

type Texts = Record<string, string>;
/**
 * The state of a form whose inputs keep their own text, because password managers fill them in without telling the page:
 * what is sent is read from the inputs (`textsOf`). `form` goes on the form element.
 */
function useTextForm(rules: (v: Texts) => Texts) {
  const f = useForm<Texts>({}, rules);
  const form = { ...f.bind, noValidate: true, className: 'space-y-4', onChange: (e: FormEvent<HTMLFormElement>) => { const t = e.target as unknown as HTMLInputElement; if (t.name) f.set(t.name, t.value); } };
  return { ...f, form };
}
const textsOf = (e: FormEvent<HTMLFormElement>): Texts => { e.preventDefault(); return Object.fromEntries([...new FormData(e.currentTarget).entries()].map(([k, v]) => [k, String(v)])); };
const PASSWORD = 'At least 8 characters';
const Problem = ({ text }: { text: string | null }) => text && <p className="text-sm text-rose-600" role="alert">{text}</p>;

function useAuthSubmit(path: string, rules: (v: Texts) => Texts, after = '/') {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { form, errors, setErrors, fromError } = useTextForm(rules);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // The password was right and the account has two-step sign-in: kept here, to send again with the code.
  const [first, setFirst] = useState<Record<string, unknown> | null>(null);
  const submit = async (body: Record<string, unknown>) => {
    setLoading(true); setErrors({}); setError(null);
    try {
      await api.post(path, body);
      qc.clear();
      nav(after, { replace: true });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TWO_STEP_NEEDED') setFirst(body);
      else if (!fromError(e)) setError(errorMessage(e));
    } finally { setLoading(false); }
  };
  const secondStep = first && <SecondStep loading={loading} error={error} onSubmit={(more) => submit({ ...first, ...more })} onBack={() => { setFirst(null); setErrors({}); setError(null); }} />;
  return { submit, form, errors, error, loading, secondStep };
}

function SecondStep({ loading, error, onSubmit, onBack }: { loading: boolean; error: string | null; onSubmit: (more: { code: string; trust: boolean }) => void; onBack: () => void }) {
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const link = 'font-medium text-brand-600 hover:underline dark:text-brand-200';
  return (
    <AuthShell title="Enter your code" subtitle={recovery ? 'Enter one of the recovery codes you saved. Each one works once.' : 'Open the authenticator app on your phone and enter the 6-digit code for Acme CRM.'}
      footer={<button type="button" className={link} onClick={onBack}>Back to sign in</button>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit({ code, trust }); }} noValidate>
        <Field key={String(recovery)} label={recovery ? 'Recovery code' : 'Code'} htmlFor="code" error={error ?? undefined}>
          <Input id="code" name="code" autoComplete="one-time-code" inputMode={recovery ? undefined : 'numeric'} autoCapitalize="none" spellCheck={false} maxLength={40} autoFocus value={code} onChange={(e) => setCode(e.target.value)} invalid={!!error} />
        </Field>
        <Checkbox checked={trust} onChange={setTrust} label="Don’t ask again on this browser for 30 days" />
        <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!code.trim()}>Sign in</Button>
        <p className="text-center text-[13px]"><button type="button" className={link} onClick={() => { setRecovery(!recovery); setCode(''); }}>{recovery ? 'Use the app instead' : 'No phone? Use a recovery code'}</button></p>
      </form>
    </AuthShell>
  );
}

export function LoginPage() {
  // Back to the page that asked to sign in, e.g. the deal a reminder email links to.
  const { notice, from } = (useLocation().state as { notice?: string; from?: string } | null) ?? {};
  const { submit, form, errors, error, loading, secondStep } = useAuthSubmit('/auth/login', (v) => check(loginSchema, v), from);
  if (secondStep) return secondStep;
  return (
    <AuthShell title="Sign in" subtitle={notice ? <span className="text-emerald-700 dark:text-emerald-300" role="status">{notice}</span> : 'Welcome back.'} footer={<>New here? <Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/signup">Create a workspace</Link></>}>
      <form {...form} onSubmit={(e) => void submit(textsOf(e))}>
        <Field label="Email" htmlFor="email" name="email" error={errors.email}><Input id="email" name="email" type="email" autoComplete="email" required autoFocus /></Field>
        <Field label="Password" htmlFor="password" name="password" error={errors.password}><Input id="password" name="password" type="password" autoComplete="current-password" required /></Field>
        <div className="-mt-2 text-right"><Link className="text-[13px] font-medium text-brand-600 hover:underline dark:text-brand-200" to="/forgot-password">Forgot password?</Link></div>
        <Problem text={error} />
        <Button type="submit" variant="primary" className="w-full" loading={loading}>Sign in</Button>
      </form>
    </AuthShell>
  );
}

export function SignupPage() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; // the new workspace's days start when they do here
  const { submit, form, errors, error, loading } = useAuthSubmit('/auth/signup', (v) => check(signupSchema, v));
  return (
    <AuthShell title="Create your workspace" subtitle="Start organising your leads, deals and customers." footer={<>Already have an account? <Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/login">Sign in</Link></>}>
      <form {...form} onSubmit={(e) => void submit({ ...textsOf(e), timezone })}>
        <Field label="Company / workspace name" htmlFor="ws" name="workspaceName" error={errors.workspaceName}><Input id="ws" name="workspaceName" required autoFocus /></Field>
        <Field label="Your name" htmlFor="name" name="name" error={errors.name}><Input id="name" name="name" autoComplete="name" required /></Field>
        <Field label="Work email" htmlFor="email" name="email" error={errors.email}><Input id="email" name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Password" htmlFor="password" name="password" error={errors.password} hint="At least 8 characters"><Input id="password" name="password" type="password" autoComplete="new-password" required /></Field>
        <Problem text={error} />
        <Button type="submit" variant="primary" className="w-full" loading={loading}>Create workspace</Button>
      </form>
    </AuthShell>
  );
}

export function AcceptInvitePage() {
  const { token = '' } = useParams();
  const invite = useQuery({ queryKey: ['invite', token], queryFn: () => api.get<{ email: string; name: string; workspace: string; hasAccount: boolean }>(`/auth/invite/${token}`), retry: false });
  const known = invite.data?.hasAccount;
  const { submit, form, errors, error, loading, secondStep } = useAuthSubmit('/auth/accept-invite', (v) => ({
    ...check(acceptInviteSchema, { ...v, token }), ...(!known && (v.password ?? '').length < 8 ? { password: PASSWORD } : {}) }));
  if (secondStep) return secondStep;
  if (invite.isLoading) return <div className="flex min-h-dvh items-center justify-center"><Spinner /></div>;
  if (invite.isError) {
    return <AuthShell title="Invitation not valid" subtitle={(invite.error as Error).message} footer={<Link className="font-medium text-brand-600 dark:text-brand-200" to="/login">Go to sign in</Link>}><span /></AuthShell>;
  }
  if (invite.data!.hasAccount) {
    return (
      <AuthShell title={`Join ${invite.data!.workspace}`} subtitle={`You were invited as ${invite.data!.email}. You already have an account: enter its password to join.`}
        footer={<Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/forgot-password">Forgot your password?</Link>}>
        <form {...form} onSubmit={(e) => void submit({ ...textsOf(e), token })}>
          <Field label="Password" htmlFor="password" name="password" error={errors.password}><Input id="password" name="password" type="password" autoComplete="current-password" required autoFocus /></Field>
          <Problem text={error} />
          <Button type="submit" variant="primary" className="w-full" loading={loading}>Join workspace</Button>
        </form>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={`Join ${invite.data!.workspace}`} subtitle={`You were invited as ${invite.data!.email}.`}>
      <form {...form} onSubmit={(e) => void submit({ ...textsOf(e), token })}>
        <Field label="Your name" htmlFor="name" name="name" error={errors.name}><Input id="name" name="name" defaultValue={invite.data!.name} required /></Field>
        <Field label="Choose a password" htmlFor="password" name="password" error={errors.password} hint="At least 8 characters"><Input id="password" name="password" type="password" autoComplete="new-password" required autoFocus /></Field>
        <Problem text={error} />
        <Button type="submit" variant="primary" className="w-full" loading={loading}>Join workspace</Button>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { form, errors, setErrors, fromError } = useTextForm((v) => check(forgotPasswordSchema, v));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const submit = async (email: string) => {
    setLoading(true); setErrors({}); setError(null);
    try { await api.post('/auth/forgot-password', { email }); setSentTo(email); }
    catch (e) { if (!fromError(e)) setError(e instanceof ApiError ? e.message : 'Network error, please try again'); }
    finally { setLoading(false); }
  };
  const back = <Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/login">Back to sign in</Link>;
  if (sentTo) {
    return (
      <AuthShell title="Check your email" footer={back}>
        <p className="text-sm">If <span className="font-medium">{sentTo}</span> has an account, we sent it a link to choose a new password. The link expires in 1 hour.</p>
        <p className="mt-3 text-sm text-muted">Nothing arrived? Check your spam folder, or ask your workspace admin to re-invite you.</p>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Forgot your password?" subtitle="Enter your email and we’ll send you a link to choose a new one." footer={back}>
      <form {...form} onSubmit={(e) => void submit(textsOf(e).email ?? '')}>
        <Field label="Email" htmlFor="email" name="email" error={errors.email}><Input id="email" name="email" type="email" autoComplete="email" required autoFocus /></Field>
        <Problem text={error} />
        <Button type="submit" variant="primary" className="w-full" loading={loading}>Send reset link</Button>
      </form>
    </AuthShell>
  );
}

const newPasswords = (v: Texts): Texts => ({ ...((v.password ?? '').length < 8 ? { password: PASSWORD } : {}), ...((v.confirm ?? '') !== (v.password ?? '') ? { confirm: 'The passwords don’t match' } : {}) });

export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const link = useQuery({ queryKey: ['reset', token], queryFn: () => api.get<{ email: string }>(`/auth/reset/${token}`), retry: false });
  const { form, errors, setErrors, fromError, refuse } = useTextForm(newPasswords);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  if (link.isLoading) return <div className="flex min-h-dvh items-center justify-center"><Spinner /></div>;
  if (link.isError) {
    return (
      <AuthShell title="Link not valid" subtitle={(link.error as Error).message} footer={<Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/login">Back to sign in</Link>}>
        <Link className="inline-flex h-9 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700" to="/forgot-password">Send a new link</Link>
      </AuthShell>
    );
  }
  const submit = async (v: Texts) => {
    const { password } = v, wrong = newPasswords(v);
    setErrors({}); setError(null);
    if (wrong.confirm) { refuse(wrong); return; } // the server sees only one of the two
    setLoading(true);
    try {
      await api.post('/auth/reset-password', { token, password });
      nav('/login', { replace: true, state: { notice: 'Password changed. Sign in with your new password.' } });
    } catch (e) {
      if (!fromError(e)) setError(e instanceof ApiError ? e.message : 'Network error, please try again');
      setLoading(false);
    }
  };
  return (
    <AuthShell title="Choose a new password" subtitle={`For ${link.data!.email}. You’ll be signed out on other devices.`}>
      <form {...form} onSubmit={(e) => void submit(textsOf(e))}>
        <input type="email" name="username" autoComplete="username" value={link.data!.email} readOnly hidden />
        <Field label="New password" htmlFor="password" name="password" error={errors.password} hint="At least 8 characters"><Input id="password" name="password" type="password" autoComplete="new-password" required autoFocus /></Field>
        <Field label="Repeat new password" htmlFor="confirm" name="confirm" error={errors.confirm}><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></Field>
        <Problem text={error} />
        <Button type="submit" variant="primary" className="w-full" loading={loading}>Change password</Button>
      </form>
    </AuthShell>
  );
}

/** Opened from the confirmation email sent to a new address: one click switches the sign-in email. */
export function ConfirmEmailPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const [state, setState] = useState<{ done?: string; error?: string; loading?: boolean }>({});
  const confirm = async () => {
    setState({ loading: true });
    try {
      const r = await api.post<{ email: string }>('/auth/confirm-email', { token });
      qc.invalidateQueries({ queryKey: ['me'] });
      setState({ done: r.email });
    } catch (e) { setState({ error: e instanceof ApiError ? e.message : 'Network error, please try again' }); }
  };
  if (state.done) {
    return (
      <AuthShell title="Email changed" subtitle={`You now sign in with ${state.done}.`}>
        <Link className="inline-flex h-9 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700" to="/">Open Acme CRM</Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Confirm your new email" subtitle="This makes the address you opened this link from your sign-in email."
      footer={<Link className="font-medium text-brand-600 hover:underline dark:text-brand-200" to="/">Back to Acme CRM</Link>}>
      {state.error && <p className="mb-3 text-sm text-rose-600" role="alert">{state.error}</p>}
      <Button variant="primary" className="w-full" loading={state.loading} onClick={confirm}>Confirm new email</Button>
    </AuthShell>
  );
}
