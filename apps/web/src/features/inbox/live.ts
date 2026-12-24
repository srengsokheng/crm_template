import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Real-time Inbox updates over server-sent events (GET /api/v1/inbox/events). One connection per tab, opened by the
 * app shell; each "conversation changed" event refreshes the inbox list, that conversation and the unread badge.
 * While connected, the Inbox only polls as a safety net; if the stream drops, it falls back to frequent polling
 * (and EventSource reconnects by itself).
 */
let connected = false;
const listeners = new Set<() => void>();
const setConnected = (v: boolean) => { if (connected !== v) { connected = v; listeners.forEach((l) => l()); } };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** True while the event stream is open. */
export const useInboxLive = () => useSyncExternalStore(subscribe, () => connected, () => false);

/** Who is typing in which conversation (from "typing" events; each entry expires after a few seconds). */
const TYPING_MS = 6000;
let typing: Record<number, { name: string; side: 'customer' | 'team' } | undefined> = {};
const typingTimers = new Map<number, ReturnType<typeof setTimeout>>();
const typingListeners = new Set<() => void>();
const emitTyping = () => typingListeners.forEach((l) => l());
export function setTyping(conversationId: number, who: { name: string; side: 'customer' | 'team' } | null) {
  clearTimeout(typingTimers.get(conversationId));
  typing = { ...typing, [conversationId]: who ?? undefined };
  if (who) typingTimers.set(conversationId, setTimeout(() => setTyping(conversationId, null), TYPING_MS));
  emitTyping();
}
const subscribeTyping = (l: () => void) => { typingListeners.add(l); return () => { typingListeners.delete(l); }; };
/** "Grace is typing…" for a conversation, or undefined. */
export const useTyping = (conversationId: number) =>
  useSyncExternalStore(subscribeTyping, () => typing[conversationId], () => undefined);

/** Polling interval for inbox queries: slow while live, fast otherwise. */
export const usePollInterval = (fallbackMs: number) => (useInboxLive() ? 60_000 : fallbackMs);

export function useInboxEvents(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/v1/inbox/events');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('conversation', (e) => {
      let id: number | undefined;
      try { id = JSON.parse((e as MessageEvent<string>).data).conversationId; } catch { /* ignore malformed */ }
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['inbox-summary'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
      if (id) {
        setTyping(id, null); // a new message ends "typing…"
        qc.invalidateQueries({ queryKey: ['conversation', id] });
        // A customer's page that shows this chat in its history (features/records/Timeline.tsx).
        qc.invalidateQueries({ queryKey: ['timeline'], predicate: (query) => {
          const pages = (query.state.data as { pages?: { items: { data: { conversationId?: number } }[] }[] } | undefined)?.pages;
          return !!pages?.some((p) => p.items.some((it) => Number(it.data.conversationId) === Number(id)));
        } });
      }
    });
    es.addEventListener('typing', (e) => {
      try {
        const t = JSON.parse((e as MessageEvent<string>).data) as { conversationId: number; name: string; side: 'customer' | 'team' };
        if (t.conversationId) setTyping(t.conversationId, { name: t.name, side: t.side });
      } catch { /* ignore malformed */ }
    });
    return () => { es.close(); setConnected(false); };
  }, [enabled, qc]);
}
