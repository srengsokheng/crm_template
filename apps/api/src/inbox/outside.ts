/**
 * Replies written outside the CRM: in Meta's inbox or another app connected to the Page, in the Instagram or WhatsApp
 * Business app, or by the owner of a Telegram personal account on their phone. The platform reports them, and they are
 * stored in the conversation, so the team sees that the customer was answered, and how.
 *
 * - The platform reports the replies the CRM sent as well, sometimes before the answer that tells us their id. A report
 *   that comes in while a reply of that conversation is being sent is looked at again a little later.
 * - Only conversations the CRM already has get them: a chat somebody starts elsewhere comes in with the customer's
 *   first message, so private chats begun on a phone don't end up here.
 */
import { updateWaiting } from './waiting.ts';
import { q, q1, sql, tx, type Db } from '../db/index.ts';
import { notifyInbox } from './events.ts';
import { queueIncomingFile, type FileRef } from './files.ts';
import { preview } from './store.ts';

export interface OutsideReply {
  channelId: number;
  chatId: string;
  /** The platform's message id. */
  messageId: string;
  /** Its place in the chat (see Inbound.position). */
  position?: number;
  /** When it was sent, by the platform's clock (ISO: this travels through the jobs queue). */
  sentAt?: string;
  senderName: string;
  body: string;
  file: FileRef | null;
  /** The customer's first message may still be on its way (webhook calls overtake each other): look again once. */
  mayPrecedeChat?: boolean;
  /** How often it was put off. */
  waited?: number;
}

const WAIT_SECONDS = 20;
/** Sending one part of a reply takes at most a minute (the longest timeout, for files): after 80 s its id is known. */
const MAX_WAITS = 4;

async function lookAgainLater(db: Db, r: OutsideReply): Promise<void> {
  await q(sql`INSERT INTO jobs (type, payload, run_at)
    VALUES ('inbox.outside', ${JSON.stringify({ ...r, waited: (r.waited ?? 0) + 1 })}, now() + make_interval(secs => ${WAIT_SECONDS}))`, db);
}

/** Stores a reply written outside the CRM; also the job "inbox.outside". Returns false when it is not stored (now). */
export async function recordOutside(r: OutsideReply): Promise<boolean> {
  const waited = r.waited ?? 0;
  return tx(async (db) => {
    // A Telegram personal account is one person's, so its replies are theirs. Elsewhere nobody says who wrote it.
    const c = await q1<{ id: number; workspace_id: number; author_id: number | null }>(sql`
      SELECT cv.id, cv.workspace_id, (SELECT ms.user_id FROM memberships ms WHERE ch.kind = 'telegram_user'
          AND ms.workspace_id = ch.workspace_id AND ms.user_id::text = ch.config->>'ownerId') AS author_id
      FROM conversations cv JOIN channels ch ON ch.id = cv.channel_id
      WHERE ch.id = ${r.channelId} AND ch.status = 'active' AND cv.external_id = ${r.chatId} FOR UPDATE OF cv`, db);
    if (!c) {
      if (r.mayPrecedeChat && waited === 0) await lookAgainLater(db, r);
      return false;
    }
    // One query, so one moment: a reply of ours is either still being sent, or its id is there.
    const ours = await q1<{ known: boolean | null; sending: boolean | null }>(sql`
      SELECT bool_or(external_id = ${r.messageId} OR ${r.messageId} = ANY(platform_ids)) AS known, bool_or(status = 'pending') AS sending
      FROM messages WHERE conversation_id = ${c.id} AND direction = 'out'`, db);
    if (ours?.known) return false;
    if (ours?.sending && waited < MAX_WAITS) { await lookAgainLater(db, r); return false; }

    const m = await q1<{ id: number; position: number }>(sql`
      INSERT INTO messages (workspace_id, conversation_id, direction, external_id, sender_name, author_id, body, status, position, sent_at, outside)
      VALUES (${c.workspace_id}, ${c.id}, 'out', ${r.messageId}, ${r.senderName.slice(0, 200)}, ${c.author_id}, ${r.body}, 'sent', ${r.position ?? null},
        least(coalesce(${r.sentAt ?? null}::timestamptz, now()), now()), true)
      ON CONFLICT (conversation_id, direction, external_id) DO NOTHING RETURNING id, position`, db);
    if (!m) return false;
    const later = (await q1<{ all: number; incoming: number }>(sql`SELECT count(*)::int AS all, count(*) FILTER (WHERE direction = 'in')::int AS incoming
      FROM messages WHERE conversation_id = ${c.id} AND (position, id) > (${m.position}::bigint, ${m.id}::bigint)`, db))!;
    // What the customer wrote before it has been answered. A closed conversation stays closed: nobody is waiting.
    const left = await q1<{ unread: number }>(sql`UPDATE conversations SET unread = least(unread, ${later.incoming}::int)
        ${later.all === 0 ? sql`, last_message_at = now(), last_message_preview = ${preview(r.body)}, last_direction = 'out'` : sql``}
      WHERE id = ${c.id} RETURNING unread`, db);
    await updateWaiting(db, c.id);
    if (left!.unread === 0) {
      // Otherwise the customer's next message would not notify anyone (one unread notification per conversation).
      await q(sql`UPDATE notifications SET read_at = now() WHERE entity_type = 'conversation' AND entity_id = ${c.id} AND kind = 'message' AND read_at IS NULL`, db);
    }
    if (r.file) await queueIncomingFile(db, c.workspace_id, m.id, r.file);
    await notifyInbox(db, c.id);
    return true;
  });
}
