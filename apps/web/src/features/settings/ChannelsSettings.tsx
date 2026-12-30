import { Switch } from '../../components/ui/controls.tsx';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Copy, Plus } from 'lucide-react';
import { CHANNEL_LABELS, channelCreateSchema, channelUpdateSchema, isMetaKind, META_ACCOUNT_LABELS, telegramLoginSchema, type ChannelKind, type MetaKind } from '@crm/shared';
import { ChannelIcon } from '../inbox/InboxPage.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, Skeleton, Textarea } from '../../components/ui/primitives.tsx';
import { check, UserSelect, useForm } from '../records/form.tsx';
import { ConfirmDialog, Dialog } from '../../components/ui/overlays.tsx';
import { AdminOnly } from './SettingsLayout.tsx';

interface Channel {
  id: number; kind: ChannelKind; name: string; status: 'active' | 'disabled' | 'error' | 'pending'; lastError: string | null; publicKey: string;
  conversationCount: number;
  config: {
    greeting?: string; color?: string; allowedOrigins?: string[]; username?: string; botName?: string; mode?: 'webhook' | 'polling';
    accountId?: string; accountName?: string; webhookUrl?: string; verifyToken?: string; httpsReady?: boolean; businessAccountId?: string | null;
    displayName?: string; phone?: string; includeGroups?: boolean; ownReplies?: boolean; ownerId?: number | null; loginStep?: 'code' | 'password' | null;
  };
}

export function ChannelsSettings() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['channels'], queryFn: () => api.get<{ data: Channel[] }>('/channels') });
  const [adding, setAdding] = useState<null | ChannelKind>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['channels'] }); qc.invalidateQueries({ queryKey: ['inbox'] }); };
  const channels = list.data?.data ?? [];
  return (
    <AdminOnly>
      <div className="space-y-4">
        <Card title="Channels">
          <p className="text-sm text-muted">Messages people send through these channels arrive in the Inbox, where your team replies. Add one:</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(['webchat', 'telegram_bot', 'telegram_user', 'messenger', 'instagram', 'whatsapp'] as const).map((k) => (
              <Button key={k} size="sm" icon={<ChannelIcon kind={k} decorative />} onClick={() => setAdding(k)}>{CHANNEL_LABELS[k]}</Button>
            ))}
          </div>
        </Card>
        {list.isLoading ? <Skeleton className="h-40" /> : list.isError ? <ErrorState message={errorMessage(list.error)} onRetry={() => list.refetch()} /> : channels.length === 0 ? (
          <Card><EmptyState icon={<Plus className="size-5" />} title="No channels yet" description="Add a chat to your website, or connect Telegram, Facebook Messenger, Instagram or WhatsApp, to start receiving messages." /></Card>
        ) : channels.map((c) => <ChannelCard key={c.id} c={c} onChange={refresh} />)}
      </div>
      {adding === 'webchat' && <AddWebchat onClose={() => setAdding(null)} onAdded={refresh} />}
      {adding === 'telegram_bot' && <AddTelegram onClose={() => setAdding(null)} onAdded={refresh} />}
      {adding === 'telegram_user' && <AddTelegramUser onClose={() => setAdding(null)} onAdded={refresh} />}
      {adding && isMetaKind(adding) && <AddMeta kind={adding} onClose={() => setAdding(null)} onAdded={refresh} />}
    </AdminOnly>
  );
}

/** Sends a channel form: what is wrong goes next to its field, the rest into a toast. */
function useChannelForm<T extends Record<string, unknown>>(initial: T, toBody: (v: T) => object, onDone: () => void) {
  const f = useForm<T>(initial, (v) => check('kind' in toBody(v) ? channelCreateSchema : channelUpdateSchema, toBody(v) as Record<string, unknown>));
  const [saving, setSaving] = useState(false);
  /** `only`: the one field the server's answer is about, whatever it says ("This bot is already connected"). */
  const send = async (request: (body: object) => Promise<unknown>, done: string, only?: string) => {
    setSaving(true);
    try { await request(toBody(f.values)); onDone(); toast.success(done); }
    catch (e) { if (!f.fromError(e)) { if (only) f.refuse({ [only]: errorMessage(e) }); else toast.error(errorMessage(e)); } } finally { setSaving(false); }
  };
  return { ...f, saving, send };
}
const add = (body: object) => api.post('/channels', body);
const submit = (go: () => Promise<void>) => (e: FormEvent) => { e.preventDefault(); void go(); };

