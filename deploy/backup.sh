#!/usr/bin/env bash
# Backups of the CRM's database and attachments. Runs in the `backup` and `restore` services of docker-compose.prod.yml;
# how to use it: "Backups" in docs/DEPLOY.md. Tests: deploy/backup.test.sh.
#
#   backup.sh daily            make a backup every day at BACKUP_TIME (and at once when there is none yet)
#   backup.sh backup           make one now
#   backup.sh list             show the backups
#   backup.sh restore <name>   put one back; the database as it is now is kept under another name
#   backup.sh restore files    put back only attachments that are missing on the server
#   backup.sh copy             copy the newest backup to the cloud storage (after each backup, when that is set up)
#   backup.sh restore fetch    get a backup from there, for a new server
#
# A backup counts only after it was restored into a temporary database and every row compared. The folder:
#   <name>/database.dump, rows.tsv, files.txt, info.txt   one backup; the name is the time in UTC, so names sort by age
#   files/                                     attachments, shared by all backups (a stored file never changes)
#   files-deleted/<name>/                      attachments deleted in the CRM before that backup; older backups need them
set -euo pipefail
umask 077

DIR=${BACKUP_DIR:-/backups}
FILES=${FILES_DIR:-/files}
TIME=${BACKUP_TIME:-02:00}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}   # every backup for this long, then the last one of each week for KEEP_WEEKS
KEEP_WEEKS=8
SPARE_BYTES=${BACKUP_SPARE_BYTES:-300000000}  # never fill the disk: the CRM's own database is usually on it too
DB=${PGDATABASE:-crm}
CHECK_DB="${DB}_backup_check"
NAME='[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]_[0-9][0-9][0-9][0-9][0-9][0-9]'
COMPOSE='docker compose -f docker-compose.prod.yml'
export PGDATABASE=$DB PGAPPNAME=crm-backup PGCONNECT_TIMEOUT=10
# Rows are compared as text, so every session has to write them the same way.
export PGOPTIONS='-c timezone=UTC -c datestyle=ISO,MDY -c intervalstyle=postgres -c extra_float_digits=1 -c bytea_output=hex -c client_min_messages=warning -c statement_timeout=0'

log() { echo "$(date '+%F %T %Z') $*"; }
die() { echo "$*" >&2; exit 1; }
db() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
size() { numfmt --to=si --suffix=B "$1"; }
backups() { find "$DIR" -mindepth 1 -maxdepth 1 -type d -name "$NAME" -printf '%f\n' | sort; }
epoch() { date -u -d "${1:0:10} ${1:11:2}:${1:13:2}:${1:15:2}" +%s; }
info() { sed -n "s/^$2=//p" "$DIR/$1/info.txt"; }
key_id() { printf 'crm-backup:%s' "${SECRETS_KEY:-}" | sha256sum | cut -c1-12; }
# "path<TAB>size" of every file below $1, sorted. `sort` and `comm` need the same order everywhere.
listing() { if [ -d "$1" ]; then find "$1" -type f -printf '%P\t%s\n' | LC_ALL=C sort; fi; }
lock() { exec 9>"$DIR/.lock"; flock -n 9 || die 'Another backup or restore is running. Try again when it is done.'; }

# For every table: name, number of rows, and a sum over the content of all rows.
ROWS_SQL="SELECT t.table_name || E'\\t' || (xpath('/row/n/text()', x))[1]::text || E'\\t' || (xpath('/row/h/text()', x))[1]::text
  FROM information_schema.tables t, LATERAL query_to_xml(format('SELECT count(*) AS n, coalesce(sum(hashtextextended(_row::text, 0)::numeric), 0) AS h FROM %I.%I _row', t.table_schema, t.table_name), true, true, '') x
  WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' ORDER BY t.table_name COLLATE \"C\";"
# The files a database refers to: attachments and logos. Old backups are read with this too, so it asks for nothing they don't have.
KEYS_SQL='SELECT storage_key FROM attachments UNION SELECT storage_key FROM message_files WHERE storage_key IS NOT NULL
  UNION SELECT settings #>> '\''{logo,key}'\'' FROM workspaces WHERE settings #>> '\''{logo,key}'\'' IS NOT NULL'

# need_space <folder> <bytes>: stops when the disk of <folder> hasn't that much left.
need_space() {
  local free; free=$(df -B1 --output=avail "$1" | tail -1 | tr -d ' ')
  [ "$free" -ge "$2" ] || die "Not enough disk space: $(size "$free") free, $(size "$2") needed. Free some space, or keep fewer backups (BACKUP_KEEP_DAYS)."
}

