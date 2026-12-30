-- Which customers still wait for an answer, and since when (inbox/waiting.ts). Opening a chat only takes away its
-- "unread" mark; this stays until somebody has answered, said that no answer is needed, or closed the chat.
--
-- waiting_since: when the customer wrote the first message nobody has answered; null = nobody waits.
-- settled_id: messages up to this one need no answer (closed, or "No answer needed").
ALTER TABLE conversations ADD COLUMN waiting_since timestamptz, ADD COLUMN settled_id bigint;
-- automatic: sent by the CRM itself (broadcast, invoice reminder, booking notice…). It answers nobody's question.
ALTER TABLE messages ADD COLUMN automatic boolean NOT NULL DEFAULT false;

UPDATE messages m SET automatic = true WHERE m.direction = 'out' AND NOT m.outside
  AND (m.author_id IS NULL OR EXISTS (SELECT 1 FROM broadcast_recipients b WHERE b.message_id = m.id));
UPDATE conversations cv SET settled_id = (SELECT max(m.id) FROM messages m WHERE m.conversation_id = cv.id)
  WHERE cv.status = 'closed' OR cv.last_message_at < now() - interval '30 days'; -- nobody starts with a list of last year's "Thank you"
UPDATE conversations cv SET waiting_since = (
  SELECT min(m.sent_at) FROM messages m WHERE m.conversation_id = cv.id AND m.direction = 'in'
    AND lower(rtrim(btrim(m.body), '.!។')) <> ALL ('{stop,/stop,unsubscribe,ឈប់,start,/start,subscribe}'::text[])
    AND NOT EXISTS (SELECT 1 FROM messages a WHERE a.conversation_id = cv.id AND a.direction = 'out' AND NOT a.automatic
      AND a.status <> 'failed'
      AND CASE WHEN a.outside THEN (a.position, a.id) > (m.position, m.id) ELSE a.id > m.id END))
  WHERE cv.status = 'open' AND cv.kind = 'direct' AND cv.settled_id IS NULL;

CREATE INDEX conversations_waiting ON conversations (workspace_id, waiting_since) WHERE waiting_since IS NOT NULL;
