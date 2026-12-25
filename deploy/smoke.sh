#!/usr/bin/env bash
# Is the CRM all right after a deployment? It only looks and changes nothing, so it can run at any time.
#   On the server, in the CRM's folder, everything:                     bash deploy/smoke.sh
#   From any other computer, what can be seen from the internet:        bash deploy/smoke.sh https://crm.example.com
# The exit code is 1 when something is broken. See "Check after a deployment" in docs/DEPLOY.md.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
WAIT=${SMOKE_WAIT:-90}   # seconds a CRM that is just starting gets
T=$(mktemp -d); trap 'rm -rf "${T:?}"' EXIT
BAD=0; WARN=0
ok() { echo "  ✔ $*"; }
warn() { echo "  ! $*"; WARN=$((WARN + 1)); }
bad() { echo "  ✘ $*"; BAD=$((BAD + 1)); }
finish() {
  echo
  if [ $BAD != 0 ]; then echo "$BAD broken, $WARN to look at"; exit 1; fi
  if [ $WARN != 0 ]; then echo "It works. $WARN to look at (marked !)"; else echo "Everything works"; fi
  exit 0
}
setting() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d "\r\"'"; }

if [ $# -gt 0 ]; then
  URL=${1%/}; HERE=
  case $URL in https://*) ;; *) echo "Give the CRM's address, e.g. https://crm.example.com"; exit 2 ;; esac
else
  [ -f .env ] || { echo "There is no .env here. On another computer, give the CRM's address: bash deploy/smoke.sh https://crm.example.com"; exit 2; }
  DOMAIN=$(setting DOMAIN); [ -n "$DOMAIN" ] || { echo 'DOMAIN is not set in .env'; exit 2; }
  URL=https://$DOMAIN; HERE=1
fi
NAME=${URL#https://}; NAME=${NAME%%/*}; HOST=${NAME%%:*}
# get <address> [curl options]: the status in $CODE (000: no answer, the reason in $WHY), the rest in $T/head and $T/body.
get() {
  local a=$1 status; shift; : >"$T/head"; : >"$T/body"
  CODE=$(curl -sS -m 15 -o "$T/body" -D "$T/head" -w '%{http_code}' "$@" "$a" 2>"$T/error"); status=$?
  case $status in
    0) WHY= ;;
    6) WHY="the name $HOST is not known. Does its DNS record exist?" ;;
    7) WHY="nothing answers there. Is the firewall open, and does “caddy” run?" ;;
    28) WHY='no answer in time. Is the firewall open?' ;;
    35 | 51 | 60) WHY="the HTTPS certificate is not right ($(head -n 1 "$T/error")). “caddy” gets one by itself when the DNS record points here and ports 80 and 443 are open" ;;
    *) WHY=$(head -n 1 "$T/error") ;;
  esac
}
header() { tr -d '\r' <"$T/head" | grep -i "^$1:" | tail -n 1 | cut -d: -f2- | sed 's/^ *//'; }

echo "$URL, as seen from here"
END=$((SECONDS + WAIT))
while :; do
  get "$URL/api/v1/health"
  { [ "$CODE" = 200 ] || [ $SECONDS -ge $END ]; } && break
  sleep 3
done
if [ "$CODE" = 200 ] && grep -q '"ok":true' "$T/body"; then ok 'The CRM answers over HTTPS, its database and background work run'
elif [ "$CODE" = 000 ]; then bad "The CRM can't be reached: $WHY"
elif [ "$CODE" = 502 ]; then bad '“caddy” answers but the CRM behind it does not (see the log of “app”)'
elif [ "$CODE" = 503 ]; then bad "The CRM answers, but not everything behind it works: $(cat "$T/body")"
else bad "The address for the health check answers $CODE. Is this the CRM?"; fi