# load <database> <backup folder>: restores into a new, empty database and compares every row with the original.
load() {
  db -d postgres -c "DROP DATABASE IF EXISTS \"$1\"" -c "CREATE DATABASE \"$1\" TEMPLATE template0"
  pg_restore --exit-on-error --no-owner --no-privileges -d "$1" "$2/database.dump"
  db -d "$1" -c "$ROWS_SQL" | cmp -s - "$2/rows.tsv" || die 'The restored database is not the same as the original.'
}

# ─────────────── Making a backup ───────────────

make() {
  local name=${1:?} part="${DIR:?}/.part-${1:?}" tmp db_bytes snapshot line new_bytes files=0 missing=0 files_bytes=0
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$part' '$tmp'; psql -Xq -d postgres -c 'DROP DATABASE IF EXISTS \"$CHECK_DB\"' >/dev/null 2>&1 || true" EXIT
  mkdir -p "$part" "$DIR/files"

  listing "$FILES" > "$tmp/server"; listing "$DIR/files" > "$tmp/kept"
  new_bytes=$(LC_ALL=C comm -23 "$tmp/server" "$tmp/kept" | awk -F'\t' '{ s += $2 } END { printf "%.0f", s }')
  db_bytes=$(db -c 'SELECT pg_database_size(current_database())')
  need_space "$DIR" $((db_bytes * 3 / 2 + new_bytes + SPARE_BYTES))
  if [ -d "${PGDATA:-/nowhere}" ]; then need_space "$PGDATA" $((db_bytes * 3 / 2 + SPARE_BYTES)); fi

  # The dump and the numbers it is compared with see the same moment, however busy the CRM is.
  coproc SNAP { psql -XqAt -v ON_ERROR_STOP=1 2>&1; }
  local out=${SNAP[0]} in=${SNAP[1]} pid=$SNAP_PID
  echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();' >&"$in"
  read -r -t 60 snapshot <&"$out" || die 'The database does not answer.'
  [[ $snapshot =~ ^[0-9A-F-]+$ ]] || die "$snapshot"
  pg_dump -Fc --snapshot="$snapshot" -f "$part/database.dump"
  printf '%s\n\\echo done\n' "$ROWS_SQL" >&"$in"
  while read -r line <&"$out" && [ "$line" != done ]; do printf '%s\n' "$line"; done > "$part/rows.tsv"
  [ "${line:-}" = done ] || die "$(tail -n 1 "$part/rows.tsv")"
  eval "exec $in>&-"; wait "$pid" || true

  load "$CHECK_DB" "$part"
  : > "$part/files.txt"
  if [ "${FILES_STORAGE:-disk}" != s3 ]; then
    db -d "$CHECK_DB" -c "$KEYS_SQL" | LC_ALL=C sort > "$tmp/used"
    copy_files "$name" "$tmp"
    files=$(wc -l < "$tmp/server"); missing=$(wc -l < "$tmp/missing")
    # The attachments this backup needs and has: what goes to the cloud storage with it.
    listing "$DIR/files" > "$tmp/kept"; cut -f1 "$tmp/kept" | LC_ALL=C comm -12 - "$tmp/used" > "$part/files.txt"
    files_bytes=$(awk -F'\t' 'NR == FNR { need[$1]; next } $1 in need { s += $2 } END { printf "%.0f", s }' "$part/files.txt" "$tmp/kept")
  fi

  {
    echo "made_at=$(date -u +%FT%TZ)"
    echo "database_bytes=$db_bytes"
    echo "dump_bytes=$(stat -c %s "$part/database.dump")"
    echo "sha256=$(sha256sum < "$part/database.dump" | cut -d' ' -f1)"
    echo "files=$files"
    echo "missing_files=$missing"
    echo "files_bytes=$files_bytes"
    echo "storage=${FILES_STORAGE:-disk}"
    echo "last_migration=$(db -d "$CHECK_DB" -c 'SELECT max(name) FROM _migrations')"
    echo "secrets_key_id=$(key_id)"
  } > "$part/info.txt"
  sync -f "$DIR"
  mv "$part" "$DIR/$name"
  prune
}

