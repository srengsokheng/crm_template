import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router';
import { LeaveGuard } from './unsaved.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Bell, BellOff, BellRing, Building2, CheckSquare, Handshake, Home, LogOut, Menu as MenuIcon, Moon, Package, Plus, Search, Settings, Sun, Users, Zap, Monitor, X, Mail, FileText, MessageCircle, UserCog, Video, Megaphone, CalendarDays } from 'lucide-react';
import { toast } from 'sonner';
import { startCall } from '../features/calls/CallPages.tsx';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { focusMain } from '../lib/focus.ts';
import { relative } from '../lib/format.ts';
import { useCan, useMe } from '../lib/hooks.ts';
import { latinKey, runShortcut, useShortcut } from '../lib/shortcuts.ts';
import { Avatar, Button, ErrorState, IconButton, Spinner } from '../components/ui/primitives.tsx';
import { Menu, Popover } from '../components/ui/overlays.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { CreateProvider, useCreate } from './create.tsx';
import { applyTheme, getTheme, type Theme } from './theme.ts';
import { useInboxEvents, usePollInterval } from '../features/inbox/live.ts';
import { FeedList, useFeed } from '../components/ui/FeedList.tsx';

interface NavItem { to: string; label: string; icon: ReactNode; badge?: number; show?: boolean }

function useNav(): NavItem[] {
  const { data: me } = useMe();
  const can = useCan();
  const inboxPoll = usePollInterval(30_000);
  const counts = useQuery({ queryKey: ['activity-counts'], queryFn: () => api.get<{ overdue: number; today: number }>('/activities/counts'), refetchInterval: 60_000 });
  const inbox = useQuery({ queryKey: ['inbox-summary'], queryFn: () => api.get<{ unread: number; canView: boolean }>('/inbox/summary'), refetchInterval: inboxPoll, enabled: can('conversation', 'view') });
  return [
    { to: '/', label: 'Home', icon: <Home className="size-[18px]" /> },
    { to: '/inbox', label: 'Inbox', icon: <MessageCircle className="size-[18px]" />, badge: inbox.data?.unread, show: can('conversation', 'view') },
    { to: '/broadcasts', label: 'Broadcasts', icon: <Megaphone className="size-[18px]" />, show: !!me?.role.isAdmin },
    { to: '/activities', label: 'Activities', icon: <CheckSquare className="size-[18px]" />, badge: counts.data?.overdue },
    { to: '/calendar', label: 'Calendar', icon: <CalendarDays className="size-[18px]" /> },
    { to: '/leads', label: 'Leads', icon: <Zap className="size-[18px]" />, show: !!me?.workspace.useLeads && can('lead', 'view') },
    { to: '/deals', label: 'Deals', icon: <Handshake className="size-[18px]" />, show: can('deal', 'view') },
    { to: '/contacts', label: 'Contacts', icon: <Users className="size-[18px]" />, show: can('contact', 'view') },
    { to: '/companies', label: 'Companies', icon: <Building2 className="size-[18px]" />, show: can('company', 'view') },
    { to: '/products', label: 'Products', icon: <Package className="size-[18px]" />, show: can('product', 'view') },
    { to: '/documents', label: 'Invoices', icon: <FileText className="size-[18px]" />, show: can('deal', 'view') },
    { to: '/reports', label: 'Reports', icon: <BarChart3 className="size-[18px]" /> },
  ].filter((i) => i.show !== false);
}

function SideLink({ item, compact }: { item: NavItem; compact?: boolean }) {
  return (
    <NavLink to={item.to} end={item.to === '/'}
      className={({ isActive }) => cn('group flex items-center rounded-md font-medium transition-colors',
        compact ? 'flex-col justify-center gap-0.5 py-1.5 text-[11px]' : 'gap-3 px-2.5 py-2 text-[13px]',
        isActive ? 'bg-brand-50 text-brand-700 dark:bg-brand-600/20 dark:text-brand-100' : 'text-muted hover:bg-[var(--surface-2)] hover:text-[var(--text)]')}>
      <span className="relative">
        {item.icon}
        {compact && !!item.badge && <span className="absolute -right-1.5 -top-1.5 size-2 rounded-full bg-rose-500" />}
      </span>
      <span className={compact ? 'max-w-full truncate' : 'flex-1'}>{item.label}</span>
      {!compact && !!item.badge && <span className="rounded-full bg-rose-500 px-1.5 text-[11px] font-semibold text-white">{item.badge}</span>}
    </NavLink>
  );
}

