#!/bin/sh
# Verteilerplaner – tägliches Datenbank-Backup
#   BACKUP_TIME            Uhrzeit HH:MM (Zeitzone TZ), Standard 03:30
#   BACKUP_RETENTION_DAYS  Aufbewahrung in Tagen, Standard 14
#   BACKUP_ON_START        true = beim Containerstart sofort sichern
# Manuell: docker exec verteilerplaner-backup vp-backup now
set -eu
# Dumps enthalten Passwort-Hashes → nicht weltlesbar
umask 027

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_TIME="${BACKUP_TIME:-03:30}"
RETENTION="${BACKUP_RETENTION_DAYS:-14}"
export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD fehlt}"
PGHOST="${POSTGRES_HOST:-db}"
STATUS=/tmp/vp-backup-status

log() { echo "[backup $(date '+%Y-%m-%d %H:%M:%S')] $*"; }

run_backup() {
  ts=$(date +%Y-%m-%d_%H%M)
  file="$BACKUP_DIR/verteilerplaner_${ts}.dump"
  log "Sichere Datenbank nach $file …"
  if pg_dump -h "$PGHOST" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z 6 -f "$file.part"; then
    mv "$file.part" "$file"
    log "OK ($(du -h "$file" | cut -f1))."
    echo "ok $(date -Iseconds)" > "$STATUS"
  else
    rm -f "$file.part"
    log "FEHLER beim Backup!"
    echo "error $(date -Iseconds)" > "$STATUS"
    return 1
  fi
  # Rotation
  find "$BACKUP_DIR" -maxdepth 1 -name 'verteilerplaner_*.dump' -type f -mtime "+$RETENTION" -print -delete \
    | sed 's/^/[backup] gelöscht (älter als '"$RETENTION"' Tage): /' || true
}

if [ "${1:-}" = "now" ]; then
  run_backup
  exit $?
fi

mkdir -p "$BACKUP_DIR"
echo "pending" > "$STATUS"
log "Backup-Dienst gestartet: täglich um $BACKUP_TIME, Aufbewahrung $RETENTION Tage."

# warten, bis die DB bereit ist
until pg_isready -h "$PGHOST" -U "$POSTGRES_USER" -q; do sleep 5; done

if [ "${BACKUP_ON_START:-false}" = "true" ]; then run_backup || true; fi

while true; do
  now=$(date +%s)
  target=$(date -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s 2>/dev/null || date -D '%Y-%m-%d %H:%M' -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s)
  [ "$target" -le "$now" ] && target=$((target + 86400))
  log "Nächstes Backup: $(date -d "@$target" '+%Y-%m-%d %H:%M')"
  sleep $((target - now))
  run_backup || true
done
