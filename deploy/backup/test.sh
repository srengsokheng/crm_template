#!/usr/bin/env bash
# Tries backup and restore for real, with docker-compose.prod.yml, throwaway volumes and a throwaway S3 server.
# CI runs it. By hand: docker build -t acme-crm . && deploy/backup/test.sh
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d); export BACKUP_DIR=$tmp/backups
cat > "$tmp/.env" <<EOF
DOMAIN=localhost
POSTGRES_PASSWORD=test
SECRETS_KEY=$(head -c 32 /dev/urandom | base64)
EOF
export BACKUP_PASSPHRASE=correct-horse BACKUP_S3_ENDPOINT=http://offsite:9000 BACKUP_S3_BUCKET=bucket BACKUP_S3_ACCESS_KEY_ID=key BACKUP_S3_SECRET_ACCESS_KEY=secret
cat > "$tmp/override.yml" <<EOF
services:
  app:
    image: ${CRM_IMAGE:-acme-crm}
    build: !reset null
    env_file: !override ["$tmp/.env"]
  offsite:
    image: rclone/rclone:1.76.1
    entrypoint: ["sh", "-c", "mkdir -p /data/bucket && exec rclone serve s3 --addr :9000 --auth-key key,secret /data"]
    volumes: ["offsite:/data"]
volumes:
  offsite:
EOF
dc() { docker compose --progress quiet -p crm-backup-test --env-file "$tmp/.env" -f docker-compose.prod.yml -f "$tmp/override.yml" "$@"; }
backup() { dc run --rm -T backup "$@"; }
backup_with() { local e=$1; shift; dc run --rm -T -e "$e" backup "$@"; }
restore() { dc run --rm -T restore "$@"; }
in_backup() { dc run --rm -T --entrypoint bash backup -c "$1"; } # root in the backups folder
db() { dc exec -T db psql -U crm -d crm -Atc "$1"; }
finish() { local s=$?; [ $s = 0 ] || dc logs --tail 40 app backup; dc --profile restore down -v --remove-orphans > /dev/null 2>&1; docker run --rm -v "$tmp:/t" postgres:16 rm -rf /t/backups; rm -rf "$tmp"; exit $s; }
trap finish EXIT
step() { echo; echo "=== $*"; }
ok() { echo "  ok: $*"; }
fail() { echo "  FAILED: $*"; exit 1; }
same() { [ "$2" = "$3" ] && ok "$1" || fail "$1 (expected: $2, got: $3)"; }
says() { local what=$1 say=$2 out; shift 2; out=$("$@" 2>&1) || fail "$what: $out"; grep -q "$say" <<< "$out" && ok "$what" || fail "$what: $out"; }
refuses() { local what=$1 say=$2 out; shift 2; if out=$("$@" 2>&1); then fail "$what: it did not refuse"; fi; grep -q "$say" <<< "$out" && ok "$what" || fail "$what: $out"; }
start_app() { dc up -d --wait app > /dev/null 2>&1 || fail 'the app does not start'; }
# Everything in the database, as one checksum (without pg_dump's random \restrict lines).
data() { dc exec -T db pg_dump -U crm --no-owner "${1:-crm}" | grep -vE '^\\(un)?restrict ' | md5sum; }
# The CRM as a person uses it. Signs up once, later signs in; prints what the page would get.
crm() { dc exec -T app node --input-type=module -e "
  const call = async (method, path, body, cookie, type = 'application/json') => {
    const r = await fetch('http://127.0.0.1:3000/api/v1' + path, { method, body: type === 'application/json' && body ? JSON.stringify(body) : body, headers: { 'x-requested-with': 'crm', ...(body ? { 'content-type': type } : {}), ...(cookie ? { cookie } : {}) } });
    if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + await r.text());
    return r;
  };
  const who = { email: 'ada@example.com', password: 'password123' };
  const login = async () => (await call('POST', '/auth/login', who)).headers.get('set-cookie').split(';')[0];
  $1"; }
session="const cookie = await login(); const id = (await (await call('GET', '/contacts', null, cookie)).json()).data[0].id;
  const list = async () => (await (await call('GET', '/attachments?entityType=contact&entityId=' + id, null, cookie)).json()).data;
  const upload = (name, text) => call('POST', '/attachments?entityType=contact&entityId=' + id + '&fileName=' + name, Buffer.from(text), cookie, 'application/octet-stream');"
read_files="$session for (const f of await list()) console.log(f.fileName, await (await call('GET', '/attachments/' + f.id, null, cookie)).text());"

step 'A CRM with a contact and a file'
dc build -q backup
dc up -d --wait db offsite app > /dev/null 2>&1 || fail 'the app does not start'
crm "const cookie = (await call('POST', '/auth/signup', { ...who, name: 'Ada Admin', workspaceName: 'Test' })).headers.get('set-cookie').split(';')[0];
  await call('POST', '/contacts', { firstName: 'Grace', lastName: 'Hopper' }, cookie);"
crm "$session await upload('contract.txt', 'signed by Grace');"
same 'the file can be read' 'contract.txt signed by Grace' "$(crm "$read_files")"