function Sidebar({ items, onSearch }: { items: NavItem[]; onSearch: () => void }) {
  const { data: me } = useMe();
  return (
    <aside className="sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-base surface md:flex md:w-20 lg:w-60" aria-label="Main navigation">
      <div className="flex h-14 items-center gap-2 px-4 max-lg:justify-center max-lg:px-0">
        <img src="/favicon.svg" alt="" className="size-7" />
        <span className="truncate text-[15px] font-semibold max-lg:hidden">{me?.workspace.name ?? 'Acme CRM'}</span>
      </div>
      <div className="px-3 pb-2 max-lg:px-2">
        <button type="button" onClick={onSearch} className="flex h-9 w-full items-center gap-2 rounded-md border border-base px-2.5 text-[13px] text-muted hover:bg-[var(--surface-2)] max-lg:justify-center max-lg:px-0" aria-keyshortcuts="Control+K Meta+K">
          <Search className="size-4" /><span className="flex-1 text-left max-lg:sr-only">Search…</span>
          <kbd className="rounded border border-base px-1 text-[10px] max-lg:hidden">⌘K</kbd>
        </button>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 max-lg:px-1.5">
        <div className="hidden lg:block">{items.map((i) => <SideLink key={i.to} item={i} />)}</div>
        <div className="lg:hidden">{items.map((i) => <SideLink key={i.to} item={i} compact />)}</div>
      </nav>
      <div className="border-t border-base p-3 max-lg:px-1.5">
        <div className="hidden lg:block"><SideLink item={{ to: '/settings', label: 'Settings', icon: <Settings className="size-[18px]" /> }} /></div>
        <div className="lg:hidden"><SideLink compact item={{ to: '/settings', label: 'Settings', icon: <Settings className="size-[18px]" /> }} /></div>
      </div>
    </aside>
  );
}

