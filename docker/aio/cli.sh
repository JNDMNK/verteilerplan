#!/bin/bash
# Notfall-Befehle im Komplett-Container, z. B.:
#   docker exec -it verteilerplaner vp-cli list-users
#   docker exec -it verteilerplaner vp-cli reset-password max@firma.de
#   docker exec -it verteilerplaner vp-cli unlock max@firma.de
#   docker exec -it verteilerplaner vp-cli reset-2fa max@firma.de
set -euo pipefail
set -a; . /config/secrets.env; set +a
export APP_SECRET="${APP_SECRET_OVERRIDE:-$APP_SECRET}"
export DATABASE_URL="postgres://postgres@localhost/verteilerplaner?host=/run/postgresql"
cd /app/apps/api
exec su-exec "${PUID:-99}:${PGID:-100}" node dist/cli.js "$@"
