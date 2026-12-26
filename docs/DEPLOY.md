# Deploying Acme CRM

From an empty server to the CRM on `https://your-domain`, then backups and upgrades. Every step here was run on a
test install (Docker 29, `DOMAIN=localhost`): build, start, HTTPS, sign-up rules, PDFs, backup, restore, restart.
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

## Check after a deployment

After the first install, every upgrade and every restore, on the server in the CRM's folder:

```bash
bash deploy/smoke.sh
```

It waits until the CRM has started, then looks at everything a computer can check: HTTPS and its certificate, the pages,
that strangers see nothing, that all parts run and nothing but the web server is reachable, that the version in this
folder is the one that runs, the database, background work, disk, backups and settings. `✘` is broken and says what to do,
`!` is something to look at. It only reads, so you can run it at any time. At the end it lists the few things only a
person can check (sign in, a test email, a message on each channel).

From another computer it checks what the internet sees, for example that the firewall is right:

```bash
bash deploy/smoke.sh https://your-domain
```

## Backups

**By itself:** the `backup` service makes a backup a few minutes after the first start and then every night, in
`./backups`. Each one is restored into a temporary database and every row compared with the original; only then does it
count. It keeps every backup for 14 days, then one a week for 8 weeks, and stops before the disk gets full.
**Settings → Workspace → Backups** shows how it goes. When there has been no good backup for more than a day, the
admins of the first workspace get a notification and an email, every day until it works again.

**What you must do yourself:**

1. **Keep `.env` somewhere else**, e.g. in your password manager. It is not in the backup on purpose: `SECRETS_KEY`
   opens the channel tokens (Telegram, Meta) in the database, so the two shouldn't lie together. Without it you
   have to connect the channels again, and people with two-step sign-in need a recovery code once; everything else can be
   restored. (A copy in cloud storage does need its
   `BACKUP_PASSPHRASE`, see below.)
2. **Have a copy in another place**: a broken disk or a deleted server takes the backups on it along. Set up the copy in
   cloud storage (below), or copy the `backups/` folder yourself.

### A copy in cloud storage

Any S3-compatible storage works (Cloudflare R2, Backblaze B2, Amazon S3, MinIO, …). Everything is encrypted on your
server before it leaves; the storage company can't read it. The copy is made after each backup and tried again every
hour when it fails; when the newest copy is more than a day old, the admins are warned like above.

1. Create a **private** bucket, and an access key that may only read and write this bucket.
2. Make a passphrase and **save it in your password manager. Without it nobody can open the copies, not even you:**

   ```bash
   openssl rand -hex 24
   ```

3. Fill these in in `.env`:

   ```bash
   BACKUP_PASSPHRASE=…
   BACKUP_S3_ENDPOINT=https://…
   BACKUP_S3_BUCKET=…
   BACKUP_S3_ACCESS_KEY_ID=…
   BACKUP_S3_SECRET_ACCESS_KEY=…
   ```

   `BACKUP_S3_REGION` (default `us-east-1`) is `auto` for R2 and the bucket's region for B2 and Amazon. For Amazon, leave
   the endpoint out. Use another `BACKUP_S3_PREFIX` (default `crm`) for each server that shares a bucket.

4. Start it, and look a few minutes later at Settings → Workspace → Backups, or at the log:

   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```

   ```bash
   docker compose -f docker-compose.prod.yml logs --tail 20 backup
   ```

Only the newest backup is copied each time, and attachments once. Old copies are deleted by the same rules as on the
server. Whoever breaks into the server can also delete the copies: turn on versioning or object lock for the bucket if
your storage has it.

### Copying the folder yourself

For example every morning from a computer or NAS in the office (cron; the folder belongs to root, is **not encrypted**
and holds all customer data, so keep the copy as safe as the server):

```bash
rsync -a --rsync-path="sudo rsync" you@your-server:crm_template/backups/ ./crm-backups/
```

(Without `--delete`, so that a mistake on the server doesn't empty the copy too; delete old folders there now and then.)
Or set `BACKUP_DIR` to a folder on another disk or a mounted network drive.

### Settings and daily use

| Setting in `.env` | Default | |
|---|---|---|
| `BACKUP_TIME`, `BACKUP_TIMEZONE` | `02:00`, `UTC` | e.g. `Asia/Phnom_Penh` |
| `BACKUP_KEEP_DAYS` | `14` | how long every daily backup is kept |
| `BACKUP_DIR` | `./backups` | where they go |
| `BACKUPS` | `on` | `off` if you make backups in another way; the CRM then doesn't warn |

After changing them: `docker compose -f docker-compose.prod.yml up -d`.

**One now:**

```bash
docker compose -f docker-compose.prod.yml exec backup bash /deploy/backup.sh backup
```

**What went wrong?** `docker compose -f docker-compose.prod.yml logs --tail 50 backup`. A failed backup is tried again
every hour.

Attachments in S3 (`FILES_STORAGE=s3`) are not part of the backup: turn on versioning for the bucket.

### Restoring

List the backups, stop the CRM, put one back by its name, and start the CRM:

```bash
docker compose -f docker-compose.prod.yml run --rm restore
```

```bash
docker compose -f docker-compose.prod.yml stop app
```

```bash
docker compose -f docker-compose.prod.yml run --rm restore 2026-12-25_190000
```

```bash
docker compose -f docker-compose.prod.yml up -d
```

- The backup is checked and restored next to the current database, and only takes its place when every row is right.
- **Nothing is overwritten:** the database as it was is kept as `crm_before_<date>`; the last line of the output says
  how to delete it when all is well. Attachments are only added.
- Names are the time in UTC; the list also shows your `BACKUP_TIMEZONE`.
- Only attachments got lost? `… run --rm restore files` puts back the missing ones, also while the CRM runs.

**On a new server:** do steps 1–2 of “First install” with your old `.env`, and start the database. Then either copy the
`backups` folder into `crm_template/`, or get the newest backup from the cloud storage (second command; it prints the
name). Put it back and start the CRM:

```bash
docker compose -f docker-compose.prod.yml up -d db
```

```bash
docker compose -f docker-compose.prod.yml run --rm restore fetch
```

```bash
docker compose -f docker-compose.prod.yml run --rm restore 2026-12-25_190000
```

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Try this once before you need it, on any computer with Docker (`DOMAIN=localhost`).

## Upgrading

Note the version you have, get the new one, make a backup, and only then start the new version. In this order it also
works for the first upgrade to a version that has the `backup` service.

```bash
git rev-parse --short HEAD
```

```bash
git pull origin main
```

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps backup backup
```

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

