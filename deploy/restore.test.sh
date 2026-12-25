#!/usr/bin/env bash
# The whole way with the real docker-compose.prod.yml: start the CRM, let it make its first backup, lose data, restore,
# then restore again on a "new server", once with the backups folder and once with only the copy in cloud storage (an S3
# server started here). Uses a project, volumes and a folder of its own. From the repository's folder:
#   docker build -t acme-crm . && IMAGE=acme-crm bash deploy/restore.test.sh
set -euo pipefail
P=crmrestoretest
W=$(mktemp -d)
git ls-files -co --exclude-standard -z | xargs -0 tar -cf - 2>/dev/null | tar -xf - -C "$W"
cd "$W"
docker tag "${IMAGE:?the CRM image to test}" $P-app
cat > .env <<ENV
DOMAIN=localhost
POSTGRES_PASSWORD=$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')
SECRETS_KEY=$(head -c 32 /dev/urandom | base64)
BACKUP_PASSPHRASE=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')
BACKUP_S3_ENDPOINT=http://s3:9000
BACKUP_S3_BUCKET=bucket
BACKUP_S3_ACCESS_KEY_ID=key
BACKUP_S3_SECRET_ACCESS_KEY=secret
ENV
mkdir -p s3/bucket
cat > s3.yml <<'YML'
services:
  s3:
    image: acme-crm-backup
    init: true
    command: ["rclone", "serve", "s3", "--addr", ":9000", "--auth-key", "key,secret", "/s3"]
    volumes: ["./s3:/s3"]
YML
dc() { docker compose -p $P -f docker-compose.prod.yml -f s3.yml "$@"; }
finish() {
  local status=$?
  if [ $status != 0 ]; then echo "FAILED"; dc ps -a || true; dc logs --tail 40 app backup || true; fi
  dc --profile restore down -v --timeout 2 >/dev/null 2>&1 || true
  docker run --rm -v "${W:?}":/w --entrypoint bash postgres:16 -c 'rm -rf /w/backups /w/s3' || true   # made by root in the container
  cd /; rm -rf "${W:?}"
}
trap finish EXIT
step() { echo "── $*"; }
sql() { dc exec -T db psql -XqAt -U crm -d crm -c "$1"; }
healthy() { local i; for i in $(seq 1 60); do if dc exec -T app node -e "fetch('http://127.0.0.1:3000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then return; fi; sleep 1; done; echo 'The CRM did not start'; return 1; }
backups_ok() { sql 'SELECT count(*) FROM server_backups WHERE ok' 2>/dev/null || echo 0; }

# Runs in the app's container, as a browser would use the CRM. `make` signs up and stores a file; `check` finds both again.
crm() { dc exec -T -e MODE="$1" app node --input-type=module - <<'JS'
const B = 'http://127.0.0.1:3000/api/v1', who = { email: 'owner@example.com', password: 'correct-horse-9' };
const file = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7) % 251));
let cookie = '';
const call = async (method, path, body, headers = {}) => {
  const raw = Buffer.isBuffer(body);
  const r = await fetch(B + path, { method, headers: { 'x-requested-with': 'crm', cookie, ...(body === undefined || raw ? {} : { 'content-type': 'application/json' }), ...headers }, body: raw ? body : body && JSON.stringify(body) });
  const set = r.headers.getSetCookie().find((s) => s.startsWith('crm_session=')); if (set) cookie = set.split(';')[0];
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r;
};
const upload = async (id, name) => (await call('POST', `/attachments?entityType=contact&entityId=${id}&fileName=${name}`, file, { 'content-type': 'application/octet-stream' })).json();
if (process.env.MODE === 'make') {
  await call('POST', '/auth/signup', { workspaceName: 'Angkor Machines', name: 'Sophea', ...who });
  const { id } = await (await call('POST', '/contacts', { firstName: 'ដារ៉ា', lastName: 'Kim' })).json();
  await upload(id, 'contract.bin');
} else {
  await call('POST', '/auth/login', who);
  const [contact] = (await (await call('GET', '/contacts')).json()).data;
  if (contact?.firstName !== 'ដារ៉ា') throw new Error(`The contact is not there: ${JSON.stringify(contact)}`);
  const list = (await (await call('GET', `/attachments?entityType=contact&entityId=${contact.id}`)).json()).data;
  const got = Buffer.from(await (await call('GET', `/attachments/${list.find((f) => f.fileName === 'contract.bin').id}`)).arrayBuffer());
  if (!got.equals(file)) throw new Error('The attachment is not the same');
  await upload(contact.id, 'after.bin'); // the CRM can still write to the restored folder
  console.log(`contact and attachment are there, new files can be stored, backups: ${(await (await call('GET', '/settings/backups')).json()).status}`);
}
JS
}

step 'Starts, and makes the first backup by itself'
dc build -q backup; dc up -d s3 db app backup 2>&1 | tail -n 1; healthy; crm make
for i in $(seq 1 90); do [ "$(backups_ok)" -ge 1 ] && break; sleep 1; done
[ "$(backups_ok)" = 1 ] || { echo 'There was no automatic backup'; exit 1; }
dc logs --no-log-prefix backup | tail -n 3

step 'Backup by hand, then the data is lost'
dc exec -T backup bash /deploy/backup.sh backup
NAME=$(sql 'SELECT name FROM server_backups WHERE ok ORDER BY id DESC LIMIT 1')
sql 'DELETE FROM attachments; DELETE FROM contacts'
dc exec -T app sh -c 'rm -r "${FILES_DIR:?}"/*'

step 'Restore: not while the CRM runs, then for real'
if dc run --rm -T restore "$NAME" --yes; then echo 'It restored while the CRM was running'; exit 1; fi
dc stop --timeout 5 app 2>&1 | tail -n 1
dc run --rm -T restore "$NAME" --yes
dc up -d app 2>&1 | tail -n 1; healthy; crm check
sql "SELECT 'kept: ' || string_agg(datname, ', ') FROM pg_database WHERE datname LIKE 'crm\_before\_%'"

step 'A new server: only .env and the backups folder are left'
NAME=$(docker run --rm -v "$W/backups":/b --entrypoint sh postgres:16 -c 'ls /b | grep ^20 | sort | tail -n 1')
dc --profile restore down -v --timeout 2 2>&1 | tail -n 1
docker run --rm -v "$W/backups":/b --entrypoint chown postgres:16 -R 4321:4321 /b   # as after copying it with another user
dc up -d db 2>&1 | tail -n 1
dc run --rm -T restore "$NAME" --yes
dc up -d db app backup 2>&1 | tail -n 1; healthy; crm check

step 'A new server: only .env is left, the backup comes from the cloud storage'
dc --profile restore down -v --timeout 2 2>&1 | tail -n 1
docker run --rm -v "$W":/w --entrypoint bash postgres:16 -c 'rm -r /w/backups'
dc up -d s3 db 2>&1 | tail -n 1
dc run --rm -T restore fetch
NAME=$(docker run --rm -v "$W/backups":/b --entrypoint sh postgres:16 -c 'ls /b | grep ^20')   # only the newest
dc run --rm -T restore "$NAME" --yes
dc up -d s3 db app backup 2>&1 | tail -n 1; healthy; crm check
echo 'All good'