function ChannelCard({ c, onChange }: { c: Channel; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const patch = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try { await api.patch(`/channels/${c.id}`, body); onChange(); toast.success(ok); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const status = c.status === 'active' ? <Badge tone="green">Active</Badge> : c.status === 'error' ? <Badge tone="red">Needs attention</Badge>
    : c.status === 'pending' ? <Badge tone="amber">Signing in</Badge> : <Badge>Disabled</Badge>;
  return (
    <Card title={<span className="flex min-w-0 items-center gap-2"><ChannelIcon kind={c.kind} className="size-4 shrink-0" decorative /><span className="truncate">{c.name}</span>{status}</span>}
      actions={<div className="flex gap-2">
        {c.status === 'pending' ? null : c.status === 'active'
          ? <Button size="sm" disabled={busy} onClick={() => patch({ status: 'disabled' }, 'Channel disabled')}>Disable</Button>
          : <Button size="sm" disabled={busy} onClick={() => patch({ status: 'active' }, 'Channel enabled')}>{c.status === 'error' ? 'Reconnect' : 'Enable'}</Button>}
        <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>Delete</Button>
      </div>}>
      {c.lastError && <p className="mb-3 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300" role="alert">{c.lastError}</p>}
      <p className="mb-3 text-xs text-muted">{CHANNEL_LABELS[c.kind]} · {c.conversationCount} conversation{c.conversationCount === 1 ? '' : 's'}</p>
      {c.kind === 'webchat' ? <WebchatDetails c={c} onChange={onChange} />
        : isMetaKind(c.kind) ? <MetaDetails c={c} kind={c.kind} onChange={onChange} />
        : c.kind === 'telegram_user' ? <TelegramUserDetails c={c} onChange={onChange} save={(b, ok) => patch(b, ok)} busy={busy} /> : <TelegramDetails c={c} />}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} danger confirmLabel="Delete channel" title={`Delete “${c.name}”?`}
        description={`This also deletes its ${c.conversationCount} conversation${c.conversationCount === 1 ? '' : 's'} and all their messages. It can’t be undone. To stop new messages but keep the history, disable the channel instead.`}
        onConfirm={async () => { try { await api.del(`/channels/${c.id}`); setConfirm(false); onChange(); toast.success('Channel deleted'); } catch (e) { toast.error(errorMessage(e)); } }} />
    </Card>
  );
}

const chatSettings = (c: Channel) => ({ greeting: c.config.greeting ?? '', color: c.config.color ?? '#4f46e5', allowedOrigins: (c.config.allowedOrigins ?? []).join('\n') });

function WebchatDetails({ c, onChange }: { c: Channel; onChange: () => void }) {
  const snippet = `<script src="${window.location.origin}/widget.js" data-key="${c.publicKey}" async></script>`;
  const f = useChannelForm(chatSettings(c), (v) => ({ ...v, allowedOrigins: v.allowedOrigins.split(/\s+/).filter(Boolean) }), onChange);
  useEffect(() => f.reset(chatSettings(c)), [c.config.greeting, c.config.color, c.config.allowedOrigins]); // eslint-disable-line react-hooks/exhaustive-deps -- only when something else was saved
  const copy = async () => { try { await navigator.clipboard.writeText(snippet); toast.success('Copied'); } catch { toast.error('Copy failed — select the code and copy it'); } };
  return (
    <form {...f.bind} onSubmit={submit(() => f.send((b) => api.patch(`/channels/${c.id}`, b), 'Chat settings saved'))} className="space-y-4" noValidate>
      <Field label="Add this to your website, just before </body>">
        <div className="flex items-start gap-2">
          <code tabIndex={0} className="block min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md bg-[var(--surface-2)] px-3 py-2 text-xs">{snippet}</code>
          <Button size="sm" icon={<Copy className="size-3.5" />} onClick={copy}>Copy</Button>
        </div>
      </Field>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_10rem]">
        <Field label="Greeting" htmlFor={`g${c.id}`} name="greeting" error={f.errors.greeting}><Input id={`g${c.id}`} maxLength={300} value={f.values.greeting} onChange={(e) => f.set('greeting', e.target.value)} /></Field>
        <Field label="Colour" htmlFor={`c${c.id}`} name="color" error={f.errors.color}><div className="flex items-center gap-2"><input type="color" aria-label="Pick colour" value={/^#[0-9a-f]{6}$/i.test(f.values.color) ? f.values.color : '#000000'} onChange={(e) => f.set('color', e.target.value)} className="h-9 w-10 cursor-pointer rounded border border-base bg-transparent" /><Input id={`c${c.id}`} maxLength={7} value={f.values.color} onChange={(e) => f.set('color', e.target.value.trim())} /></div></Field>
      </div>
      <Field label="Allowed websites" htmlFor={`o${c.id}`} name="allowedOrigins" error={f.errorOf('allowedOrigins')} hint="One per line, like https://www.example.com. Leave empty to allow any website.">
        <Textarea id={`o${c.id}`} rows={2} value={f.values.allowedOrigins} onChange={(e) => f.set('allowedOrigins', e.target.value)} placeholder="https://www.example.com" />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={f.saving}>Save</Button>
      </div>
    </form>
  );
}

function TelegramDetails({ c }: { c: Channel }) {
  return (
    <div className="space-y-2 text-sm">
      {c.config.username && <p>People can message <a className="font-medium text-brand-600 underline underline-offset-2 dark:text-brand-200" href={`https://t.me/${c.config.username}`} target="_blank" rel="noreferrer">@{c.config.username}</a>, or add it to a group.</p>}
      <p className="text-muted">{c.config.mode === 'webhook' ? 'Telegram sends new messages to this CRM as they arrive.' : 'The CRM checks Telegram for new messages every few seconds (the server has no https address for Telegram to call).'}</p>
      <p className="text-muted">In groups, a bot only sees commands and replies to it. To receive every message in a group, open @BotFather, send /setprivacy, pick this bot and choose Disable, then add it to the group again.</p>
    </div>
  );
}

interface AddProps { onClose: () => void; onAdded: () => void }
function AddWebchat({ onClose, onAdded }: AddProps) {
  const f = useChannelForm({ name: 'Website chat', greeting: 'Hi! How can we help?' }, (v) => ({ kind: 'webchat', ...v }), () => { onAdded(); onClose(); });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Add website chat" description="A chat button for your website. You’ll get a line of code to paste into your site."
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="wc-form" variant="primary" loading={f.saving}>Add</Button></>}>
      <form id="wc-form" {...f.bind} onSubmit={submit(() => f.send(add, 'Website chat added — copy the code onto your site'))} className="space-y-3" noValidate>
        <Field label="Name shown to visitors" htmlFor="wc-name" name="name" required error={f.errors.name}><Input id="wc-name" maxLength={80} value={f.values.name} onChange={(e) => f.set('name', e.target.value)} /></Field>
        <Field label="Greeting" htmlFor="wc-greeting" name="greeting" error={f.errors.greeting}><Input id="wc-greeting" maxLength={300} value={f.values.greeting} onChange={(e) => f.set('greeting', e.target.value)} /></Field>
      </form>
    </Dialog>
  );
}

