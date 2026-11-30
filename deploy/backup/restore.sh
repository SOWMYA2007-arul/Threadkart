#!/bin/sh
# Restore a ThreadKart backup into a database.
#
#   restore.sh <dump file> <target database> [--yes]
#
# Without --yes it only verifies the file (checksum + pg_restore --list) and prints what it would do.
# With --yes it DROPS and recreates the objects in <target database> from the dump.
# Connection: PGHOST, PGPORT, PGUSER, PGPASSWORD. Inside the stack:
#   docker compose -f docker-compose.prod.yml run --rm backup \
#     /scripts/restore.sh /backups/threadkart_20261121T020000Z.dump threadkart --yes
# Stop the backend first (docker compose ... stop backend ai) so nothing writes during the restore.
set -eu

FILE=${1:?usage: restore.sh <dump file> <target database> [--yes]}
TARGET=${2:?usage: restore.sh <dump file> <target database> [--yes]}
CONFIRM=${3:-}

[ -f "$FILE" ] || { echo "no such file: $FILE" >&2; exit 1; }
if [ -f "$FILE.sha256" ]; then
  (cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256") || { echo "checksum mismatch: refusing to restore" >&2; exit 1; }
else
  echo "warning: no checksum file next to $FILE" >&2
fi
objects=$(pg_restore --list "$FILE" | grep -c '^[0-9]' || true)
echo "dump is readable: $objects objects"

if [ "$CONFIRM" != "--yes" ]; then
  echo "dry run. To replace the contents of database '$TARGET' with this dump, add --yes"
  exit 0
fi

echo "restoring into '$TARGET' (existing objects are dropped first)"
pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error --dbname="$TARGET" "$FILE"
echo "restore complete. Run migrations next (they are idempotent): docker compose -f docker-compose.prod.yml run --rm migrate"
