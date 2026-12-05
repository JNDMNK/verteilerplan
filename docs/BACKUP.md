# Backup & Wiederherstellung

## Was wird gesichert?
| Daten | Ort | Sicherung |
|---|---|---|
| Datenbank (Benutzer, Projekte, Artikel, Preise, Angebote) | `appdata/verteilerplaner/postgres` | **täglicher Dump** nach `appdata/verteilerplaner/backups/` |
| Uploads, Logo, Symbole, DATANORM, Exporte | `appdata/verteilerplaner/data` | mit Unraid „Appdata Backup“ oder rsync/Duplicati |
| Konfiguration | `appdata/verteilerplaner/app/.env` | **unbedingt mitsichern** (`APP_SECRET`!) |

## Einstellungen (`.env`)
```
BACKUP_TIME=03:30            # Uhrzeit (Zeitzone TZ)
BACKUP_RETENTION_DAYS=14     # ältere Dumps werden gelöscht
BACKUP_ON_START=false        # true = zusätzlich bei jedem Containerstart
```

Die Dateien heißen `verteilerplaner_JJJJ-MM-TT_HHMM.dump` (PostgreSQL-Custom-Format, komprimiert).
Den Status zeigt `docker ps`: `verteilerplaner-backup` wird `unhealthy`, wenn das letzte Backup fehlgeschlagen ist.

## Manuell sichern
```bash
docker exec verteilerplaner-backup vp-backup now
```

## Wiederherstellen
```bash
cd /mnt/user/appdata/verteilerplaner/app
docker stop verteilerplaner-api                       # keine Schreibzugriffe während der Wiederherstellung
docker exec -it verteilerplaner-backup ls -lh /backups
docker exec -it verteilerplaner-backup vp-restore /backups/verteilerplaner_2026-01-31_0330.dump
docker start verteilerplaner-api                      # Migrationen laufen beim Start automatisch
```

## Umzug auf einen neuen Server
1. Auf dem alten Server: `docker exec verteilerplaner-backup vp-backup now`
2. Kopieren: `.env`, `data/` und den neuesten Dump aus `backups/`
3. Auf dem neuen Server installieren (README), **dieselbe `.env`** verwenden und `docker compose up -d`
4. Dump nach `appdata/verteilerplaner/backups/` legen und wie oben wiederherstellen

## Wiederherstellung testen
Mindestens einmal pro Quartal einen Dump auf einem Testsystem einspielen. Ein Backup, das nie
zurückgespielt wurde, ist kein verlässliches Backup.
