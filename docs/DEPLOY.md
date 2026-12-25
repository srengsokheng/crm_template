# Deploying Acme CRM

From an empty server to the CRM on `https://your-domain`, then backups and upgrades. Every step here was run on a
test install (Docker 29, `DOMAIN=localhost`): build, start, HTTPS, sign-up rules, PDFs, backup, restore, upgrade and
back, restart. CI repeats backup and restore on every change (`deploy/backup/test.sh`).
For what the app does and how to develop it, see `HANDOFF.md`.

## What you need

- A Linux server (Ubuntu 24.04 or similar) with **2 GB RAM** or more and **Docker** with the compose plugin
  (`curl -fsSL https://get.docker.com | sh`).
- A **domain** (e.g. `crm.example.com`) whose DNS `A` record points at the server. Ports **80 and 443** open.
- An **SMTP** account for email (invitations, reminders, quotes and invoices). Without it, emails are only logged.

## First install

```bash
git clone -b main https://github.com/srengsokheng/crm_template.git && cd crm_template
cp .env.production.example .env
nano .env            # DOMAIN, POSTGRES_PASSWORD, SECRETS_KEY, SMTP_* (instructions inside)
docker compose -f docker-compose.prod.yml up -d --build
```

- `app` runs the database migrations on start, then serves the API and the web app and runs background jobs
  (reminders, emails, automation) — one process.
- `caddy` gets the HTTPS certificate for `DOMAIN` by itself (give it a minute on first start).
- Check: `curl https://your-domain/api/v1/health` → `{"ok":true}` (it also checks the database).

**Create your workspace:** open `https://your-domain/signup` and sign up — you become the admin. With the default
`SIGNUP=first`, sign-up then closes: everyone else joins by **Settings → Users & teams → Invite**. (`SIGNUP=open`
lets anyone create a workspace on your server; `closed` turns sign-up off entirely.)

Then, in the app: **Settings → Workspace** (name, currency, time zone) → **Send a test email to me** to check SMTP.

## Backups

The `backup` service makes one every day (03:00 UTC; `BACKUP_TIME`, `BACKUP_TIMEZONE`) into `./backups`, and one right
away on the first start. A backup missed while the server was off is made when it starts again. Each one holds:

- the **database**, with the number of rows per table to compare with after a restore;
- the **attachments** (stored once, not again every day). With `FILES_STORAGE=s3` they aren't included: turn on
  versioning for that bucket;
- the **`SECRETS_KEY`**, without which channel tokens can't be read.

Backups older than 14 days (`BACKUP_KEEP_DAYS`) are removed, but never the newest 14. The rest of your `.env` is not
included: keep a copy in your password manager.

**Do this on day one: a copy off the server.** Losing the server also loses `./backups`. Create a bucket at any
S3-compatible storage (Cloudflare R2, Backblaze B2, AWS…), fill in `BACKUP_S3_*` and `BACKUP_PASSPHRASE` in `.env`, and
run `docker compose -f docker-compose.prod.yml up -d`. Everything is encrypted with the passphrase before it leaves.
**Keep the passphrase in your password manager: without it the copies are useless.**

```bash
docker compose -f docker-compose.prod.yml run --rm backup now      # a backup now
docker compose -f docker-compose.prod.yml run --rm backup list     # the backups there are
docker compose -f docker-compose.prod.yml run --rm backup check    # try the newest: restores it into a throwaway database
docker compose -f docker-compose.prod.yml logs backup              # how the daily ones went
```

Run `check` once a month; it doesn't touch the live CRM.

### Restore

```bash
docker compose -f docker-compose.prod.yml stop app
docker compose -f docker-compose.prod.yml run --rm restore 2026-12-25T03-00-00Z     # a name from "list"
docker compose -f docker-compose.prod.yml start app
```

