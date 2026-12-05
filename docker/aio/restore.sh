#!/bin/bash
# Wiederherstellung im Komplett-Container:
#   docker exec -it verteilerplaner vp-restore                      (zeigt verfügbare Backups)
#   docker exec -it verteilerplaner vp-restore /config/backups/verteilerplaner_2026-01-31_0330.dump
# Danach den Container neu starten.
set -euo pipefail
if [ $# -lt 1 ]; then
  echo "Verfügbare Backups:"; ls -lh /config/backups/*.dump 2>/dev/null || echo "  (keine)"
  echo "Aufruf: vp-restore /config/backups/<datei>.dump"; exit 1
fi
FILE="$1"
[ -f "$FILE" ] || { echo "Datei $FILE nicht gefunden"; exit 1; }
printf 'Die Datenbank wird mit %s ÜBERSCHRIEBEN. Fortfahren? (ja/nein) ' "$FILE"
read -r a; [ "$a" = "ja" ] || { echo "Abgebrochen."; exit 1; }
su-exec "${PUID:-99}:${PGID:-100}" pg_restore -h /run/postgresql -U postgres -d verteilerplaner --clean --if-exists --no-owner --single-transaction "$FILE"
echo "Fertig. Bitte den Container jetzt neu starten (Unraid: Docker → verteilerplaner → Restart)."
