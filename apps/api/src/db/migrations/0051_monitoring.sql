-- Monitoring of the server itself (lib/monitor.ts). Like server_backups, not about one workspace.
-- When the background worker last showed a sign of life.
CREATE TABLE server_heartbeats (
  key text PRIMARY KEY,
  at  timestamptz NOT NULL
);
-- Unexpected errors: where and when, with the code people see. What exactly happened is in the server's log; it can hold
-- customers' data, so it isn't kept here. Deleted after 30 days.
CREATE TABLE server_errors (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  place     text NOT NULL,   -- 'POST /api/v1/deals/:id' or 'worker: reminders'
  reference text NOT NULL    -- the request's id in the log
);
CREATE INDEX server_errors_at ON server_errors (at DESC);