function AddTelegram({ onClose, onAdded }: AddProps) {
  const f = useChannelForm({ token: '' }, (v) => ({ kind: 'telegram_bot', token: v.token.trim() }), () => { onAdded(); onClose(); });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Connect a Telegram bot"
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="tg-form" variant="primary" disabled={f.saving}>{f.saving ? 'Connecting…' : 'Connect'}</Button></>}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>In Telegram, open <a className="text-brand-600 underline underline-offset-2 dark:text-brand-200" href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> and send /newbot (or pick an existing bot).</li>
        <li>Copy the token it gives you and paste it below.</li>
      </ol>
      <form id="tg-form" {...f.bind} onSubmit={submit(() => f.send(add, 'Telegram bot connected', 'token'))} noValidate>
        <Field label="Bot token" htmlFor="tg-token" name="token" required error={f.errors.token} hint="Stored encrypted. Anyone with the token can control the bot, so don’t share it elsewhere.">
          <Input id="tg-token" autoComplete="off" spellCheck={false} placeholder="123456789:AA…" value={f.values.token} onChange={(e) => f.set('token', e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

/** Where each id and credential is found in Meta's dashboards. */
const META_STEPS: Record<MetaKind, string[]> = {
  messenger: [
    'In developers.facebook.com, create an app (type Business) and add the Messenger product.',
    'Under Messenger → Settings, generate a Page access token for your Page (permissions pages_messaging and pages_manage_metadata). For a token that doesn’t expire, use a system user in Business Settings.',
    'Copy the Page ID from your Page’s About → Page transparency, or from the token screen.',
  ],
  instagram: [
    'Your Instagram account must be a professional account linked to a Facebook Page.',
    'In your Meta app, add the Instagram product (Instagram messaging via Facebook Login) and generate a Page access token with instagram_basic and instagram_manage_messages.',
    'Copy the Instagram account ID shown next to the token (not the @username).',
  ],
  whatsapp: [
    'In developers.facebook.com, create an app (type Business) and add the WhatsApp product.',
    'Under WhatsApp → API setup, copy the Phone number ID of the number customers write to.',
    'Create a permanent access token: Business Settings → System users → Generate token, with whatsapp_business_messaging.',
  ],
};

function MetaCredentialFields({ values, onChange, errors, idPrefix }: { values: { accessToken: string; appSecret: string }; onChange: (k: 'accessToken' | 'appSecret', v: string) => void; errors: Record<string, string>; idPrefix: string }) {
  return (
    <>
      <Field label="Access token" htmlFor={`${idPrefix}-token`} name="accessToken" required error={errors.accessToken} hint="Stored encrypted and never shown again.">
        <Input id={`${idPrefix}-token`} type="password" autoComplete="off" spellCheck={false} value={values.accessToken} onChange={(e) => onChange('accessToken', e.target.value)} />
      </Field>
      <Field label="App secret" htmlFor={`${idPrefix}-secret`} name="appSecret" required error={errors.appSecret} hint="App settings → Basic. Used to check that messages really come from Meta.">
        <Input id={`${idPrefix}-secret`} type="password" autoComplete="off" spellCheck={false} value={values.appSecret} onChange={(e) => onChange('appSecret', e.target.value)} />
      </Field>
    </>
  );
}

function AddMeta({ kind, onClose, onAdded }: AddProps & { kind: MetaKind }) {
  const f = useChannelForm({ accountId: '', accessToken: '', appSecret: '', businessAccountId: '' },
    ({ businessAccountId, ...v }) => ({ kind, ...v, ...(kind === 'whatsapp' && businessAccountId.trim() ? { businessAccountId } : {}) }), () => { onAdded(); onClose(); });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={`Connect ${CHANNEL_LABELS[kind]}`}
      description="Uses Meta’s official API for business accounts. Personal accounts can’t be connected."
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="meta-form" variant="primary" disabled={f.saving}>{f.saving ? 'Checking…' : 'Connect'}</Button></>}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted">{META_STEPS[kind].map((s) => <li key={s}>{s}</li>)}</ol>
      <form id="meta-form" {...f.bind} onSubmit={submit(() => f.send(add, `${CHANNEL_LABELS[kind]} connected — finish the webhook setup on the channel`))} className="space-y-3" noValidate>
        <Field label={META_ACCOUNT_LABELS[kind]} htmlFor="meta-account" name="accountId" required error={f.errors.accountId}>
          <Input id="meta-account" inputMode="numeric" autoComplete="off" value={f.values.accountId} onChange={(e) => f.set('accountId', e.target.value)} />
        </Field>
        <MetaCredentialFields values={f.values} onChange={f.set} errors={f.errors} idPrefix="meta" />
        {kind === 'whatsapp' && (
          <Field label="WhatsApp Business Account ID (optional)" htmlFor="meta-waba" name="businessAccountId" error={f.errors.businessAccountId} hint="Under WhatsApp → API setup. Needed to send approved templates after 24 hours.">
            <Input id="meta-waba" inputMode="numeric" autoComplete="off" value={f.values.businessAccountId} onChange={(e) => f.set('businessAccountId', e.target.value)} />
          </Field>
        )}
      </form>
    </Dialog>
  );
}

