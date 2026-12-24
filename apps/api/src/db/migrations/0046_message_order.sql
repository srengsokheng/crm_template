-- Messages are shown in the order they were sent, not the order they happened to be stored: messages that arrive almost
-- together are stored by concurrent transactions, and a delayed or retried one comes in after newer ones.
--
-- position: the message's place in its conversation; threads are sorted by (position, id). On Telegram it is the
--   platform's message id, which counts up through a chat for both sides. Channels without such a number keep one
--   position, so their messages stay in the order they were stored. (Not a time: Telegram's have whole seconds, and
--   comparing them with this server's clock could put a reply above the question it answers.)
-- sent_at: when it was sent, by the platform's clock when it says; for showing, never for sorting.
ALTER TABLE messages ADD COLUMN position bigint NOT NULL DEFAULT 0;
ALTER TABLE messages ALTER COLUMN position DROP DEFAULT;

ALTER TABLE messages ADD COLUMN sent_at timestamptz;
UPDATE messages SET sent_at = created_at;
ALTER TABLE messages ALTER COLUMN sent_at SET DEFAULT now(), ALTER COLUMN sent_at SET NOT NULL;

-- A message without a position (every reply when it is written) goes after everything already in the conversation.
CREATE FUNCTION crm_message_position() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.position IS NULL THEN
    NEW.position := coalesce((SELECT max(m.position) FROM messages m WHERE m.conversation_id = NEW.conversation_id), 0);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_position BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION crm_message_position();

-- Replaces the index on (conversation_id, id): threads are read and paged in this order.
DROP INDEX messages_conversation;
CREATE INDEX messages_conversation ON messages (conversation_id, position, id);