# Copies attachments that aren't in the backup folder yet. $tmp/used: those the database refers to; writes $tmp/missing:
# those of them that are not on the server.
copy_files() {
  local name=$1 tmp=$2 f
  listing "$FILES" > "$tmp/server"
  LC_ALL=C comm -23 "$tmp/server" "$tmp/kept" | cut -f1 > "$tmp/new"
  # A file can be deleted in the CRM while this runs, so look at the result and not at what cp says.
  (cd "$FILES" && xargs -d '\n' -r cp -p --parents -t "$DIR/files" < "$tmp/new" 2>"$tmp/cp-errors") || true
  while IFS= read -r f; do
    [ ! -e "$FILES/$f" ] || cmp -s "$FILES/$f" "$DIR/files/$f" || die "Could not copy the attachment $f: $(tail -n 1 "$tmp/cp-errors")"
  done < "$tmp/new"
  # Deleted in the CRM: older backups still need them. Files the database refers to stay, whatever happened on the server.
  listing "$DIR/files" | cut -f1 > "$tmp/kept"; cut -f1 "$tmp/server" > "$tmp/server-names"
  LC_ALL=C comm -23 "$tmp/kept" "$tmp/server-names" | LC_ALL=C comm -23 - "$tmp/used" | while IFS= read -r f; do
    mkdir -p "$DIR/files-deleted/$name/$(dirname "$f")"; mv "$DIR/files/$f" "$DIR/files-deleted/$name/$f"
  done
  # Missing on the server, unless they were deleted in the CRM since the dump.
  LC_ALL=C comm -23 "$tmp/used" "$tmp/server-names" > "$tmp/missing"
  if [ -s "$tmp/missing" ]; then
    db -c "$KEYS_SQL" | LC_ALL=C sort > "$tmp/used-now"
    LC_ALL=C comm -12 "$tmp/missing" "$tmp/used-now" > "$tmp/still"; mv "$tmp/still" "$tmp/missing"
  fi
}

# Reads names, newest first, and prints those that are too old. The newest three stay, however old they are.
too_old() {
  local now n=0 name week weeks=' ' age
  now=$(date +%s)
  while IFS= read -r name; do
    n=$((n + 1)); age=$(( (now - $(epoch "$name")) / 86400 )); week=$(date -u -d "${name:0:10}" +%G-%V)
    if [ "$n" -le 3 ] || [ "$age" -lt "$KEEP_DAYS" ] || { [ "$age" -lt $((KEEP_WEEKS * 7)) ] && [[ $weeks != *" $week "* ]]; }; then
      weeks+="$week "
    else echo "$name"; fi
  done
}

prune() {
  local name oldest
  backups | sort -r | too_old | while IFS= read -r name; do rm -rf "${DIR:?}/${name:?}"; done
  oldest=$(backups | sed -n 1p)
  if [ -d "$DIR/files-deleted" ]; then
    find "$DIR/files-deleted" -mindepth 1 -maxdepth 1 -type d -name "$NAME" -printf '%f\n' | while IFS= read -r name; do
      [[ $name > $oldest ]] || rm -rf "${DIR:?}/files-deleted/${name:?}"
    done
  fi
}

last_lines() { sed '/^$/d' "$1" | tail -n 3 | tr '\n' ' '; }

# Tells the CRM how it went (Settings → Workspace → Backups; it warns the admins). Not essential for the backup itself.
record() {
  local ok=$1 error=$2 name=$3 started=$4 dump=0 files=0 missing=0
  # Before the first upgrade to a version with this table, there is nobody to tell.
  [ "$(db -c "SELECT to_regclass('server_backups') IS NOT NULL" 2>/dev/null)" = t ] || return 0
  if [ "$ok" = true ]; then dump=$(info "$name" dump_bytes); files=$(info "$name" files); missing=$(info "$name" missing_files); fi
  db -v ok="$ok" -v error="$error" -v name="$name" -v started="$started" -v dump="$dump" -v files="$files" -v missing="$missing" -v kept="$(backups | wc -l)" <<'SQL' || log 'Could not tell the CRM about it.'
INSERT INTO server_backups (started_at, ok, error, name, dump_bytes, files, missing_files, kept)
VALUES (:'started', :'ok', nullif(left(:'error', 1000), ''), CASE WHEN :'ok'::boolean THEN :'name' END, :'dump', :'files', :'missing', :'kept');
DELETE FROM server_backups WHERE finished_at < now() - interval '180 days';
SQL
}