function CopyField({ label, value, id }: { label: string; value: string; id: string }) {
  const copy = async () => { try { await navigator.clipboard.writeText(value); toast.success('Copied'); } catch { toast.error('Copy failed — select the text and copy it'); } };
  return (
    <Field label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <Input id={id} readOnly value={value} className="min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button size="sm" icon={<Copy className="size-3.5" />} onClick={copy}>Copy</Button>
      </div>
    </Field>
  );
}

function MetaDetails({ c, kind, onChange }: { c: Channel; kind: MetaKind; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-4 text-sm">
      <p>{META_ACCOUNT_LABELS[kind]}: <span className="font-medium">{c.config.accountId}</span>{c.config.accountName && c.config.accountName !== c.name ? <> · {c.config.accountName}</> : null}</p>
      {!c.config.httpsReady && (
        <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-500/10 dark:text-amber-100" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>Meta only sends messages to an https address. This server’s APP_URL isn’t https, so nothing will arrive until it runs on its public https address.</span>
        </p>
      )}
      <div>
        <p className="mb-2 font-medium">Finish in your Meta app → Webhooks{kind === 'whatsapp' ? ' (under WhatsApp → Configuration)' : ''}:</p>
        <div className="space-y-3">
          <CopyField label="Callback URL" id={`cb${c.id}`} value={c.config.webhookUrl ?? ''} />
          <CopyField label="Verify token" id={`vt${c.id}`} value={c.config.verifyToken ?? ''} />
        </div>
        <p className="mt-2 text-muted">Then subscribe to the <span className="font-mono">messages</span> field{kind === 'instagram' ? '; it also brings the replies you write in Instagram or Meta Business Suite.'
          : kind === 'messenger' ? <>, and to <span className="font-mono">message_echoes</span> to also see the replies you write outside the CRM, for example in Meta Business Suite.</>
          : <>. If you also use this number in the WhatsApp Business app, subscribe to <span className="font-mono">smb_message_echoes</span> too, to see the replies you write there.</>} If several channels use the same Meta app, one callback URL is enough: messages are sorted by account.</p>
      </div>
      {kind === 'whatsapp' && <WabaField c={c} onChange={onChange} />}
      {editing ? (
        <NewCredentials id={c.id} onClose={() => setEditing(false)} onChange={onChange} />
      ) : <Button size="sm" onClick={() => setEditing(true)}>Update access token</Button>}
    </div>
  );
}

