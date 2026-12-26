-- A private address that calendar apps (Google, Outlook, Apple) read: one per person and workspace.
CREATE TABLE calendar_links (
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  token_sealed text NOT NULL,                  -- encrypted (SECRETS_KEY), to show the address again
  tasks        boolean NOT NULL DEFAULT false, -- also tasks, emails and deadlines, not only meetings and calls
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz,                    -- when an app last read it
  PRIMARY KEY (workspace_id, user_id)
);
