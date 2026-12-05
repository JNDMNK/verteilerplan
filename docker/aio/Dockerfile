# Verteilerplaner – Komplett-Image für Unraid (ein Container):
# PostgreSQL 17 + API (Node.js) + Oberfläche (nginx) + tägliches Backup.
# Alle Daten liegen unter /config (Unraid: /mnt/user/appdata/verteilerplaner).
#
# Build (Kontext = Repository-Wurzel): docker build -f docker/aio/Dockerfile -t verteilerplaner .

# ---------- Build ----------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build -w packages/shared && npm run build -w apps/api && npm run build -w apps/web

# ---------- Laufzeit ----------
FROM node:22-alpine
ARG VERSION=dev
LABEL org.opencontainers.image.title="verteilerplaner" \
      org.opencontainers.image.description="Planung von Elektroverteilern mit Stückliste und Angebot (All-in-one)" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/JNDMNK/verteilerplan" \
      org.opencontainers.image.licenses="UNLICENSED"

RUN apk add --no-cache postgresql17 postgresql17-contrib postgresql17-client nginx su-exec bash tzdata \
    && rm -f /etc/nginx/http.d/default.conf

WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace packages/shared --workspace apps/api --no-audit --no-fund && npm cache clean --force

COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
COPY --from=build /app/apps/web/dist /usr/share/verteilerplaner/web

# nginx: gleiche Konfiguration wie im Web-Container, aber API lokal
COPY apps/web/nginx.conf /etc/verteilerplaner/site.conf
RUN sed -i 's#server api:3000;#server 127.0.0.1:3000;#; s#listen 8080;#listen 8080; listen 8088;#; s#root /usr/share/nginx/html;#root /usr/share/verteilerplaner/web;#' /etc/verteilerplaner/site.conf
COPY docker/aio/nginx-main.conf /etc/verteilerplaner/nginx.conf
COPY docker/aio/entrypoint.sh /usr/local/bin/vp-entrypoint
COPY docker/backup/backup.sh /usr/local/lib/verteilerplaner/backup.sh
COPY docker/aio/backup-wrapper.sh /usr/local/bin/vp-backup
COPY docker/aio/restore.sh /usr/local/bin/vp-restore
COPY docker/aio/cli.sh /usr/local/bin/vp-cli
RUN chmod 755 /usr/local/bin/vp-* /usr/local/lib/verteilerplaner/backup.sh

ENV NODE_ENV=production \
    APP_VERSION=${VERSION} \
    TZ=Europe/Berlin \
    PUID=99 \
    PGID=100 \
    PORT=3000 \
    HOST=127.0.0.1 \
    DATA_DIR=/config/data \
    BACKUP_DIR=/config/backups \
    COOKIE_SECURE=auto

VOLUME /config
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
STOPSIGNAL SIGTERM
# Das Startskript läuft als PID 1, leitet SIGTERM weiter und fährt PostgreSQL sauber herunter
ENTRYPOINT ["/usr/local/bin/vp-entrypoint"]