backup() {
  local name started errors text
  lock
  rm -rf "${DIR:?}"/.part-*   # left behind when the server stopped in the middle
  name=$(date -u +%F_%H%M%S); started=$(date -u +%FT%TZ); errors=$(mktemp)
  log "Backup $name…"
  # A process of its own: `set -e` doesn't work inside `if`.
  if bash "$0" _make "$name" 2>"$errors"; then
    rm -f "$errors"; record true '' "$name" "$started"
    log "Backup $name is ready: database $(size "$(info "$name" dump_bytes)"), attachments: $(info "$name" files). Restored once and compared."
    if [ "$(info "$name" missing_files)" != 0 ]; then log "Warning: attachments missing on the server: $(info "$name" missing_files). To put back those the backup has: $COMPOSE run --rm restore files"; fi
    # Its problems don't make this backup a failure; it is tried again every hour. It can take long, so it has a lock of
    # its own: another backup or a restore needn't wait for it.
    exec 9>&-
    if has_copy; then bash "$0" copy || true; fi
  else
    text=$(last_lines "$errors"); rm -f "$errors"
    record false "${text:-Stopped without a message}" "$name" "$started"
    log "Backup FAILED: ${text:-stopped without a message}"; return 1
  fi
}

# Succeeds when a backup should be made now: none since the last BACKUP_TIME, or the CRM or this folder doesn't have it
# (after a restore, or on a new server). After a failure it waits an hour.
due() {
  local now slot row ok last_failed newest
  now=$(date +%s); slot=$(date -d "today $TIME" +%s)
  if [ "$now" -lt "$slot" ]; then slot=$(date -d "yesterday $TIME" +%s); fi
  # Fails while the database is starting, or before the CRM has created the table.
  row=$(db -F ' ' -c "SELECT coalesce(extract(epoch FROM max(started_at) FILTER (WHERE ok))::bigint, 0),
    coalesce(extract(epoch FROM now() - max(finished_at) FILTER (WHERE NOT ok))::bigint, 999999) FROM server_backups" 2>/dev/null) || return 1
  read -r ok last_failed <<< "$row"
  newest=$(backups | tail -n 1); newest=${newest:+$(epoch "$newest")}
  if [ "${newest:-0}" -lt "$ok" ]; then ok=${newest:-0}; fi
  [ "$ok" -lt "$slot" ] && [ "$last_failed" -ge 3600 ]
}

daily() {
  trap 'exit 0' TERM INT
  if [ "${BACKUPS:-on}" = off ]; then log 'Backups are turned off (BACKUPS=off).'; sleep infinity & wait $!; fi
  date -d "today $TIME" >/dev/null 2>&1 || die "BACKUP_TIME must be a time like 02:00, not \"$TIME\"."
  [[ $KEEP_DAYS =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP_DAYS must be a number of days, not \"$KEEP_DAYS\"."
  log "Backups every day at $TIME ($(date +%Z)), kept for $KEEP_DAYS days, then one a week for $KEEP_WEEKS weeks. $(has_copy && echo "Each is copied to $BACKUP_S3_BUCKET, encrypted." || echo 'They are not copied off this server.')"
  while true; do
    # Processes of their own, so an updated script is used at once.
    if bash "$0" due; then bash "$0" backup || true
    elif bash "$0" copy_due; then bash "$0" copy || true; fi
    sleep 60 & wait $!
  done
}

# ─────────────── The copy in cloud storage (optional) ───────────────

# Any S3-compatible storage, set with BACKUP_S3_*. It gets the newest backup after it was made, and the attachments that
# backup needs (one copy for all, in files/). A backup there is complete when it has its info.txt.
has_copy() { [ -n "${BACKUP_S3_BUCKET:-}" ]; }

# Sets up "cloud:" for rclone: everything is encrypted with BACKUP_PASSPHRASE before it leaves this server.
cloud() {
  local pass=${BACKUP_PASSPHRASE:-} prefix=${BACKUP_S3_PREFIX:-crm} answer
  has_copy || die 'No cloud storage is set up (BACKUP_S3_BUCKET in .env).'
  [ "${#pass}" -ge 16 ] || die 'BACKUP_PASSPHRASE in .env must have at least 16 characters: backups hold all customer data, so they only leave this server encrypted.'
  export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=NOTICE RCLONE_FAST_LIST=true RCLONE_SIZE_ONLY=true
  export RCLONE_CONFIG_STORE_TYPE=s3 RCLONE_CONFIG_STORE_PROVIDER=Other RCLONE_CONFIG_STORE_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_STORE_ENDPOINT=${BACKUP_S3_ENDPOINT:-} RCLONE_CONFIG_STORE_REGION=${BACKUP_S3_REGION:-us-east-1}
  export RCLONE_CONFIG_STORE_ACCESS_KEY_ID=${BACKUP_S3_ACCESS_KEY_ID:-} RCLONE_CONFIG_STORE_SECRET_ACCESS_KEY=${BACKUP_S3_SECRET_ACCESS_KEY:-}
  # Names stay readable (a time, or a random id), so you can see in the storage which backups there are.
  export RCLONE_CONFIG_CLOUD_TYPE=crypt RCLONE_CONFIG_CLOUD_REMOTE="store:$BACKUP_S3_BUCKET/${prefix%/}"
  export RCLONE_CONFIG_CLOUD_FILENAME_ENCRYPTION=off RCLONE_CONFIG_CLOUD_DIRECTORY_NAME_ENCRYPTION=false
  RCLONE_CONFIG_CLOUD_PASSWORD=$(printf '%s' "$pass" | rclone obscure -); export RCLONE_CONFIG_CLOUD_PASSWORD
  # Asked once without the encryption, which hides why it doesn't work.
  answer=$(rclone lsf --max-depth 1 "store:$BACKUP_S3_BUCKET/${prefix%/}/" 2>&1 >/dev/null) && return
  case $answer in
    *'StatusCode: 403'* | *'StatusCode: 401'*) die 'The cloud storage refuses the key. Check BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY, and that the key may read and write this bucket.' ;;
    *'directory not found'* | *NoSuchBucket*) die "The cloud storage has no bucket \"$BACKUP_S3_BUCKET\". Create it there, or correct BACKUP_S3_BUCKET." ;;
    *) die "The cloud storage at ${BACKUP_S3_ENDPOINT:-AWS} cannot be reached: ${answer##*: }" ;;
  esac
}
cloud_backups() { rclone lsf -R --files-only --include "/$NAME/info.txt" cloud: | cut -d/ -f1 | LC_ALL=C sort; }

