-- Comments between colleagues inside an Inbox conversation. Customers never see them, so they are not messages: nothing
-- that reads or sends messages (the website chat, the channels, broadcasts, reports) can pick one up by mistake.
--
-- after_position, after_id: the message a comment was written after, as (position, id) of messages (see migration 0046):
--   its place in the thread; 0, 0 when there was none. Values, not a reference: the comment stays where it was written
--   when that message is deleted, or moves because it was sent again later.
-- notified_ids: the colleagues the author asked to look at it.
CREATE TABLE conversation_comments (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id bigint NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_id       bigint REFERENCES users(id) ON DELETE SET NULL,
  body            text NOT NULL CHECK (length(trim(body)) > 0),
  notified_ids    bigint[] NOT NULL DEFAULT '{}',
  after_position  bigint NOT NULL,
  after_id        bigint NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX conversation_comments_thread ON conversation_comments (conversation_id, after_position, after_id, id) WHERE deleted_at IS NULL;
