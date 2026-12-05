# Täglicher PostgreSQL-Dump mit Aufbewahrungsdauer
FROM postgres:16-alpine
COPY backup.sh /usr/local/bin/vp-backup
COPY restore.sh /usr/local/bin/vp-restore
RUN chmod 755 /usr/local/bin/vp-backup /usr/local/bin/vp-restore
HEALTHCHECK --interval=5m --timeout=10s --start-period=1m \
  CMD ! grep -q error /tmp/vp-backup-status 2>/dev/null
ENTRYPOINT ["/usr/local/bin/vp-backup"]
