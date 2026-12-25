#!/usr/bin/env bash
# Tests deploy/smoke.sh with the real docker-compose.prod.yml, HTTPS included: a new install passes, and each thing that is
# broken afterwards is noticed. Uses a project, volumes and a folder of its own, and the ports 80 and 443.
#   docker build -t acme-crm . && IMAGE=acme-crm bash deploy/smoke.test.sh
set -euo pipefail
export COMPOSE_PROJECT_NAME=crmsmoketest
W=$(mktemp -d)
git ls-files -co --exclude-standard -z | xargs -0 tar -cf - 2>/dev/null | tar -xf - -C "$W"
cd "$W"
docker tag "${IMAGE:?the CRM image to test}" $COMPOSE_PROJECT_NAME-app
printf 'DOMAIN=localhost\nPOSTGRES_PASSWORD=%s\nSECRETS_KEY=%s\n' "$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')" "$(head -c 32 /dev/urandom | base64)" >.env
chmod 600 .env
dc() { docker compose -f docker-compose.prod.yml "$@"; }
quiet() { "$@" >"$W/quiet" 2>&1 || { cat "$W/quiet"; return 1; }; }
finish() {
  local status=$?
  if [ $status != 0 ]; then echo FAILED; dc ps -a || true; dc logs --tail 30 app caddy backup || true; fi
  docker rm -f $COMPOSE_PROJECT_NAME-other >/dev/null 2>&1 || true
  dc --profile restore down -v --timeout 2 >/dev/null 2>&1 || true
  docker run --rm -v "${W:?}":/w --entrypoint rm postgres:16 -rf /w/backups || true   # made by root in the container
  cd /; rm -rf "${W:?}"
}
trap finish EXIT
sql() { dc exec -T db psql -XqAt -U crm -d crm -c "$1"; }
# expect <exit code> <text that must be in the answer> …
expect() {
  local want=$1 got=0 t; shift
  bash deploy/smoke.sh ${AT:-} >"$W/said" 2>&1 || got=$?
  for t in "$@"; do grep -qF -- "$t" "$W/said" || { cat "$W/said"; echo "It should have said: $t"; return 1; }; done
  [ $got = "$want" ] || { cat "$W/said"; echo "Exit code $got instead of $want"; return 1; }
}
step() { echo "── $*"; }

step 'A new install works, and says what is left to do'
quiet dc build -q backup; quiet dc up -d db app backup
# Something else on a CI machine can hold the ports for a moment: say what, and wait for it.
for i in $(seq 1 30); do
  if dc up -d caddy >"$W/quiet" 2>&1; then break; fi
  if ! grep -qE 'address already in use|port is already allocated' "$W/quiet" || [ "$i" = 30 ]; then cat "$W/quiet"; exit 1; fi
  echo "Port 80 or 443 is taken, waiting:"; { sudo -n ss -Htanp '( sport = :80 or sport = :443 )' || ss -Htan '( sport = :80 or sport = :443 )'; } 2>/dev/null || true
  dc rm -sf caddy >/dev/null 2>&1   # started again, some versions of Docker leave it without ports
  sleep 2
done
for _ in $(seq 1 60); do dc cp caddy:/data/caddy/pki/authorities/local/root.crt "$W/ca.crt" >/dev/null 2>&1 && break; sleep 1; done
export CURL_CA_BUNDLE=$W/ca.crt   # for “localhost” Caddy makes its own certificate
expect 0 'It works' 'its database and background work run' 'The pages open' 'The security headers are there' 'Nothing is shown without signing in' \
  'http:// leads to https://' 'All four parts run' 'Only the web server can be reached' 'The version in this folder runs' 'Database up to date' \
  'Background work runs' 'Attachments can be stored' 'Nobody has signed up yet' 'Email is not set up'
cat "$W/said"

step 'After signing up; the session cookie only travels encrypted'
BODY='{"workspaceName":"Angkor","name":"Sophea","email":"owner@example.com","password":"correct-horse-9"}'
curl -fsS -D "$W/h" -o /dev/null -H 'content-type: application/json' -H 'x-requested-with: crm' -d "$BODY" https://localhost/api/v1/auth/signup
grep -i '^set-cookie: crm_session=' "$W/h" | grep -i httponly | grep -qi secure
for _ in $(seq 1 90); do [ "$(sql 'SELECT count(*) FROM server_backups WHERE ok')" -ge 1 ] && break; sleep 1; done
expect 0 'Sign-up is closed' 'checked by restoring it' 'Backups are only on this server'
AT=https://localhost expect 0 'can only be reached through HTTPS' 'Run it on the server too'

export SMOKE_WAIT=4
step 'It notices: a readable .env, code that was not built, a database from a newer version, a failed backup'
chmod 644 .env; echo '// newer' >>apps/api/src/server.ts
sql "INSERT INTO _migrations (name) VALUES ('9999_future.sql'); INSERT INTO server_backups (started_at, finished_at, ok, error) VALUES (now(), now() + interval '1 second', false, 'No space left')"
expect 1 'chmod 600 .env' 'up -d --build' 'changed by a newer version (9999_future.sql)' 'The last backup failed. No space left'
chmod 600 .env; sed -i '$d' apps/api/src/server.ts
sql "DELETE FROM _migrations WHERE name = '9999_future.sql'; DELETE FROM server_backups WHERE NOT ok"
expect 0 'It works'

step 'It notices: a port open past HTTPS, a CRM that stopped, a web server that stopped'
printf 'services:\n  app:\n    ports: ["3000:3000"]\n' >open.yml
quiet docker compose -f docker-compose.prod.yml -f open.yml up -d --no-deps app
SMOKE_WAIT=60 expect 1 'Reachable past the web server: app'
AT=https://localhost expect 1 'Port 3000 is open to the internet'
quiet dc stop --timeout 5 app
expect 1 'the CRM behind it does not' '“app” does not run (exited)'
quiet dc stop --timeout 5 caddy
expect 1 "The CRM can't be reached: nothing answers there" '“caddy” does not run (exited)'
docker run -d --rm --name $COMPOSE_PROJECT_NAME-other -p 443:443 --entrypoint sleep postgres:16 300 >/dev/null
if dc up -d --force-recreate --no-deps caddy >"$W/quiet" 2>&1; then echo 'The port should have been taken'; exit 1; fi
expect 1 'Does another web server (nginx, Apache) use port 80 or 443?'
docker rm -f $COMPOSE_PROJECT_NAME-other >/dev/null
printf 'services:\n  caddy:\n    ports: !reset []\n' >closed.yml
quiet docker compose -f docker-compose.prod.yml -f closed.yml up -d --force-recreate --no-deps caddy
expect 1 "“caddy” runs, but Docker didn't open port 80 for it"
if (cd "$W" && mv .env env && AT='' bash deploy/smoke.sh >"$W/said"); then echo 'Without .env it should stop'; exit 1; fi
grep -q 'There is no .env here' "$W/said"; mv env .env
echo 'All good'