Everything entered after that backup is gone from the CRM, so make one first (`run --rm backup now`) if there is
something worth keeping. The backup goes into a new database that takes the old one's place only when it is complete;
if anything fails before that, nothing has changed. The replaced database is kept as `crm_before_<time>`. Once all is
well, remove it:

```bash
docker compose -f docker-compose.prod.yml exec db dropdb -U crm crm_before_20261225_090000
```

(Don't use `pg_restore --clean` on the live database, as this guide once said: after a newer version's migration it
fails halfway and the app no longer starts.)

### On a new server

Do the first install with the same `BACKUP_*` settings and passphrase, but don't sign up. Then:

```bash
docker compose -f docker-compose.prod.yml run --rm backup fetch    # brings the off-server copies here and lists them
```

Restore the newest one from before the loss as above. If it warns about `SECRETS_KEY`, put the key from
`backups/sets/<name>/secrets.key` into `.env`, and start the app with `up -d app` instead of `start app`.

## Upgrading

```bash
git pull origin main
docker compose -f docker-compose.prod.yml run --rm --build backup now     # note the name it prints
docker compose -f docker-compose.prod.yml up -d --build
```

Migrations run on start (they only add; none are edited after release).

**Going back** if something is wrong: put the backup from before the upgrade back, then the previous version. The order
matters: the previous version can't run on the newer database.

```bash
docker compose -f docker-compose.prod.yml stop app
docker compose -f docker-compose.prod.yml run --rm restore <name>
git checkout <previous tag or commit>
docker compose -f docker-compose.prod.yml up -d --build app
```

## Day to day

- Logs: `docker compose -f docker-compose.prod.yml logs -f app`
- Restart: `docker compose -f docker-compose.prod.yml restart app`
- Disk: the database and attachments volumes and `./backups` grow; the recycle bin is purged after 30 days.

## Optional

- **Attachments in S3** (AWS, R2, B2, MinIO): set `FILES_STORAGE=s3` and the `S3_*` variables (see `.env.example`).
- **Virus scanning** of uploads: run ClamAV and set `CLAMAV_HOST`/`CLAMAV_PORT`.
- **Video calls** behind strict firewalls: add a TURN server to `CALL_ICE_SERVERS`.
- **Telegram, Messenger, Instagram, WhatsApp**: connect them in **Settings → Channels** (needs `SECRETS_KEY` and an
  `https` `APP_URL`, which the compose file sets from `DOMAIN`). Meta needs a Meta app with the webhook URL the
  settings page shows.

## Without Docker

Node.js 26 and PostgreSQL 16 on the server:

```bash
npm ci && npm run build
NODE_ENV=production DATABASE_URL=postgres://… APP_URL=https://… SECRETS_KEY=… npm start
```

Run it under systemd (restart on failure) behind nginx or Caddy for HTTPS, and set `TRUST_PROXY=127.0.0.1` so
rate limits see real client addresses.

Backups: `deploy/backup/crm-backup` does the same without Docker. It needs PostgreSQL 16's client programs and `rclone`.
Run it every day from cron, as the user the app runs as:

```bash
PGHOST=127.0.0.1 PGUSER=crm PGPASSWORD=… PGDATABASE=crm FILES_DIR=/path/to/data/files SECRETS_KEY=… \
  BACKUP_DIR=/var/backups/crm deploy/backup/crm-backup now
```

`check` and `restore` need a database user that may create databases (`ALTER ROLE crm CREATEDB`).

## Security checklist

- [ ] `.env` is only on the server (`chmod 600 .env`), never in git.
- [ ] `SIGNUP` is `first` or `closed` (default `first`).
- [ ] The app's port 3000 is not published; only Caddy (80/443) is.
- [ ] `backup list` shows a backup from today, and `backup check` says it is good.
- [ ] Backups are copied off the server (`BACKUP_S3_*`), and `BACKUP_PASSPHRASE` is saved somewhere else.
- [ ] `SECRETS_KEY` is saved somewhere other than the server.