step 'The daily service'
dc up -d backup > /dev/null 2>&1
for _ in $(seq 60); do log=$(dc logs backup); [[ $log = *'Off-server copy is up to date'* ]] && break; sleep 1; done
says 'it makes the first backup by itself, with an off-server copy' 'Off-server copy is up to date' dc logs backup
dc stop -t 5 backup > /dev/null 2>&1
says 'the backup can be restored' ' is good: ' backup check
refuses 'no restore while the CRM is running' 'still running' restore "$(backup list | tail -n 1 | cut -d' ' -f1)"

step 'Back to before an upgrade: a migration ran, and data and files were lost'
dc stop app > /dev/null 2>&1
says 'a backup by hand' 'Backup .* 1 attachments' backup now
name=$(backup list | tail -n 1 | cut -d' ' -f1); before=$(data)
db "CREATE TABLE new_feature (workspace_id bigint REFERENCES workspaces(id), contact_id bigint REFERENCES contacts(id));
  INSERT INTO _migrations (name) VALUES ('9999_new_feature.sql'); DELETE FROM attachments; UPDATE contacts SET first_name = 'Lost'" > /dev/null
dc run --rm -T --entrypoint bash restore -c 'rm -rf /files/*'
says 'restored' "Restored $name" restore "$name"
same 'the database is exactly as it was' "$before" "$(data)"
same 'the replaced database is kept' 1 "$(db "SELECT count(*) FROM pg_database WHERE datname LIKE 'crm\\_before\\_%'")"
start_app
same 'signing in and reading the file work' 'contract.txt signed by Grace' "$(crm "$read_files")"
crm "$session await upload('second.txt', 'more');" && ok 'new files can be added to the same folder'

step 'A new server: nothing left but the off-server copy'
dc stop app > /dev/null 2>&1; backup now > /dev/null; before=$(data); name=$(backup list | tail -n 1 | cut -d' ' -f1)
dc rm -sf app db backup > /dev/null 2>&1; docker volume rm crm-backup-test_pgdata crm-backup-test_files > /dev/null
in_backup 'rm -rf /backups/*' 2> /dev/null
same 'the off-server copy has both files' 2 "$(dc exec -T offsite sh -c 'find /data/bucket/crm/files -type f | wc -l')"
same 'and is encrypted' 0 "$(dc exec -T offsite sh -c 'grep -rlE "signed by Grace|PGDMP|workspaces" /data | wc -l')"
sed -i "s|^SECRETS_KEY=.*|SECRETS_KEY=$(head -c 32 /dev/urandom | base64)|" "$tmp/.env"
start_app # as after a first install: an empty CRM and a new SECRETS_KEY
dc stop app > /dev/null 2>&1
refuses 'not with a wrong passphrase' "can't be read" backup_with BACKUP_PASSPHRASE=wrong fetch
refuses 'not without a passphrase' 'only made encrypted' backup_with BACKUP_PASSPHRASE= fetch
says 'the backups are back' "$name" backup fetch
says 'restored, with a warning about the other SECRETS_KEY' 'WARNING: SECRETS_KEY is not the one' restore "$name"
same 'the database is exactly as it was' "$before" "$(data)"
start_app
same 'signing in and reading the files work' 'contract.txt signed by Grace second.txt more' "$(crm "$read_files" | sort | xargs)"

step 'Old backups'
in_backup "cd /backups/sets && for y in 2020 2021; do cp -r $name \$y-01-01T03-00-00Z; done; echo old > /backups/files/only-in-2020; echo only-in-2020 >> 2020-01-01T03-00-00Z/files.txt; ls | sort -r | sed -n '3,\$p' | grep -v ^202[01]- | xargs -r rm -r"
sets() { in_backup 'ls /backups/sets | cut -c1-4 | xargs; ls /backups/files | wc -l' | xargs; }
in_backup 'cd /backups/sets && ls | grep -v ^202[01]- | xargs rm -r; export BACKUP_KEEP_DAYS=3 BACKUP_S3_BUCKET=; crm-backup now' > /dev/null
same 'old ones stay while there are few newer ones' "2020 2021 $(date -u +%Y) 2" "$(sets)"
in_backup 'export BACKUP_KEEP_DAYS=1 BACKUP_S3_BUCKET=; crm-backup now' > /dev/null
same 'then they go, with the files only they had' "$(date -u +%Y) $(date -u +%Y) 1" "$(sets)"

step 'When something is wrong'
count=$(backup list | wc -l)
refuses 'no database: the backup fails' 'password authentication failed' backup_with PGPASSWORD=wrong now
same 'and leaves no half backup' "$count" "$(backup list | wc -l)"
name=$(backup list | tail -n 1 | cut -d' ' -f1)
in_backup 'mv /backups/files /backups/away; mkdir /backups/files'
refuses 'missing attachments are noticed' 'attachments are missing' backup check
in_backup "rm -r /backups/files; mv /backups/away /backups/files; echo x >> /backups/sets/$name/db.dump"
refuses 'a damaged backup is noticed' 'is damaged' backup check
same 'no throwaway databases are left' 0 "$(db "SELECT count(*) FROM pg_database WHERE datname IN ('crm_check', 'crm_restoring')")"
echo; echo 'Backup and restore work.'