function NewCredentials({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const f = useChannelForm({ accessToken: '', appSecret: '' }, (v) => v, () => { onClose(); onChange(); });
  return (
    <form {...f.bind} onSubmit={submit(() => f.send((b) => api.patch(`/channels/${id}`, b), 'Credentials updated'))} className="space-y-3 rounded-md border border-base p-3" noValidate>
      <MetaCredentialFields values={f.values} onChange={f.set} errors={f.errors} idPrefix={`m${id}`} />
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={f.saving}>{f.saving ? 'Checking…' : 'Save credentials'}</Button>
      </div>
    </form>
  );
}

function AddTelegramUser({ onClose, onAdded }: AddProps) {
  const f = useChannelForm({ apiId: '', apiHash: '', phone: '', includeGroups: false, ownReplies: true, ownerId: null as number | null },
    ({ ownerId, ...v }) => ({ kind: 'telegram_user', ...v, ...(ownerId ? { ownerId } : {}) }), () => { onAdded(); onClose(); });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Connect a Telegram account"
      description="Messages people send to this account arrive in the Inbox, and replies are sent as the account. The account’s owner must agree: they’ll get a login code."
      footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="tgu-form" variant="primary" disabled={f.saving}>{f.saving ? 'Sending code…' : 'Send login code'}</Button></>}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>Sign in at <a className="text-brand-600 underline underline-offset-2 dark:text-brand-200" href="https://my.telegram.org" target="_blank" rel="noreferrer">my.telegram.org</a> with the account’s phone number and open “API development tools”.</li>
        <li>Create an app (any name) and copy its api_id and api_hash.</li>
      </ol>
      <form id="tgu-form" {...f.bind} onSubmit={submit(() => f.send(add, 'Telegram sent a code to the account — enter it on the channel'))} className="space-y-3" noValidate>
        <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <Field label="api_id" htmlFor="tgu-id" name="apiId" required error={f.errors.apiId}><Input id="tgu-id" inputMode="numeric" autoComplete="off" value={f.values.apiId} onChange={(e) => f.set('apiId', e.target.value.trim())} /></Field>
          <Field label="api_hash" htmlFor="tgu-hash" name="apiHash" required error={f.errors.apiHash}><Input id="tgu-hash" type="password" autoComplete="off" spellCheck={false} value={f.values.apiHash} onChange={(e) => f.set('apiHash', e.target.value)} /></Field>
        </div>
        <Field label="Phone number" htmlFor="tgu-phone" name="phone" required error={f.errors.phone} hint="With the country code, like +855 12 345 678.">
          <Input id="tgu-phone" type="tel" autoComplete="off" value={f.values.phone} onChange={(e) => f.set('phone', e.target.value)} />
        </Field>
        <Field label="Whose account is it?" htmlFor="tgu-owner" name="ownerId" error={f.errors.ownerId} hint="New conversations are assigned to them, so only people who may see their conversations see these.">
          <UserSelect id="tgu-owner" value={f.values.ownerId} onChange={(v) => f.set('ownerId', v)} allowEmpty emptyLabel="Me" />
        </Field>
        <Checkbox checked={f.values.ownReplies} onChange={(v) => f.set('ownReplies', v)} label="Also show replies written in the Telegram app" />
        <Checkbox checked={f.values.includeGroups} onChange={(v) => f.set('includeGroups', v)} label="Also take in group chats (off: private chats only)" />
      </form>
    </Dialog>
  );
}

