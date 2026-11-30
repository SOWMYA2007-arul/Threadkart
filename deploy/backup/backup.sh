#!/bin/sh
# ThreadKart database backups. Runs inside the `backup` service (postgres image, so pg_dump matches
# the server version). Every BACKUP_INTERVAL_HOURS it writes a compressed custom-format dump to
# /backups, checks that it can be read back, records a checksum, and keeps the newest BACKUP_KEEP.
#
#   BACKUP_INTERVAL_HOURS  default 24     BACKUP_KEEP  default 14
#   BACKUP_ONCE=1          take a single backup and exit (used by `make-backup` and the tests)
# Connection: the standard libpq variables PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE.
#
# These dumps live on the same machine as the database. Copy /backups somewhere else as well
# (see docs/DEPLOYMENT.md, "Backups"): a backup that dies with the server is not a backup.
set -eu

DIR=${BACKUP_DIR:-/backups}
KEEP=${BACKUP_KEEP:-14}
INTERVAL_HOURS=${BACKUP_INTERVAL_HOURS:-24}
mkdir -p "$DIR"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) backup: $*"; }

backup_once() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  tmp="$DIR/.threadkart_$stamp.dump.partial"
  out="$DIR/threadkart_$stamp.dump"
  log "dumping ${PGDATABASE:-?} to $out"
  pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$tmp"
  # A dump that pg_restore can't list is useless: fail loudly instead of keeping it.
  pg_restore --list "$tmp" > /dev/null
  mv "$tmp" "$out"
  (cd "$DIR" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
  log "ok: $(du -h "$out" | cut -f1)"
  # Retention: keep the newest $KEEP dumps (names sort by time).
  ls -1 "$DIR"/threadkart_*.dump 2>/dev/null | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do
    rm -f "$old" "$old.sha256"
    log "removed old backup $(basename "$old")"
  done
}

if [ "${BACKUP_ONCE:-0}" = "1" ]; then
  backup_once
  exit 0
fi

log "every ${INTERVAL_HOURS}h, keeping ${KEEP}"
while true; do
  if ! backup_once; then
    log "FAILED (will retry next interval)"
    rm -f "$DIR"/.threadkart_*.partial
  fi
  sleep $((INTERVAL_HOURS * 3600))
done
