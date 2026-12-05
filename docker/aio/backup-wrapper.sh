#!/bin/bash
# vp-backup im Komplett-Container: Datenbank über den lokalen Socket sichern.
#   docker exec verteilerplaner vp-backup now     (sofort sichern)
export POSTGRES_HOST=/run/postgresql POSTGRES_USER=postgres POSTGRES_DB=verteilerplaner POSTGRES_PASSWORD=unused
export BACKUP_DIR="${BACKUP_DIR:-/config/backups}"
if [ "$(id -u)" = "0" ]; then
  exec su-exec "${PUID:-99}:${PGID:-100}" /usr/local/lib/verteilerplaner/backup.sh "$@"
fi
exec /usr/local/lib/verteilerplaner/backup.sh "$@"