function TelegramUserDetails({ c, onChange, save, busy }: { c: Channel; onChange: () => void; save: (b: Record<string, unknown>, ok: string) => void; busy: boolean }) {
  const step = c.status === 'pending' ? c.config.loginStep : null;
  if (step === 'code' || step === 'password') return <TelegramLogin key={step} c={c} step={step} onChange={onChange} />;
  return (
    <div className="space-y-3 text-sm">
      <p>{c.config.username ? <>Signed in as <span className="font-medium">@{c.config.username}</span></> : <>Signed in as <span className="font-medium">{c.config.displayName ?? c.name}</span></>}{c.config.phone ? <span className="text-muted"> · {c.config.phone}</span> : null}</p>
      <Field label="Assign new conversations to" htmlFor={`to${c.id}`}>
        <div className="max-w-xs"><UserSelect id={`to${c.id}`} value={c.config.ownerId ?? null} onChange={(v) => { if (v) save({ ownerId: v }, 'Saved'); }} /></div>
      </Field>
      <div className="max-w-md"><Switch checked={!!c.config.ownReplies} disabled={busy} onChange={(v) => save({ ownReplies: v }, v ? 'Replies written in Telegram will be shown from now on' : 'Replies written in Telegram stay there from now on')} label="Also show replies written in the Telegram app" /></div>
      <div className="max-w-md"><Switch checked={!!c.config.includeGroups} disabled={busy} onChange={(v) => save({ includeGroups: v }, v ? 'Group chats will be taken in' : 'Only private chats from now on')} label="Also take in group chats" /></div>
      <p className="text-muted">{c.config.ownReplies ? 'Messages people send to the account are taken in, and what the owner replies in the Telegram app, in chats the Inbox already has. Chats the owner starts stay in Telegram until the other person writes.' : 'Only messages people send to the account are taken in; what the owner writes from their phone stays in Telegram.'} To stop, disable the channel, or end the “CRM Inbox” session in Telegram → Settings → Devices.</p>
    </div>
  );
}