if [ "$CODE" != 000 ]; then
  get "$URL/"
  SCRIPT=$(grep -oE '/assets/[A-Za-z0-9_.-]+\.js' "$T/body" | head -n 1)
  if [ "$CODE" = 200 ] && [ -n "$SCRIPT" ]; then
    MISSING=; for h in strict-transport-security content-security-policy x-content-type-options; do [ -n "$(header $h)" ] || MISSING="$MISSING $h"; done
    get "$URL$SCRIPT"
    if [ "$CODE" = 200 ] && header content-type | grep -q javascript; then ok 'The pages open'; else bad "The start page asks for $SCRIPT, which answers $CODE"; fi
    if [ -z "$MISSING" ]; then ok 'The security headers are there'; else bad "Security headers are missing:$MISSING. Does something in front of the CRM remove them?"; fi
  else bad "The start page answers $CODE without the web app"; fi

  get "$URL/api/v1/contacts"
  if [ "$CODE" = 401 ]; then ok 'Nothing is shown without signing in'; else bad "The customer list answers $CODE to a stranger; it must be 401"; fi

  get "http://$HOST/"
  if [ "${CODE:0:1}" = 3 ] && header location | grep -q "^https://"; then ok 'http:// leads to https://'; else warn "http://$HOST doesn't lead to https:// ($CODE)${WHY:+: $WHY}"; fi

  if command -v openssl >/dev/null; then
    openssl s_client -connect "$HOST:$([ "$NAME" = "$HOST" ] && echo 443 || echo "${NAME##*:}")" -servername "$HOST" </dev/null 2>/dev/null | openssl x509 -out "$T/cert" 2>/dev/null
    UNTIL=$(openssl x509 -in "$T/cert" -noout -enddate 2>/dev/null | cut -d= -f2)
    if [ -z "$UNTIL" ]; then warn 'The certificate could not be read'
    elif openssl x509 -in "$T/cert" -noout -issuer | grep -q 'Caddy Local Authority'; then warn 'The certificate is one for tests; browsers will warn about it'
    elif openssl x509 -in "$T/cert" -noout -checkend $((7 * 86400)) >/dev/null; then ok "The certificate is good until $UNTIL"
    else warn "The certificate ends on $UNTIL and was not renewed. The log of “caddy” says why"; fi
  fi
fi

if [ -z "$HERE" ]; then
  get "http://$HOST:3000/api/v1/health" -m 5
  if [ "$CODE" = 000 ]; then ok 'The CRM can only be reached through HTTPS'; else bad 'Port 3000 is open to the internet: passwords could travel without encryption'; fi
  echo; echo 'Run it on the server too: there it also looks at the backups, the disk and the settings.'
  finish
fi

echo; echo 'On this server'
dc() { docker compose -f docker-compose.prod.yml "$@"; }
if ! docker info >/dev/null 2>&1; then bad 'Docker does not answer. May this user use it?'; finish; fi
RUNNING=1
for s in db app caddy backup; do
  id=$(dc ps -aq "$s" 2>/dev/null | head -n 1)
  state=$([ -n "$id" ] && docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$id" 2>/dev/null || echo 'missing 0')
  if [ "$s ${state% *}" = 'caddy created' ]; then bad '“caddy” could not start. Does another web server (nginx, Apache) use port 80 or 443? See: sudo ss -ltnp. Once they are free: docker compose -f docker-compose.prod.yml up -d --force-recreate caddy'; RUNNING=
  elif [ "${state% *}" != running ]; then bad "“$s” does not run (${state% *}). Its log: docker compose -f docker-compose.prod.yml logs --tail 50 $s"; RUNNING=
  elif [ "${state#* }" -gt 2 ]; then warn "“$s” had to be started again ${state#* } times. Its log says why"; fi
done
[ -n "$RUNNING" ] && ok 'All four parts run'
# Some versions of Docker start it without its ports after a first try that found them taken.
if [ -n "$(dc ps -q --status running caddy 2>/dev/null)" ]; then for p in 80 443; do
  at=$(dc port caddy $p 2>/dev/null); case $at in '' | :0 | *:0) bad "“caddy” runs, but Docker didn't open port $p for it. Start it anew: docker compose -f docker-compose.prod.yml up -d --force-recreate caddy"; break ;; esac
done; fi
OPEN=; for p in 'app 3000' 'db 5432'; do
  # shellcheck disable=SC2086
  at=$(dc port $p 2>/dev/null); case $at in '' | :0 | *:0) ;; *) OPEN="$OPEN ${p% *} ($at)" ;; esac
done
if [ -z "$OPEN" ]; then ok 'Only the web server can be reached from outside'; else bad "Reachable past the web server:$OPEN. Remove its “ports” from docker-compose.prod.yml"; fi

# After "git pull" without "--build" the old version keeps running.
sources() { find apps/api/src packages/shared/src -type f | LC_ALL=C sort | xargs sha256sum | sha256sum; }
if [ "$(sources)" = "$(dc exec -T app bash -c "$(declare -f sources); sources" 2>/dev/null)" ]; then ok "The version in this folder runs$(git log -1 --format=' (%h, %cs)' 2>/dev/null)"
elif [ -n "$RUNNING" ]; then bad 'Another version runs than the one in this folder: docker compose -f docker-compose.prod.yml up -d --build'; fi

if dc exec -T app node apps/api/src/checkServer.ts >"$T/inside" 2>"$T/error"; then
  while IFS=$'\t' read -r level text; do case $level in ok | warn | bad) "$level" "$text" ;; esac; done <"$T/inside"
else bad "The CRM could not check itself: $(tail -n 1 "$T/error")"; fi
case $(stat -c %a .env 2>/dev/null) in *00 | '') ;; *) warn 'Others on this server can read .env, with all its passwords: chmod 600 .env' ;; esac

cat <<TXT

What only you can check:
  · sign in, open a deal and a chat
  · Settings → Workspace → Send a test email to me
  · send a message to each of your channels, answer it in the Inbox
TXT
finish
