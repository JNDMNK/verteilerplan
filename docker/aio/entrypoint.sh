#!/bin/bash
# Verteilerplaner Komplett-Container: startet PostgreSQL, API, nginx und Backup.
# Läuft als root nur zum Einrichten, alle Dienste laufen als PUID:PGID (Unraid: 99:100).
set -euo pipefail

log() { echo "[verteilerplaner] $*"; }

CONFIG=/config
PGDATA="$CONFIG/postgres"
SOCK=/run/postgresql
PUID="${PUID:-99}"
PGID="${PGID:-100}"

# --- Benutzer/Gruppe für PUID/PGID -------------------------------------------
GROUP_NAME=$(getent group "$PGID" | cut -d: -f1 || true)
if [ -z "$GROUP_NAME" ]; then addgroup -g "$PGID" vpgroup; GROUP_NAME=vpgroup; fi
USER_NAME=$(getent passwd "$PUID" | cut -d: -f1 || true)
if [ -z "$USER_NAME" ]; then adduser -D -H -h "$CONFIG" -u "$PUID" -G "$GROUP_NAME" -s /bin/sh vpuser; USER_NAME=vpuser; fi
as_user() { su-exec "$PUID:$PGID" "$@"; }

# --- Verzeichnisse -------------------------------------------------------------
mkdir -p "$CONFIG" "$PGDATA" "$CONFIG/data" "$CONFIG/backups" "$SOCK"
for d in "$CONFIG" "$CONFIG/data" "$CONFIG/backups" "$PGDATA"; do
  if [ "$(stat -c %u:%g "$d")" != "$PUID:$PGID" ]; then
    log "Setze Besitzer von $d auf $PUID:$PGID …"
    chown -R "$PUID:$PGID" "$d"
  fi
done
chown "$PUID:$PGID" "$SOCK"
chmod 700 "$SOCK" "$PGDATA"

# --- Geheimnisse: einmalig erzeugen, danach aus /config/secrets.env -------------
SECRETS="$CONFIG/secrets.env"
if [ ! -f "$SECRETS" ]; then
  log "Erster Start: erzeuge Schlüssel in $SECRETS (bitte mitsichern!)"
  gen() { node -e "console.log(require('crypto').randomBytes($1).toString('hex'))"; }
  {
    echo "# Automatisch erzeugt beim ersten Start. NICHT löschen und mitsichern."
    echo "APP_SECRET=$(gen 32)"
    echo "GENERATED_SETUP_TOKEN=$(gen 8)"
  } > "$SECRETS"
  chown "$PUID:$PGID" "$SECRETS"
  chmod 600 "$SECRETS"
fi
# shellcheck disable=SC1090
set -a; . "$SECRETS"; set +a
export APP_SECRET="${APP_SECRET_OVERRIDE:-$APP_SECRET}"
export SETUP_TOKEN="${SETUP_TOKEN:-$GENERATED_SETUP_TOKEN}"
export SETUP_TOKEN_PRINT=1

# --- PostgreSQL ----------------------------------------------------------------
PG_MAJOR=$(postgres --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')
if [ -s "$PGDATA/PG_VERSION" ] && [ "$(cat "$PGDATA/PG_VERSION")" != "$PG_MAJOR" ]; then
  log "FEHLER: Die Datenbank in $PGDATA ist PostgreSQL $(cat "$PGDATA/PG_VERSION"), das Image enthält PostgreSQL $PG_MAJOR."
  log "Bitte das vorherige Image-Tag verwenden und vor dem Update ein Backup einspielen (siehe README, Abschnitt Updates)."
  exit 1
fi
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  log "Initialisiere Datenbank …"
  as_user initdb -D "$PGDATA" -U postgres -A trust -E UTF8 --no-locale >/dev/null
  {
    echo "listen_addresses = ''"
    echo "unix_socket_directories = '$SOCK'"
    echo "max_connections = 30"
    echo "shared_buffers = 128MB"
    echo "timezone = '${TZ:-Europe/Berlin}'"
    echo "log_timezone = '${TZ:-Europe/Berlin}'"
  } >> "$PGDATA/postgresql.conf"
fi
log "Starte PostgreSQL …"
as_user pg_ctl -D "$PGDATA" -o "-c listen_addresses='' -c unix_socket_directories=$SOCK" -w -t 60 -l "$CONFIG/postgres.log" start >/dev/null
if ! as_user psql -h "$SOCK" -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='verteilerplaner'" | grep -q 1; then
  as_user createdb -h "$SOCK" -U postgres verteilerplaner
fi
export DATABASE_URL="postgres://postgres@localhost/verteilerplaner?host=$SOCK"

PIDS=()
shutdown() {
  log "Fahre herunter …"
  for p in "${PIDS[@]}"; do kill -TERM "$p" 2>/dev/null || true; done
  wait "${PIDS[@]}" 2>/dev/null || true
  as_user pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null || true
  log "Beendet."
  exit 0
}
trap shutdown TERM INT

# --- API ---------------------------------------------------------------------
cd /app/apps/api
as_user node dist/server.js &
PIDS+=($!)
for i in $(seq 1 60); do
  wget -qO- http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
  sleep 1
done

# --- nginx -------------------------------------------------------------------
# Master als root (darf auf stderr schreiben), Worker laufen als PUID/PGID
nginx -c /etc/verteilerplaner/nginx.conf -g "daemon off; user $USER_NAME $GROUP_NAME;" &
PIDS+=($!)

# --- Backup ------------------------------------------------------------------
POSTGRES_HOST="$SOCK" POSTGRES_USER=postgres POSTGRES_DB=verteilerplaner POSTGRES_PASSWORD=unused \
  as_user /usr/local/bin/vp-backup &
PIDS+=($!)

log "Bereit auf Port 8080 (Version ${APP_VERSION:-dev})."

# Endet ein Dienst unerwartet, wird der Container beendet (Docker startet ihn neu)
set +e
wait -n "${PIDS[@]}"
log "Ein Dienst wurde unerwartet beendet – Neustart durch Docker."
shutdown
