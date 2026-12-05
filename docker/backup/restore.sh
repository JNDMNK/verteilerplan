#!/bin/sh
# Wiederherstellung eines Dumps (überschreibt die aktuelle Datenbank!)
#   docker stop verteilerplaner-api
#   docker exec -it verteilerplaner-backup vp-restore /backups/verteilerplaner_2026-01-31_0330.dump
#   docker start verteilerplaner-api
set -eu
FILE="${1:?Pfad zur .dump-Datei angeben, z. B. /backups/verteilerplaner_2026-01-31_0330.dump}"
[ -f "$FILE" ] || { echo "Datei $FILE nicht gefunden"; exit 1; }
export PGPASSWORD="${POSTGRES_PASSWORD:?}"
PGHOST="${POSTGRES_HOST:-db}"
printf 'Datenbank "%s" wird mit %s ÜBERSCHRIEBEN. Fortfahren? (ja/nein) ' "$POSTGRES_DB" "$FILE"
read -r answer
[ "$answer" = "ja" ] || { echo "Abgebrochen."; exit 1; }
pg_restore -h "$PGHOST" -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --single-transaction "$FILE"
echo "Wiederherstellung abgeschlossen. API-Container neu starten."