```bash
bash deploy/smoke.sh
```

The CRM is away for a short time while it restarts; do it when few people work. Migrations run on start, each one
completely or not at all; when one fails, the CRM doesn't start and the log says why. None are edited after release.

**If something goes wrong**, put back the backup you just made, and then go back to the version you noted, in this order
(there are no “down” migrations: the backup is the way back, because only it also has the data as it was):

```bash
docker compose -f docker-compose.prod.yml stop app
```

```bash
docker compose -f docker-compose.prod.yml run --rm restore <the backup's name>
```

```bash
git checkout <the version you noted>
```

```bash
docker compose -f docker-compose.prod.yml up -d --build --remove-orphans
```

What was entered since the backup is then only in the old database (`crm_before_<date>`). If no migration had run
(`logs app` says no `applied …`), the backup isn't needed: leave the second step out.

## Monitoring

**The CRM tells you itself** (notification and email, once a day while it lasts; Settings → Workspace → Server and
Backups show it any time) when background work stops or falls behind, the disk is almost full, emails don't go out, there
are many errors, or backups fail. This goes to the admins of the server's first workspace. When a channel loses its
connection (e.g. Telegram or Meta no longer accept its token), the admins of that workspace are told.

**What it can't tell you is that the whole server is down.** Let a monitoring service (UptimeRobot, Better Stack, …; the
free plans are enough) open this address every few minutes and warn you when the answer isn't 200:

```
https://your-domain/api/v1/health
```

It answers 503 with `{"ok":false,"problem":"database"}` or `"worker"` when something behind it doesn't work.

| What you are told | What to do |
|---|---|
| Background work has stopped | `docker compose -f docker-compose.prod.yml restart app`. (A step that hangs for 20 minutes makes the CRM restart by itself.) |
| Background work is behind, or many errors | look for `"level":50` in the log, see below |
| The disk is almost full | `docker system df`; `docker image prune` removes old versions of the CRM. Or fewer backups (`BACKUP_KEEP_DAYS`) |
| Emails are not going out | the message has the mail server's answer; correct `SMTP_*` in `.env`, then `up -d`. Send the failed ones again in Settings → Workspace → Email delivery |
| “…” is disconnected | Settings → Channels: connect it again or give it a new token |

**The log:** each line is one JSON object; Docker keeps the last 50 MB per service. People who see “Something went wrong”
get a code; this finds what happened:

```bash
docker compose -f docker-compose.prod.yml logs --no-log-prefix app | grep a1b2c3d4
```

Links with secrets and what people search for are left out of the log. Error lines can hold customers' data, and without
SMTP whole emails are written to it, so treat the log as confidential.

## Day to day

- Logs: `docker compose -f docker-compose.prod.yml logs -f app`
- Restart: `docker compose -f docker-compose.prod.yml restart app`
- Someone lost their phone **and** their recovery codes for two-step sign-in: an admin turns it off under **Settings → Users
  & teams**. If the admin is locked out, or the person is in more than one workspace, do it on the server, after making sure
  that it is really them who asks:
  `docker compose -f docker-compose.prod.yml exec app node apps/api/src/twoStepOff.ts person@example.com`
- Disk: the database and attachments volumes grow; the recycle bin is purged after 30 days.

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
rate limits see real client addresses. Everything else above applies.

Backups: run `deploy/backup.sh` from cron every night, as a user that may read the attachments, with the PostgreSQL
tools (`pg_dump`) of your server's version. The database user must be allowed to create databases (for the check).

```bash
PGHOST=… PGUSER=… PGPASSWORD=… PGDATABASE=crm FILES_DIR=/path/to/data/files BACKUP_DIR=/var/backups/crm bash deploy/backup.sh backup
```

For the copy in cloud storage, also set `BACKUP_PASSPHRASE` and `BACKUP_S3_*` there and in the CRM's environment, and
install [rclone](https://rclone.org/downloads/).

## Security checklist

- [ ] `.env` is only on the server (`chmod 600 .env`), never in git.
- [ ] `SIGNUP` is `first` or `closed` (default `first`).
- [ ] Admins have turned on two-step sign-in (**Settings → Your account**) and saved their recovery codes. To ask it of
      everyone: **Settings → Users & teams → Two-step sign-in → Make compulsory**. Tell people first; they need their phone.
- [ ] The app's port 3000 is not published; only Caddy (80/443) is.
- [ ] **Settings → Workspace → Backups** says “Working”, there is a copy in another place (cloud storage or your own), and a restore
      has been tried once on another computer.
- [ ] A monitoring service watches `/api/v1/health` (see “Monitoring”).
- [ ] `.env` (with `SECRETS_KEY`) is saved somewhere other than the server and the backups.
