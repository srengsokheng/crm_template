#!/usr/bin/env bash
# Tests of backup.sh against a real PostgreSQL, in databases and folders of its own. From the repository's folder:
#   docker build -t acme-crm-backup -f deploy/backup.Dockerfile deploy
#   docker run --rm --init --network <db's network> -e PGHOST=db -e PGUSER=crm -e PGPASSWORD=crm --tmpfs /small:size=200k \
#     -v "$PWD":/repo:ro acme-crm-backup bash /repo/deploy/backup.test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export PGDATABASE=crm_script_test
W=$(mktemp -d); export BACKUP_DIR=${W:?}/backups FILES_DIR=${W:?}/files BACKUP_SPARE_BYTES=1000000 SECRETS_KEY=one BACKUP_TIME=02:00 TZ=Asia/Phnom_Penh
unset PGDATA FILES_STORAGE BACKUP_KEEP_DAYS BACKUP_S3_BUCKET
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
script() { bash "$here/backup.sh" "$@"; }
drop_all() { sql -d postgres -c "SELECT format('DROP DATABASE %I WITH (FORCE);', datname) FROM pg_database WHERE datname LIKE 'crm\_script\_test%'" | sql -d postgres; }
trap 'drop_all; storage_off; rm -rf "${W:?}"' EXIT
n=0; failed=0
ok() { n=$((n + 1)); echo "ok   $1"; }
bad() { n=$((n + 1)); failed=$((failed + 1)); echo "FAIL $1"; printf '%s\n' "$2" | sed 's/^/       /'; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected: $3"$'\n'"got:      $2"; fi; }
# says <what> <text it must contain> <status it must end with: 0 or 1> <command…>
says() { local what=$1 text=$2 want=$3 out status=0; shift 3; out=$("$@" 2>&1 < /dev/null) || status=1
  if [ "$status" = "$want" ] && [[ $out == *"$text"* ]]; then ok "$what"; else bad "$what" "$out (status $status)"; fi; }
names() { find "$BACKUP_DIR" -maxdepth 1 -name '20*' -printf '%f\n' | sort; }
newest() { names | tail -n 1; }
is_due() { if script due; then echo due; else echo no; fi; }
last_row() { sql -c "SELECT $1 FROM server_backups ORDER BY id DESC LIMIT 1"; }
databases() { sql -d postgres -c "SELECT datname FROM pg_database WHERE datname LIKE 'crm\_script\_test%' ORDER BY 1" | tr '\n' ' '; }
attach() { mkdir -p "$FILES_DIR/$(dirname "$1")"; printf '%s' "$2" > "$FILES_DIR/$1"
  sql -c "INSERT INTO attachments (workspace_id, entity_type, entity_id, file_name, content_type, size_bytes, sha256, storage_key) VALUES ($WS, 'deal', 1, 'x', 'text/plain', 1, '', '$1')"; }
# The workspace's logo is a stored file too, but no attachment: its settings say where it is.
logo() { mkdir -p "$FILES_DIR/$(dirname "$1")"; printf '%s' "$2" > "$FILES_DIR/$1"
  sql -c "UPDATE workspaces SET settings = settings || jsonb_build_object('logo', jsonb_build_object('key', '$1')) WHERE id = $WS"; }

# A real S3 server for the copy, with its files in $W/s3.
storage_on() { rclone serve s3 --dir-cache-time 1ms --addr 127.0.0.1:9000 --auth-key key,secret "$W/s3" > "$W/s3.log" 2>&1 & storage=$!
  for _ in $(seq 1 50); do if (exec 3<>/dev/tcp/127.0.0.1/9000) 2>/dev/null; then return; fi; sleep 0.1; done; echo 'The S3 server did not start'; cat "$W/s3.log"; exit 1; }
storage_off() { if [ -n "${storage:-}" ]; then kill "$storage" 2>/dev/null || true; wait "$storage" 2>/dev/null || true; storage=''; fi; }

drop_all; sql -d postgres -c "CREATE DATABASE $PGDATABASE"; mkdir -p "$FILES_DIR"
is 'not due before the CRM has made its tables' "$(is_due)" no
sql -c 'CREATE TABLE _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
for f in "$here"/../apps/api/src/db/migrations/*.sql; do sql -1 -f "$f" > /dev/null; sql -c "INSERT INTO _migrations (name) VALUES ('$(basename "$f")')"; done
sql -c 'ALTER TABLE server_backups RENAME TO not_yet'
says 'also backs up a version from before this existed, without complaints' 'Restored once and compared' 0 script backup
is 'really without' "$(script backup 2>&1 | grep -ci error)" 0
sql -c 'ALTER TABLE not_yet RENAME TO server_backups'; rm -r "${BACKUP_DIR:?}"/20*; sleep 1
WS=$(sql -c "INSERT INTO workspaces (name) VALUES ('ក្រុមហ៊ុន \"Angkor\" & Co') RETURNING id")
sql -c "INSERT INTO contacts (workspace_id, first_name, custom) SELECT $WS, 'Sok ' || g, jsonb_build_object('n', g, 't', E'a\\tb\\nc') FROM generate_series(1, 5000) g"
attach "$WS/one" 'first file'; logo "$WS/two" 'second file'; attach "$WS/three" 'third file'

# ── Making backups ──
is 'due when there is none yet' "$(is_due)" due
says 'makes a backup' 'Restored once and compared' 0 script backup
A=$(newest)
is 'tells the CRM' "$(last_row "ok || ' ' || name || ' ' || files || ' ' || missing_files || ' ' || kept || ' ' || (dump_bytes > 10000)")" "true $A 3 0 1 true"
is 'leaves no temporary database or folder' "$(databases)$(find "$BACKUP_DIR" -name '.part*')" 'crm_script_test '
is 'keeps it private' "$(stat -c %a "$BACKUP_DIR/$A" "$BACKUP_DIR/$A/database.dump" | tr '\n' ' ')" '700 600 '
is 'notes every table with its rows' "$(grep -c . "$BACKUP_DIR/$A/rows.tsv") $(grep -P '^contacts\t' "$BACKUP_DIR/$A/rows.tsv" | cut -f2)" "$(sql -c "SELECT count(*) || ' 5000' FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")"
is 'does not hold the secrets key' "$(grep -rl 'SECRETS_KEY\|=one$' "$BACKUP_DIR" | wc -l)" 0
is 'not due any more' "$(is_due)" no
sql -c "UPDATE server_backups SET started_at = now() - interval '2 days'"
is 'due when the CRM last heard of one two days ago (as after a restore)' "$(is_due)" due
sql -c "UPDATE server_backups SET started_at = now()"; mv "$BACKUP_DIR/$A" "$W/away"
is 'due when the folder is empty' "$(is_due)" due
mv "$W/away" "$BACKUP_DIR/$A"
says 'one at a time' 'Another backup or restore is running' 1 flock "$BACKUP_DIR/.lock" bash "$here/backup.sh" backup

# ── Attachments: new ones are added, deleted ones kept for older backups, lost ones noticed ──
sleep 1; attach "$WS/four" 'fourth file'; sql -c "DELETE FROM attachments WHERE storage_key = '$WS/one'"
rm "${FILES_DIR:?}/${WS:?}/one" "${FILES_DIR:?}/${WS:?}/two"
printf 'half' > "$BACKUP_DIR/files/$WS/three"   # a copy that broke off
says 'a lost attachment is reported' 'attachments missing on the server: 1.' 0 script backup
B=$(newest)
is 'lost ones are counted' "$(last_row "ok || ' ' || missing_files")" 'true 1'
is 'adds new ones, repairs a broken copy, keeps lost ones' "$(cat "$BACKUP_DIR/files/$WS/"{four,three,two})" 'fourth filethird filesecond file'
is 'sets deleted ones apart' "$(cat "$BACKUP_DIR/files-deleted/$B/$WS/one") $(ls "$BACKUP_DIR/files/$WS" | tr '\n' ' ')" 'first file four three two '
says 'puts lost ones back' 'Attachments: 1 put back.' 0 script restore files
is 'only the lost one' "$(cat "$FILES_DIR/$WS/two") $(ls "$FILES_DIR/$WS" | tr '\n' ' ')" 'second file four three two '

# ── When something goes wrong ──
says 'a full disk stops it before it starts' 'Not enough disk space' 1 env BACKUP_SPARE_BYTES=999999999999999 bash "$here/backup.sh" backup
is 'tells the CRM why' "$(last_row "ok || ' ' || left(error, 21) || ' ' || kept")" 'false Not enough disk space 2'
sql -c "UPDATE server_backups SET started_at = now() - interval '2 days'"
is 'waits an hour after a failure' "$(is_due)" no
sql -c "UPDATE server_backups SET finished_at = now() - interval '61 minutes' WHERE NOT ok"
is 'then tries again' "$(is_due)" due
if [ -d /small ]; then
  says 'a disk that fills up meanwhile fails the backup' 'Backup FAILED' 1 env BACKUP_DIR=/small BACKUP_SPARE_BYTES=-99999999999 bash "$here/backup.sh" backup
  is 'and leaves nothing half done' "$(find /small -name '20*' -o -name '.part*')$(databases)" 'crm_script_test '
fi
mkdir -p "$BACKUP_DIR/.part-2026-01-01_000000"; sql -d postgres -c 'CREATE DATABASE crm_script_test_backup_check'
sleep 1; says 'works after a crash in the middle' 'Restored once and compared' 0 script backup
is 'and cleans up' "$(find "$BACKUP_DIR" -name '.part*')$(databases)" 'crm_script_test '
says 'no database, no backup' 'Backup FAILED' 1 env PGPORT=1 bash "$here/backup.sh" backup
C=$(newest)

# ── Restoring ──
says 'lists the backups' "$B" 0 script restore
says 'refuses an unknown name' 'There is no backup' 1 script restore 2020-01-01_000000
says 'refuses a path' 'There is no backup' 1 script restore "../backups/$A"
sql -c 'SELECT pg_sleep(30)' > /dev/null 2>&1 & sleeper=$!; sleep 1
says 'refuses while the CRM is running' 'The CRM is still running' 1 script restore "$A" --yes
sql -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$PGDATABASE'" > /dev/null; wait $sleeper 2>/dev/null || true
cp -r "$BACKUP_DIR/$C" "$W/good"; printf 'x' | dd of="$BACKUP_DIR/$C/database.dump" bs=1 seek=20000 conv=notrunc 2>/dev/null
says 'refuses a damaged backup' 'damaged' 1 script restore "$C" --yes
cp "$W/good/database.dump" "$BACKUP_DIR/$C/database.dump"; sed -i 's/^contacts\t5000/contacts\t4999/' "$BACKUP_DIR/$C/rows.tsv"
says 'refuses when a row differs afterwards' 'not the same as the original' 1 script restore "$C" --yes
says 'does nothing without a yes' 'Nothing was changed' 1 script restore "$A"
sql -c "DELETE FROM contacts WHERE id % 2 = 0; UPDATE workspaces SET name = 'Later'"
is 'nothing was touched so far' "$(sql -c 'SELECT count(*) || (SELECT name FROM workspaces) FROM contacts')" '2500Later'
rm -r "${FILES_DIR:?}/${WS:?}"
says 'restores the first backup' 'Attachments: 3 put back.' 0 script restore "$A" --yes
is 'with every row' "$(sql -c 'SELECT count(*) || (SELECT name FROM workspaces) FROM contacts')" '5000ក្រុមហ៊ុន "Angkor" & Co'
is 'and its attachments, also one deleted since' "$(cat "$FILES_DIR/$WS/"{one,two,three}; ls "$FILES_DIR/$WS" | wc -l)" 'first filesecond filethird file3'
OLD=$(sql -d postgres -c "SELECT datname FROM pg_database WHERE datname LIKE 'crm\_script\_test\_before\_%'")
is 'the database as it was is still there' "$(sql -d "$OLD" -c 'SELECT count(*) || (SELECT name FROM workspaces) FROM contacts')" '2500Later'
is 'new rows get new numbers' "$(sql -c "INSERT INTO contacts (workspace_id, first_name) VALUES ($WS, 'New') RETURNING id > 5000")" t
is 'a backup is due at once after a restore' "$(is_due)" due
says 'warns when the secrets key is another one' 'SECRETS_KEY in .env is not the one' 1 env SECRETS_KEY=two bash "$here/backup.sh" restore "$A"

# ── The encrypted copy in cloud storage ──
says 'without cloud storage nothing is copied' 'No cloud storage is set up' 1 bash "$here/backup.sh" restore fetch
is 'and it is not tried' "$(if script copy_due; then echo due; else echo no; fi)" no
mkdir -p "$W/s3/bucket"; storage_on
export BACKUP_S3_BUCKET=bucket BACKUP_S3_PREFIX=shop BACKUP_S3_ENDPOINT=http://127.0.0.1:9000 BACKUP_S3_ACCESS_KEY_ID=key BACKUP_S3_SECRET_ACCESS_KEY=secret BACKUP_PASSPHRASE=short
cloud=$W/s3/bucket/shop; in_cloud() { find "$cloud" -mindepth 2 -maxdepth 2 -name 'info.txt*' -printf '%h\n' 2>/dev/null | xargs -r -n 1 basename | sort | tr '\n' ' '; }
copy_row() { sql -c "SELECT ok || ' ' || (copied_at IS NOT NULL) || ' ' || coalesce(left(copy_error, $1), '-') FROM server_backups ORDER BY id DESC LIMIT 1"; }
sleep 1; says 'a backup is fine even when it cannot be copied' 'The copy to the cloud storage FAILED: BACKUP_PASSPHRASE' 0 script backup
is 'nothing leaves the server without a good passphrase' "$(find "$W/s3" -type f | wc -l)" 0
is 'tells the CRM why' "$(copy_row 17)" 'true false BACKUP_PASSPHRASE'
is 'waits an hour after a failure' "$(if script copy_due; then echo due; else echo no; fi)" no
export BACKUP_PASSPHRASE='a long passphrase, with "signs" & $x'
touch -d '61 minutes ago' "$BACKUP_DIR/.copy-failed"; is 'then tries again' "$(if script copy_due; then echo due; else echo no; fi)" due
says 'copies the newest backup' 'is in the cloud storage too, encrypted' 0 script copy
D=$(newest)
is 'only that one, with the attachments it needs' "$(in_cloud)$(find "$cloud/files" -type f | wc -l)" "$D 3"
is 'tells the CRM' "$(copy_row 9)" 'true true -'
is 'not tried again' "$(if script copy_due; then echo due; else echo no; fi)" no
# Only long texts: three letters turn up in encrypted data by chance.
is 'nothing in it can be read' "$(grep -rlaE 'first file|Angkor|PGDMP|contacts|sha256|Sok [0-9]{3}' "$W/s3" | wc -l)" 0
sleep 1; attach "$WS/five" 'fifth file'; sql -c "DELETE FROM attachments WHERE storage_key = '$WS/three'"; rm "${FILES_DIR:?}/${WS:?}/three"
storage_off; says 'storage that is off is no reason to fail either' 'cannot be reached: connection refused' 0 env RCLONE_RETRIES=1 RCLONE_LOW_LEVEL_RETRIES=1 bash "$here/backup.sh" backup
storage_on; says 'another passphrase is noticed' 'made with another BACKUP_PASSPHRASE' 1 env BACKUP_PASSPHRASE='quite another passphrase' bash "$here/backup.sh" copy
says 'a wrong key too' 'refuses the key' 1 env BACKUP_S3_SECRET_ACCESS_KEY=no bash "$here/backup.sh" copy
says 'and a wrong bucket' 'has no bucket "other"' 1 env BACKUP_S3_BUCKET=other bash "$here/backup.sh" copy
is 'before anything is mixed up' "$(in_cloud)" "$D "
E=$(newest); mkdir -p "$cloud/2026-01-01_000000"; echo x > "$cloud/2026-01-01_000000/database.dump.bin"
says 'copies the next one' 'is in the cloud storage too' 0 script copy
is 'keeps what an older one needs, removes copies that broke off' "$(ls "$cloud" | tr '\n' ' ')$(find "$cloud/files" -type f | wc -l)" "$D $E files 4"
mv "$BACKUP_DIR" "$W/lost"; rm -r "${FILES_DIR:?}/${WS:?}"
says 'a new server: says where to get one' 'restore fetch' 0 script restore
says 'gets the newest' "restore $E" 0 script restore fetch
says 'the wrong passphrase gets nothing' 'must be the one it was made with' 1 env BACKUP_PASSPHRASE='quite another passphrase' bash "$here/backup.sh" restore fetch "$D"
says 'or another one by its name' "restore $D" 0 script restore fetch "$D"
says 'refuses a name that is not there' 'There is no backup' 1 script restore fetch 2020-01-01_000000
is 'they are the same as they were' "$(cd "$W/lost" && sha256sum "$D"/* "$E"/*)" "$(cd "$BACKUP_DIR" && sha256sum "$D"/* "$E"/*)"
says 'restores it' 'Attachments: 3 put back.' 0 script restore "$D" --yes
is 'with its attachments' "$(cat "$FILES_DIR/$WS/"{one,two,three}; ls "$FILES_DIR/$WS" | wc -l)" 'first filesecond filethird file3'
for d in $(seq 1 90); do name=$(date -u -d "$d days ago" +%F)_190000; cp -r "$cloud/$D" "$cloud/$name"; done; echo x > "$cloud/files/$WS/orphan.bin"
mkdir "$W/bin"; printf '#!/bin/sh\nif [ "$1" = copy ]; then flock -n "$BACKUP_DIR/.lock" echo free || echo held; fi >> "%s/lock"\nexec %s "$@"\n' "$W" "$(command -v rclone)" > "$W/bin/rclone"; chmod +x "$W/bin/rclone"
sleep 1; says 'copies the next one and cleans up' 'is in the cloud storage too, encrypted.' 0 env PATH="$W/bin:$PATH" bash "$here/backup.sh" backup
is 'a restore need not wait for the copy' "$(sort -u "$W/lock")" free
is 'old ones are deleted by the same rules' "$(n=$(in_cloud | wc -w); if [ "$n" -ge 20 ] && [ "$n" -le 26 ]; then echo yes; else in_cloud; fi)" yes
is 'and attachments no backup needs' "$(ls "$cloud/files/$WS" | tr '\n' ' ')" 'five.bin one.bin three.bin two.bin '
storage_off; unset BACKUP_S3_BUCKET

# ── Deleting old ones: daily for 14 days, then the last of each week for 8 weeks; never the newest three ──
rm -rf "${BACKUP_DIR:?}"/20* "${BACKUP_DIR:?}/files-deleted"
for d in $(seq 1 90); do name=$(date -u -d "$d days ago" +%F)_190000; mkdir -p "$BACKUP_DIR/$name" "$BACKUP_DIR/files-deleted/$name"; done
script backup > /dev/null
now=$(date -u +%s); ages=$(names | while read -r x; do echo $(( (now - $(date -u -d "${x:0:10} 19:00:00" +%s)) / 86400 )); done | sort -n)
is 'keeps every backup of two weeks' "$(echo "$ages" | awk '$1 < 14' | wc -l)" "$(( $(seq 1 90 | while read -r d; do echo $(( (now - $(date -u -d "$(date -u -d "$d days ago" +%F) 19:00:00" +%s)) / 86400 )); done | awk '$1 < 14' | wc -l) + 1 ))"
older=$(echo "$ages" | awk '$1 >= 14')
is 'and one a week for eight weeks' "$(w=$(echo "$older" | wc -l); m=$(echo "$older" | tail -n 1); if [ "$w" -ge 5 ] && [ "$w" -le 7 ] && [ "$m" -ge 42 ] && [ "$m" -lt 56 ]; then echo yes; else echo "$ages" | tr '\n' ' '; fi)" yes
first=$(names | head -n 1); is 'and deleted attachments as long as a backup needs them' "$(find "$BACKUP_DIR/files-deleted" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | awk -v o="$first" '{ if ($0 <= o) bad++; else good++ } END { print bad + 0, (good > 40) }')" '0 1'
rm -rf "${BACKUP_DIR:?}"/20*; for d in 200 210 220 230; do mkdir -p "$BACKUP_DIR/$(date -u -d "$d days ago" +%F)_190000"; done
script backup > /dev/null
is 'never the newest three' "$(names | wc -l)" 3

echo; if [ "$failed" = 0 ]; then echo "All $n checks passed"; else echo "$failed of $n checks FAILED"; exit 1; fi