function MobileNav({ items }: { items: NavItem[] }) {
  const [more, setMore] = useState(false);
  const loc = useLocation();
  useEffect(() => setMore(false), [loc.pathname]);
  const primary = items.filter((i) => ['/', '/deals', '/contacts', '/activities'].includes(i.to));
  const rest = [...items.filter((i) => !primary.includes(i)), { to: '/settings', label: 'Settings', icon: <Settings className="size-[18px]" /> }];
  return (
    <>
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-base surface pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Main navigation">
        {primary.map((i) => (
          <NavLink key={i.to} to={i.to} end={i.to === '/'} className={({ isActive }) => cn('relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium', isActive ? 'text-brand-600' : 'text-muted')}>
            {i.icon}{i.label}
            {!!i.badge && <span className="absolute right-[30%] top-1.5 size-2 rounded-full bg-rose-500" />}
          </NavLink>
        ))}
        <button type="button" onClick={() => setMore(true)} className="relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted"><MenuIcon className="size-[18px]" />More
          {rest.some((i) => 'badge' in i && i.badge) && <span className="absolute right-[30%] top-1.5 size-2 rounded-full bg-rose-500" aria-label="New messages" />}
        </button>
      </nav>
      {more && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-label="More navigation">
          <div className="absolute inset-0 bg-slate-950/40" onClick={() => setMore(false)} />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl surface p-4 pb-8 shadow-2xl">
            <div className="mb-2 flex items-center justify-between"><span className="text-sm font-semibold">More</span><IconButton label="Close" onClick={() => setMore(false)}><X className="size-4" /></IconButton></div>
            <div className="grid grid-cols-3 gap-2">
              {rest.map((i) => (
                <Link key={i.to} to={i.to} className="relative flex flex-col items-center gap-1 rounded-lg border border-base p-3 text-xs font-medium">{i.icon}{i.label}
                  {'badge' in i && !!i.badge && <span className="absolute right-2 top-2 rounded-full bg-rose-500 px-1.5 text-[10px] font-semibold text-white">{i.badge}</span>}
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Notifications() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const feed = useFeed<{ id: number; title: string; body: string | null; entityType: string | null; entityId: number | null; readAt: string | null; createdAt: string }>(
    ['notifications'], '/notifications', {}, { refetchInterval: 30_000, limit: 20 });
  const data = { unread: (feed.data?.pages[0] as { unread?: number } | undefined)?.unread ?? 0 };
  const markRead = async () => { await api.post('/notifications/read', {}); qc.invalidateQueries({ queryKey: ['notifications'] }); };
  const go = (n: { entityType: string | null; entityId: number | null }) => {
    if (n.entityType === 'activity') nav('/activities');
    else if (n.entityType === 'settings') nav('/settings/workspace');
    else if (n.entityType === 'account') nav('/settings/account');
    else if (n.entityType === 'channel') nav('/settings/channels');
    else if (n.entityType === 'conversation' && n.entityId) nav(`/inbox/${n.entityId}`);
    else if (n.entityType && n.entityId) nav(`/${n.entityType === 'company' ? 'companies' : n.entityType + 's'}/${n.entityId}`);
  };
  return (
    <Popover label="Notifications" align="end" className="w-[min(22rem,calc(100vw-1rem))] p-0" trigger={
      <IconButton label={`Notifications${data?.unread ? ` (${data.unread} unread)` : ''}`} className="relative">
        <Bell className="size-[18px]" />
        {!!data?.unread && <span className="absolute right-1.5 top-1.5 flex min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold text-white">{data.unread}</span>}
      </IconButton>
    }>
      <div className="flex items-center justify-between border-b border-base px-3 py-2.5">
        <span className="text-sm font-semibold">Notifications</span>
        {!!data?.unread && <button type="button" className="text-xs font-medium text-brand-600" onClick={markRead}>Mark all read</button>}
      </div>
      <div className="max-h-96 overflow-y-auto">
      <FeedList feed={feed} listClassName="" label="Notifications" skeletonRows={2} empty={<p className="px-3 py-8 text-center text-sm text-muted">You’re all caught up.</p>}>
        {(items) => items.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => go(n)} className={cn('w-full border-b border-base px-3 py-2.5 text-left hover:bg-[var(--surface-2)]', !n.readAt && 'bg-brand-50/50 dark:bg-brand-600/10')}>
              <div className="text-sm font-medium">{n.title}</div>
              {n.body && <div className="truncate text-xs text-muted">{n.body}</div>}
              <div className="mt-0.5 text-[11px] text-muted">{relative(n.createdAt)}</div>
            </button>
          </li>
        ))}
      </FeedList>
      </div>
    </Popover>
  );
}

function TopBar({ onSearch }: { onSearch: () => void }) {
  const [newOpen, setNewOpen] = useState(false);
  useShortcut('n', () => setNewOpen(true), { fallback: true });
  const { data: me } = useMe();
  const can = useCan();
  const create = useCreate();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [theme, setTheme] = useState<Theme>(getTheme());
  const logout = async () => { await api.post('/auth/logout', {}); qc.clear(); nav('/login', { replace: true }); };
  const cycleTheme = (t: Theme) => { setTheme(t); applyTheme(t); };
  const reminders = me?.preferences.emailReminders ?? true;
  const digest = me?.preferences.emailDigest ?? true;
  const toggleDigest = async () => {
    try {
      await api.patch('/auth/preferences', { emailDigest: !digest });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success(digest ? 'Daily summary turned off' : 'Daily summary turned on');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const toggleReminders = async () => {
    try {
      await api.patch('/auth/preferences', { emailReminders: !reminders });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success(reminders ? 'Reminder emails turned off' : 'Reminder emails turned on');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-base bg-[var(--bg)]/85 px-4 backdrop-blur md:px-6">
      <div className="flex items-center gap-2 md:hidden">
        <img src="/favicon.svg" alt="" className="size-7" />
      </div>
      <button type="button" onClick={onSearch} className="flex h-9 flex-1 items-center gap-2 rounded-md border border-base surface px-3 text-[13px] text-muted md:hidden" aria-label="Search…">
        <Search className="size-4" />Search
      </button>
      <div className="flex-1 max-md:hidden" />
      <Menu open={newOpen} onOpenChange={setNewOpen} trigger={<Button variant="primary" size="md" icon={<Plus className="size-4" />} aria-label="Create new"><span className="max-sm:hidden">New</span></Button>}
        items={[
          { label: 'Lead', icon: <Zap className="size-4" />, onSelect: () => create.open('lead'), hidden: !me?.workspace.useLeads || !can('lead', 'create') },
          { label: 'Deal', icon: <Handshake className="size-4" />, onSelect: () => create.open('deal'), hidden: !can('deal', 'create') },
          { label: 'Contact', icon: <Users className="size-4" />, onSelect: () => create.open('contact'), hidden: !can('contact', 'create') },
          { label: 'Company', icon: <Building2 className="size-4" />, onSelect: () => create.open('company'), hidden: !can('company', 'create') },
          { label: 'Activity', icon: <CheckSquare className="size-4" />, onSelect: () => create.open('activity'), hidden: !can('activity', 'create') },
          { label: 'Video call', icon: <Video className="size-4" />, onSelect: async () => { try { nav(`/calls/${(await startCall({})).id}`); } catch (e) { toast.error(errorMessage(e)); } } },
        ]} />
      <Notifications />
      <Menu trigger={<button type="button" className="rounded-full"><Avatar name={me?.user.name} /><span className="sr-only">Account menu</span></button>}
        items={[
          { label: <div><div className="font-medium">{me?.user.name}</div><div className="text-xs text-muted">{me?.role.name}</div></div>, onSelect: () => {}, disabled: true },
          { label: 'Your account', icon: <UserCog className="size-4" />, onSelect: () => nav('/settings/account') },
          'separator',
          { label: 'Light theme', icon: <Sun className="size-4" />, onSelect: () => cycleTheme('light'), hidden: theme === 'light' },
          { label: 'Dark theme', icon: <Moon className="size-4" />, onSelect: () => cycleTheme('dark'), hidden: theme === 'dark' },
          { label: 'System theme', icon: <Monitor className="size-4" />, onSelect: () => cycleTheme('system'), hidden: theme === 'system' },
          'separator',
          { label: reminders ? 'Turn off reminder emails' : 'Turn on reminder emails', icon: reminders ? <BellOff className="size-4" /> : <BellRing className="size-4" />, onSelect: toggleReminders },
          { label: digest ? 'Turn off daily summary email' : 'Turn on daily summary email', icon: <Mail className="size-4" />, onSelect: toggleDigest },
          'separator',
          { label: 'Sign out', icon: <LogOut className="size-4" />, onSelect: logout },
        ]} />
    </header>
  );
}

const TwoStepGate = lazy(() => import('./TwoStepGate.tsx').then((m) => ({ default: m.TwoStepGate })));

export function AppLayout() {
  const me = useMe();
  // Stays until its last page, the recovery codes, is closed: by then they don't need it any more.
  const [gate, setGate] = useState(false);
  if (me.data?.needsTwoStep && !gate) setGate(true);
  const here = useLocation();
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && latinKey(e) === 'k') { e.preventDefault(); setSearchOpen(true); } else runShortcut(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (me.isLoading) return <div className="flex min-h-dvh items-center justify-center"><Spinner /></div>;
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/login" replace state={{ from: here.pathname + here.search }} />;
  if (me.error) return <main className="p-8"><h1 className="text-center text-lg font-semibold">The CRM can’t be reached right now</h1><ErrorState message={errorMessage(me.error)} onRetry={() => me.refetch()} /></main>;
  if (gate) return <Suspense fallback={<div className="flex min-h-dvh items-center justify-center"><Spinner /></div>}><TwoStepGate onDone={() => setGate(false)} /></Suspense>;
  return (
    <CreateProvider>
      <Shell searchOpen={searchOpen} setSearchOpen={setSearchOpen} />
    </CreateProvider>
  );
}

/**
 * Another page starts at its top, and the keyboard and screen readers start at its content; "Back" returns to where the
 * page was (the browser does that). Filters, tabs and other changes on the same page move nothing.
 */
function useStartOfPage() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (type !== 'POP') window.scrollTo(0, 0);
    if (!document.activeElement?.closest('main, [role="dialog"]')) focusMain();
  }, [pathname, type]);
}

function Shell({ searchOpen, setSearchOpen }: { searchOpen: boolean; setSearchOpen: (v: boolean) => void }) {
  const onSearch = () => setSearchOpen(true);
  useShortcut('/', onSearch, { fallback: true });
  const can = useCan();
  useInboxEvents(can('conversation', 'view'));
  const items = useNav();
  useStartOfPage();
  return (
    <div className="flex min-h-dvh">
      <a href="#main" onClick={(e) => { e.preventDefault(); focusMain(); }}
        className="surface sr-only z-50 rounded-md border border-base px-4 py-2 text-sm font-medium shadow-lg focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to content</a>
      <Sidebar items={items} onSearch={onSearch} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onSearch={onSearch} />
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1600px] flex-1 px-4 pb-24 pt-5 outline-none md:px-6 md:pb-10">
          <Suspense fallback={<div className="flex justify-center py-20"><Spinner /></div>}><Outlet /></Suspense>
        </main>
      </div>
      <MobileNav items={items} />
      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} pages={items} />
      <LeaveGuard />
    </div>
  );
}
