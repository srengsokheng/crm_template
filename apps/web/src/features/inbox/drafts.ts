import { useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

type What = 'reply' | 'comment';
/** Drafts live in the query cache: they stay while the app is open and are gone when somebody signs out. */
const keyOf = (conversationId: number, what: What) => ['inbox-draft', conversationId, what];

export interface ReplyDraft { body: string; file: File | null }
export interface CommentDraft { body: string; asked: { id: number; name: string }[] }
export const NO_REPLY: ReplyDraft = { body: '', file: null };
export const NO_COMMENT: CommentDraft = { body: '', asked: [] };

/** What was written in a chat but not sent, kept while other chats are open. `change` also works after the chat was left. */
export function useDraft<T extends object>(conversationId: number, what: What, empty: T): [T, (change: (before: T) => Partial<T>) => void] {
  const qc = useQueryClient();
  const key = keyOf(conversationId, what);
  const [draft, setDraft] = useState<T>(() => qc.getQueryData<T>(key) ?? empty);
  return [draft, (change) => {
    const before = qc.getQueryData<T>(key) ?? empty;
    const next = { ...before, ...change(before) };
    qc.setQueryData<T>(key, next);
    setDraft(next);
  }];
}

/** What is left of a draft once `sent` is on its way: what was typed after it. */
export const rest = (now: string, sent: string) => (now.trimStart().startsWith(sent) ? now.trimStart().slice(sent.length).trimStart() : now);

/** For the list: the start of what somebody still wants to send in this chat. */
export function draftOf(qc: QueryClient, conversationId: number): string {
  const reply = qc.getQueryData<ReplyDraft>(keyOf(conversationId, 'reply')), comment = qc.getQueryData<CommentDraft>(keyOf(conversationId, 'comment'));
  return reply?.body.trim() || (reply?.file ? reply.file.name : '') || comment?.body.trim() || '';
}
