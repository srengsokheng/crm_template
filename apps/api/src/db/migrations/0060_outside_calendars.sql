-- Calendars a person keeps elsewhere (Google, Outlook, Apple): when they are busy there, they can't be booked here.
CREATE TABLE outside_calendars (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  host          text NOT NULL,                  -- e.g. calendar.google.com; the full address is a secret
  url_hash      text NOT NULL,                  -- the same address can't be added twice
  url_sealed    text NOT NULL,                  -- encrypted (SECRETS_KEY)
  created_at    timestamptz NOT NULL DEFAULT now(),
  checked_at    timestamptz,                    -- last try
  read_at       timestamptz,                    -- last time it worked; its busy times are kept while it doesn't
  busy          tstzmultirange NOT NULL DEFAULT '{}', -- only from when to when, never what it is about
  error         text,                           -- why the last try failed, for its owner
  failures      int NOT NULL DEFAULT 0,         -- tries that failed in a row
  skipped       int NOT NULL DEFAULT 0,         -- events with a way of repeating we can't read
  next_check_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, url_hash)
);
CREATE INDEX outside_calendars_due ON outside_calendars (next_check_at);