# Whether the newest backup still has to be copied. After a failure it waits an hour.
copy_due() {
  local newest; newest=$(backups | tail -n 1)
  has_copy && [ -n "$newest" ] && [ "$(cat "$DIR/.copied" 2>/dev/null)" != "$newest" ] && [ -z "$(find "$DIR/.copy-failed" -mmin -60 2>/dev/null)" ]
}

copy() {
  local name errors text=''
  exec 8>"$DIR/.copy-lock"; flock -n 8 || die 'A copy is being made already.'
  name=$(backups | tail -n 1); [ -n "$name" ] || die 'There is no backup yet.'
  errors=$(mktemp)
  log "Copying backup $name to the cloud storage…"
  if bash "$0" _copy "$name" 2>"$errors"; then
    echo "$name" > "$DIR/.copied"; rm -f "$DIR/.copy-failed"
    log "Backup $name is in the cloud storage too, encrypted."
    bash "$0" _cloud_prune || log 'Old backups in the cloud storage could not be deleted. The new one is fine.'
  else
    text=$(last_lines "$errors"); text=${text:-Stopped without a message}; touch "$DIR/.copy-failed"
    log "The copy to the cloud storage FAILED: $text"
  fi
  rm -f "$errors"
  db -v name="$name" -v error="$text" <<'SQL' 2>/dev/null || log 'Could not tell the CRM about the copy.'
UPDATE server_backups SET copied_at = CASE WHEN :'error' = '' THEN now() END, copy_error = nullif(left(:'error', 1000), '') WHERE ok AND name = :'name';
SQL
  [ -z "$text" ]
}

make_copy() {
  local name=${1:?} there
  cloud
  there=$(cloud_backups)
  if [ -n "$there" ]; then
    rclone cat "cloud:$(tail -n 1 <<< "$there")/info.txt" > /dev/null || die 'The backups in the cloud storage cannot be read. Were they made with another BACKUP_PASSPHRASE? Then use that one again, or a new folder (BACKUP_S3_PREFIX).'
  fi
  if [ -s "$DIR/$name/files.txt" ]; then
    rclone copy "$DIR/files" cloud:files --files-from-raw "$DIR/$name/files.txt"
    rclone check "$DIR/files" cloud:files --files-from-raw "$DIR/$name/files.txt" --one-way
  fi
  rclone copy "$DIR/$name" "cloud:$name" --exclude /info.txt
  rclone copy "$DIR/$name/info.txt" "cloud:$name"   # last: now it is complete
  rclone check "$DIR/$name" "cloud:$name"
  [ "$(rclone cat "cloud:$name/info.txt")" = "$(cat "$DIR/$name/info.txt")" ] || die 'What arrived in the cloud storage is not what was sent.'
}

