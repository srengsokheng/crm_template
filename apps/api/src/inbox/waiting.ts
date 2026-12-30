/**
 * Which customers still wait for an answer. `conversations.waiting_since` is worked out again from the messages after
 * everything that can change it, so replies that arrive late, fail or were written in another app count correctly.
 *
 * Answered = a reply of a person, unless it failed: written here when the customer's message was already there (its id
 * tells; delivery can move a reply behind messages nobody had seen), or written elsewhere and standing after it there.
 * What the CRM sends by itself (`messages.automatic`: broadcasts, reminders, booking notices) answers nobody. Group chats and closed
 * chats never wait, and words that only stop or start broadcasts ask for nothing.
 */
import { q, sql, type Db } from '../db/index.ts';

/** Words that stop or restart broadcasts (a message that is only this word, any case; Telegram commands too). */
export const STOP_WORDS = ['stop', '/stop', 'unsubscribe', 'ឈប់'];
export const START_WORDS = ['start', '/start', 'subscribe'];

export async function updateWaiting(db: Db, conversationId: number): Promise<void> {
  await q(sql`WITH elsewhere AS (SELECT position, id FROM messages WHERE conversation_id = ${conversationId} AND direction = 'out' AND outside
        AND status <> 'failed' ORDER BY position DESC, id DESC LIMIT 1),
      here AS (SELECT coalesce(max(id), 0) AS id FROM messages WHERE conversation_id = ${conversationId} AND direction = 'out' AND NOT outside
        AND NOT automatic AND status <> 'failed')
    UPDATE conversations cv SET waiting_since = CASE WHEN cv.status = 'open' AND cv.kind = 'direct' THEN (
      SELECT min(m.sent_at) FROM messages m WHERE m.conversation_id = cv.id AND m.direction = 'in' AND m.id > coalesce(cv.settled_id, 0)
        AND m.id > (SELECT id FROM here) AND (NOT EXISTS (SELECT 1 FROM elsewhere) OR (m.position, m.id) > (SELECT position, id FROM elsewhere))
        AND lower(rtrim(btrim(m.body), '.!។')) <> ALL (${[...STOP_WORDS, ...START_WORDS]}::text[])) END
    WHERE cv.id = ${conversationId}`, db);
}

/** Nothing written so far needs an answer (`needed`: it does after all). Call it with the conversation's row locked. */
export async function settle(db: Db, conversationId: number, needed = false): Promise<void> {
  await q(sql`UPDATE conversations SET settled_id = ${needed ? null : sql`(SELECT max(id) FROM messages WHERE conversation_id = ${conversationId})`}
    WHERE id = ${conversationId}`, db);
  await updateWaiting(db, conversationId);
}
