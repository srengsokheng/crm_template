/** Sending Inbox replies to the platform (job "inbox.send", retried by the jobs queue). */
import { updateWaiting } from './waiting.ts';
import { pool, q, q1, sql, tx } from '../db/index.ts';
import { notifyInbox } from './events.ts';
import { files } from '../lib/files.ts';
import { openSecret } from '../lib/secrets.ts';
import { sendTelegramFile } from './files.ts';
import { positionOf, type ChannelRow } from './store.ts';
import { sendTelegram, TelegramError } from './telegram.ts';
import { isMetaKind } from '@crm/shared';
import { MetaError, refusalText, sendMeta, type TemplateRef } from './meta.ts';
import { sendTgUser, tgUserRefusal } from './telegramUser.ts';

const CAPTION_MAX = 1024; // Telegram's caption limit; longer text is sent as its own message after the file

/** Delivers one pending outgoing message. Permanent refusals (bot blocked, removed from the group) fail at once. */
export async function deliverMessage(messageId: number): Promise<void> {
  const m = await q1<{ id: number; body: string; status: string; chat_id: string; channel_id: number; conversation_id: number; platform_ref: string | null; template: TemplateRef | null }>(sql`
    SELECT m.id, m.body, m.status, c.external_id AS chat_id, c.channel_id, m.conversation_id, c.platform_ref, m.template
    FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ${messageId}`);
  if (!m || m.status !== 'pending') return;
  const ch = await q1<ChannelRow>(sql`SELECT * FROM channels WHERE id = ${m.channel_id}`);
  if (!ch || ch.status === 'disabled') return markFailed(messageId, 'The channel is disabled, so the message was not sent.');
  const file = await q1<{ file_name: string; content_type: string; storage_key: string }>(sql`
    SELECT file_name, content_type, storage_key FROM message_files WHERE message_id = ${messageId} AND status = 'stored' LIMIT 1`);
  // Meta and Telegram accounts report our own replies back to us: their ids tell them from ones written elsewhere (outside.ts).
  const noteSent = async (id: string) => { await q(sql`UPDATE messages SET platform_ids = array_append(platform_ids, ${id}) WHERE id = ${messageId}`); };
  if (isMetaKind(ch.kind)) {
    try {
      const data = file ? await files().get(file.storage_key) : null;
      if (file && !data) return markFailed(messageId, 'The file is missing from storage.');
      const sent = await sendMeta(ch, m.chat_id, m.body, file && data ? { ...file, data } : null, m.template, noteSent);
      await markSent(m, sent.id, sent.at?.getTime());
      return;
    } catch (e) {
      const why = e instanceof MetaError ? refusalText(ch.kind, e) : null;
      if (!why) throw e; // outage or rate limit: the jobs queue retries
      if (e instanceof MetaError && e.code === 190) {
        await q(sql`UPDATE channels SET status = 'error', last_error = 'Meta no longer accepts the access token. Update it with a new long-lived token.' WHERE id = ${ch.id}`);
      }
      return markFailed(messageId, why);
    }
  }
  if (ch.kind === 'telegram_user') {
    if (!m.platform_ref) return markFailed(messageId, 'Telegram can’t find this chat any more.');
    try {
      const data = file ? await files().get(file.storage_key) : null;
      if (file && !data) return markFailed(messageId, 'The file is missing from storage.');
      const id = await sendTgUser(ch, m.platform_ref, m.body, file && data ? { ...file, data } : null, noteSent);
      await markSent(m, id, positionOf(id));
      return;
    } catch (e) {
      const why = tgUserRefusal(e);
      if (!why) throw e; // flood wait or network: the jobs queue retries
      return markFailed(messageId, why);
    }
  }
  if (ch.kind !== 'telegram_bot') return markFailed(messageId, 'This channel cannot send messages.');
  try {
    let externalId: string;
    if (file) {
      const data = await files().get(file.storage_key);
      if (!data) return markFailed(messageId, 'The file is missing from storage.');
      const fits = m.body.length <= CAPTION_MAX;
      externalId = await sendTelegramFile(openSecret(ch.secret!), m.chat_id, file, data, fits ? m.body : '');
      if (!fits) externalId = await sendTelegram(ch, m.chat_id, m.body);
    } else {
      externalId = await sendTelegram(ch, m.chat_id, m.body);
    }
    await markSent(m, externalId, positionOf(externalId));
  } catch (e) {
    if (e instanceof TelegramError && (e.status === 400 || e.status === 403)) return markFailed(messageId, `Telegram refused the message: ${e.message}`);
    throw e; // network or Telegram outage: the jobs queue retries
  }
}

/**
 * A delivered reply takes its real place among the customer's messages: `position` is Telegram's message id, or the time
 * Meta took it by its own clock (see Inbound.position). So it goes after a message the customer sent while it was
 * waiting (e.g. after "Try again"), but never above one that was there when it was written. Until then, and when the
 * platform doesn't say, it stands where it was written. Replies written after it that are still waiting stay behind it.
 */
async function markSent(m: { id: number; conversation_id: number }, externalId: string, position: number | undefined): Promise<void> {
  await tx(async (db) => {
    // Should it have been taken for a reply written elsewhere (the platform reported it, and its id took very long to
    // reach us), that copy goes: two messages can't have one id, and failing here would send the reply again.
    await q(sql`SELECT 1 FROM conversations WHERE id = ${m.conversation_id} FOR UPDATE`, db);
    await q(sql`DELETE FROM messages o USING messages mine WHERE mine.id = ${m.id} AND o.conversation_id = mine.conversation_id AND o.outside
      AND (o.external_id = ${externalId} OR o.external_id = ANY(mine.platform_ids))`, db);
    await q(sql`
      WITH sent AS (
        UPDATE messages SET status = 'sent', external_id = ${externalId}, error = NULL, sent_at = now(),
          position = greatest(position, ${position ?? 0}::bigint) WHERE id = ${m.id} RETURNING id, conversation_id, position
      )
      UPDATE messages w SET position = sent.position FROM sent
      WHERE w.conversation_id = sent.conversation_id AND w.id > sent.id AND w.status = 'pending' AND w.position < sent.position`, db);
    // Comments written right after one of these replies stay right after it, unless the conversation went on in between
    // (a reply sent again much later leaves them where they were written).
    await q(sql`UPDATE conversation_comments cc SET after_position = at.position FROM messages at
      WHERE cc.conversation_id = ${m.conversation_id} AND cc.after_id >= ${m.id} AND at.id = cc.after_id AND at.position > cc.after_position
        AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.conversation_id = cc.conversation_id AND o.id > cc.after_id
          AND (o.position, o.id) > (cc.after_position, cc.after_id) AND (o.position, o.id) < (at.position, at.id))`, db);
  });
  await notifyInbox(pool, m.conversation_id);
}

export async function markFailed(messageId: number, error: string): Promise<void> {
  const r = await q1<{ conversation_id: number }>(sql`UPDATE messages SET status = 'failed', error = ${error} WHERE id = ${messageId} AND status = 'pending' RETURNING conversation_id`);
  if (!r) return;
  await updateWaiting(pool, r.conversation_id); // the customer still waits
  await notifyInbox(pool, r.conversation_id);
}
