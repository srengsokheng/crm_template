-- The encrypted copy of a backup in cloud storage (deploy/backup.sh, optional): when it was made, or why it failed.
ALTER TABLE server_backups ADD COLUMN copied_at timestamptz, ADD COLUMN copy_error text;