# The same rules as on this server, but by what is there: a new, empty server doesn't push out the good backups at once.
cloud_prune() {
  local name tmp
  cloud
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  cloud_backups > "$tmp/complete"
  sort -r "$tmp/complete" | too_old > "$tmp/remove"
  # Copies that broke off have no info.txt.
  rclone lsf --dirs-only --include "/$NAME/" cloud: | tr -d / | LC_ALL=C sort | LC_ALL=C comm -23 - "$tmp/complete" >> "$tmp/remove"
  while IFS= read -r name; do rclone purge "cloud:${name:?}"; done < "$tmp/remove"
  # Attachments that no backup needs any more.
  rclone cat --include "/$NAME/files.txt" cloud: | LC_ALL=C sort -u > "$tmp/needed"
  rclone lsf -R --files-only --include '/files/**' cloud: | sed 's|^files/||' | LC_ALL=C sort | LC_ALL=C comm -23 - "$tmp/needed" > "$tmp/unneeded"
  if [ -s "$tmp/unneeded" ]; then rclone delete cloud:files --files-from-raw "$tmp/unneeded"; fi
}

# Gets a backup (the newest, or the one named) from the cloud storage into the backup folder.
fetch() {
  local name=${1:-} there part
  cloud; lock
  there=$(cloud_backups)
  [ -n "$there" ] || die 'There are no backups in the cloud storage.'
  name=${name:-$(tail -n 1 <<< "$there")}
  grep -qxF -- "$name" <<< "$there" || die "There is no backup \"$name\" in the cloud storage. There are: $(tr '\n' ' ' <<< "$there")"
  part="${DIR:?}/.part-$name"; rm -rf "${part:?}"; mkdir -p "$part" "$DIR/files"
  rclone copy "cloud:$name/info.txt" "$part" || die 'It cannot be read. BACKUP_PASSPHRASE must be the one it was made with.'
  need_space "$DIR" $(( $(sed -n 's/^dump_bytes=//p' "$part/info.txt") + $(sed -n 's/^files_bytes=//p' "$part/info.txt") + SPARE_BYTES ))
  echo "Getting backup $name…"
  rclone copy "cloud:$name" "$part"
  if [ -s "$part/files.txt" ]; then rclone copy cloud:files "$DIR/files" --files-from-raw "$part/files.txt"; fi
  rm -rf "${DIR:?}/${name:?}"; mv "$part" "$DIR/$name"
  echo "It is here now (attachments: $(wc -l < "$DIR/$name/files.txt")). Put it back: $COMPOSE run --rm restore $name"
  echo "All backups in the cloud storage (get another one with: restore fetch <name>):"; sort -r <<< "$there"
}

# ─────────────── Looking and restoring ───────────────

list() {
  local name
  if [ -z "$(backups)" ]; then echo "No backups here yet.$(! has_copy || echo " To get one from the cloud storage: $COMPOSE run --rm restore fetch")"; return; fi
  printf '%-19s %-22s %9s %12s\n' NAME MADE DATABASE ATTACHMENTS
  while IFS= read -r name; do
    printf '%-19s %-22s %9s %12s\n' "$name" "$(date -d "@$(epoch "$name")" '+%F %H:%M %Z')" "$(size "$(info "$name" dump_bytes)")" "$(info "$name" files)"
  done < <(backups | sort -r)
}

