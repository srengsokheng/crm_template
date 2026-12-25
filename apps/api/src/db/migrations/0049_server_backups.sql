-- How the server's backups went. Written by deploy/backup.sh, read by the CRM to show it and to warn the admins when
-- backups fail or stop. About the whole server, so without workspace_id (see lib/backups.ts for who may see it).
CREATE TABLE server_backups (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at    timestamptz NOT NULL,
  finished_at   timestamptz NOT NULL DEFAULT now(),
  ok            boolean NOT NULL,
  error         text,
  name          text,                       -- the folder of a backup that worked
  dump_bytes    bigint NOT NULL DEFAULT 0,
  files         int NOT NULL DEFAULT 0,     -- attachments on the server
  missing_files int NOT NULL DEFAULT 0,     -- attachments the database refers to that are not on the server
  kept          int NOT NULL DEFAULT 0      -- backups there are now
);
CREATE INDEX server_backups_finished ON server_backups (finished_at DESC);