/** Signing in: the code Telegram sent, then the account's own password when it has one. */
function TelegramLogin({ c, step, onChange }: { c: Channel; step: 'code' | 'password'; onChange: () => void }) {
  const f = useForm({ code: '', password: '' });
  const value = step === 'code' ? f.values.code.trim() : f.values.password;
  const [sending, setSending] = useState(false);
  const login = async (body: Record<string, unknown>, ok?: string) => {
    setSending(true);
    try {
      const r = await api.post<Channel>(`/channels/${c.id}/login`, body);
      onChange();
      if (ok) toast.success(ok); else if (r.status === 'active') toast.success('Telegram account connected');
    } catch (e) { if (ok) toast.error(errorMessage(e)); else f.refuse({ [step]: errorMessage(e) }); } finally { setSending(false); }
  };
  const signIn = async () => {
    const wrong = telegramLoginSchema.safeParse({ [step]: value }).success ? '' : step === 'code' ? 'Enter the code from Telegram (digits only)' : 'Enter the password';
    if (wrong) f.refuse({ [step]: wrong }); else await login({ [step]: value });
  };
  return (
    <form {...f.bind} className="max-w-sm space-y-3 text-sm" onSubmit={submit(signIn)} noValidate>
      {step === 'code' ? (
        <Field label="Login code" htmlFor={`tc${c.id}`} name="code" required error={f.errors.code} hint={`Telegram sent it to ${c.config.phone ?? 'the account'} (in the Telegram app, from “Telegram”).`}>
          <Input id={`tc${c.id}`} inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={value} onChange={(e) => f.set(step, e.target.value)} />
        </Field>
      ) : (
        <Field label="Two-step verification password" htmlFor={`tp${c.id}`} name="password" required error={f.errors.password} hint="This account has a cloud password. It’s used once to sign in and never stored.">
          <Input id={`tp${c.id}`} type="password" autoComplete="off" value={value} onChange={(e) => f.set(step, e.target.value)} />
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={sending}>{sending ? 'Signing in…' : 'Sign in'}</Button>
        {step === 'code' && <Button disabled={sending} onClick={() => void login({ resend: true }, 'A new code was sent')}>Send a new code</Button>}
      </div>
    </form>
  );
}

/** WhatsApp: the business account whose approved templates the Inbox can send. */
function WabaField({ c, onChange }: { c: Channel; onChange: () => void }) {
  const saved = c.config.businessAccountId ?? '';
  const f = useChannelForm({ businessAccountId: saved }, (v) => v, onChange);
  useEffect(() => f.reset({ businessAccountId: saved }), [saved]); // eslint-disable-line react-hooks/exhaustive-deps -- only when another one was saved
  const value = f.values.businessAccountId.trim();
  return (
    <form {...f.bind} onSubmit={submit(() => f.send((b) => api.patch(`/channels/${c.id}`, b), value ? 'Templates can be sent now' : 'Templates turned off', 'businessAccountId'))} noValidate>
      <Field label="WhatsApp Business Account ID" htmlFor={`waba${c.id}`} name="businessAccountId" error={f.errors.businessAccountId} hint="For sending approved templates after 24 hours. Under WhatsApp → API setup.">
        <div className="flex max-w-md items-center gap-2">
          <Input id={`waba${c.id}`} inputMode="numeric" autoComplete="off" value={f.values.businessAccountId} onChange={(e) => f.set('businessAccountId', e.target.value)} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" disabled={value === saved || f.saving}>{f.saving ? 'Checking…' : 'Save'}</Button>
        </div>
      </Field>
    </form>
  );
}