# files_back <database> <backup name or "">: attachments <database> refers to that aren't on the server.
files_back() {
  local f from d found=0 lost=0
  [ "${FILES_STORAGE:-disk}" != s3 ] || { echo 'Attachments are in S3, which this backup does not cover.'; return; }
  while IFS= read -r f; do
    from="$DIR/files"
    if [ ! -f "$from/$f" ] && [ -n "$2" ] && [ -d "$DIR/files-deleted" ]; then
      for d in "$DIR/files-deleted"/*/; do if [[ $(basename "$d") > $2 ]] && [ -f "$d$f" ]; then from=${d%/}; break; fi; done
    fi
    if [ -f "$FILES/$f" ] && { [ ! -f "$from/$f" ] || [ "$(stat -c %s "$FILES/$f")" = "$(stat -c %s "$from/$f")" ]; }; then continue; fi
    if [ -f "$from/$f" ]; then (cd "$from" && cp -p --parents -t "$FILES" "$f"); found=$((found + 1)); else lost=$((lost + 1)); fi
  done < <(db -d "$1" -c "$KEYS_SQL")
  # The CRM must own them. It runs as user 1000 (node); a volume it has never used still belongs to root.
  if [ "$(id -u)" = 0 ]; then
    if [ "$(stat -c %u "$FILES")" = 0 ]; then chown 1000:1000 "$FILES"; fi
    chown -R --reference="$FILES" "$FILES"
  fi
  echo "Attachments: $found put back$([ "$lost" = 0 ] || echo ", $lost not in the backup")."
}

restore() {
  local name=${1:-} yes=${2:-} old new="${DB}_restoring" others answer i
  if [ -z "$name" ]; then list; echo; echo "To put one back: $COMPOSE run --rm restore <name>"; return; fi
  if [ "$name" = files ]; then lock; files_back "$DB" ''; return; fi
  if [ "$name" = fetch ]; then fetch "$yes"; return; fi
  # shellcheck disable=SC2053
  [[ $name == $NAME ]] && [ -f "$DIR/$name/info.txt" ] || die "There is no backup \"$name\". See the list: $COMPOSE run --rm restore"
  lock
  others=$(db -d postgres -v db="$DB" <<< "SELECT count(*) FROM pg_stat_activity WHERE datname = :'db' AND backend_type = 'client backend' AND application_name <> 'crm-backup'")
  [ "$others" = 0 ] || die "The CRM is still running. Stop it first: $COMPOSE stop app"
  echo 'Checking the backup…'
  [ "$(sha256sum < "$DIR/$name/database.dump" | cut -d' ' -f1)" = "$(info "$name" sha256)" ] || die 'This backup is damaged (its checksum is wrong). Nothing was changed. Choose another one.'
  if [ -d "${PGDATA:-/nowhere}" ]; then need_space "$PGDATA" $(( $(info "$name" database_bytes) * 3 / 2 + SPARE_BYTES )); fi
  old="${DB}_before_$(date -u +%Y%m%d_%H%M%S)"
  echo "This puts back the CRM as it was on $(date -d "@$(epoch "$name")" '+%F %H:%M %Z'). What was entered since then won't be in it."
  echo "The database as it is now is kept as $old."
  if [ "$(info "$name" secrets_key_id)" != "$(key_id)" ]; then
    echo "Note: SECRETS_KEY in .env is not the one this backup was made with. Put the old one in .env, or connect the Telegram, Meta and WhatsApp channels again afterwards."
  fi
  if [ "$yes" != --yes ]; then read -r -p 'Type yes to go on: ' answer || true; [ "${answer:-}" = yes ] || die 'Nothing was changed.'; fi

  echo 'Restoring…'
  load "$new" "$DIR/$name"
  db -d "$new" -c ANALYZE
  # Both names change together or not at all. Tried again if the daily service is just looking whether a backup is due.
  for i in 1 2 3 4 5; do
    if db -d postgres -c "BEGIN; ALTER DATABASE \"$DB\" RENAME TO \"$old\"; ALTER DATABASE \"$new\" RENAME TO \"$DB\"; COMMIT"; then break; fi
    [ "$i" -lt 5 ] || die 'The database is still in use. Nothing was changed.'
    sleep 2
  done
  echo 'Database: restored, every row compared.'
  files_back "$DB" "$name"
  echo
  echo "Now start the CRM: $COMPOSE up -d"
  echo "When all is well, delete the old database: $COMPOSE exec db dropdb -U ${PGUSER:-crm} $old"
}

main() {
  mkdir -p "$DIR"
  case "${1:-}" in
    daily) daily ;;
    due) due ;;
    backup) backup ;;
    _make) make "$2" ;;
    copy_due) copy_due ;;
    copy) copy ;;
    _copy) make_copy "$2" ;;
    _cloud_prune) cloud_prune ;;
    list) list ;;
    restore) restore "${2:-}" "${3:-}" ;;
    *) die 'Use: backup.sh daily | backup | list | copy | restore [<name>|files|fetch [<name>]] [--yes]' ;;
  esac
}
main "$@"
exit
