# Verteilerplaner

Selbst gehostete Web-App (PWA) für Elektromeister und Elektrofachbetriebe: Elektroverteiler grob über
Auswahlmasken planen. Die App erzeugt daraus Aufbauzeichnung, Stückliste mit EK/VK und Angebot.
Sie läuft auf Smartphone, Tablet und PC, lässt sich am Handy installieren und ist offline nutzbar.

> **Stand: Etappe 7.** Installation auf Unraid: [ein Container über den Docker-Tab](#installation-auf-unraid-einfach-empfohlen).
> * Etappe 1: Login mit 2FA, Benutzer und Rollen, Firmen- und Kalkulationseinstellungen, Projekte (anlegen, duplizieren,
>   archivieren, Versionen), PWA, Docker-Stack mit täglichem Backup
> * Etappe 2: **Planungsassistent für Unterverteiler** (Schrank, Hauptschalter/SLS, ÜSS, FI/LS/AFDD/FI-LS, Sonstiges,
>   Reserve), **maßstäbliche Aufbauzeichnung mit Drag & Drop**, automatische Verteilung auf die Hutschienen,
>   Schrankvorschlag, Plausibilitätshinweise, BMK-Vergabe, Phasenverteilung, Vorlagen, Offline-Bearbeitung mit Autosave
>
> * Etappe 3: **Artikelstamm** (Warengruppen mit Faktor, CSV-Import, Beispiel-Artikelstamm), **Stückliste** mit automatischer
>   Artikelzuordnung und Zubehör, **Kalkulation** (VK = EK × Faktor, Projekt-/Gruppenfaktor, Rabatt, Kleinmaterial,
>   Arbeitszeit aus Richtwerten), **Kundenansicht ohne EK**, **Angebot** mit Logo/Briefkopf (Drucken/PDF über den Browser),
>   **Freigabelink**: Kunde sieht das Angebot ohne Login und nimmt es online an
>
> * Etappe 4: **Großhändler** mit **DATANORM 4/5-Import** (A/B/P/R/S-Sätze, große Kataloge im Hintergrund mit Fortschritt, CP850/Windows-1252/UTF-8, Vorschau vor dem
>   Speichern, Warnung bei Preissprüngen), eigene **Rabattgruppen**, Zuordnung zum Artikelstamm (automatisch per EAN,
>   manuell oder „als Artikel anlegen" mit erkanntem Typ), **Netto-EK mit Preisstand übernehmen**, Importprotokoll
>
> * Etappe 5: **Exporte** – Angebot als PDF-Datei (Briefkopf, Seitenzahlen, Aufbauplan), Verteiler-**Dokumentation** als PDF
>   (Aufbauplan, Stromkreisliste, Materialliste ohne Preise), **DXF**-Aufbauplan 1:1 in mm, **CSV** (Stromkreisliste,
>   Material, Kalkulation, Artikelstamm), Leistungsverzeichnis als **GAEB DA XML 3.2** (X83/X84/X86) z. B. für Streit V.1
>
> * Etappe 6: **Großhändlervergleich** je Projekt (Summe je Händler, Abdeckung, Preisstand, günstigster Händler je Position,
>   Bestmix, Bestellliste als CSV) und **Shop-Anbindung per IDS-Connect 2.x und OCI**: Stückliste als Warenkorb an den Shop
>   senden, Warenkorb mit Netto-Preisen zurückholen, Preise aktualisieren und Positionen in die Kalkulation übernehmen
>
> * Etappe 7: **Zählerschränke nach VDE-AR-N 4100** (2019-04/2026-04): Zählerplätze eHZ/Dreipunkt mit NAR/AAR/RfZ,
>   APZ- bzw. Steuergerätefeld, Verteilerfelder, Reserve, Bauhöhe 1050/1350 mm, Vorlagen, Frontansicht, TAB-Prüfungen
>   (Zählerhöhe, Direktmessung 63 A, SLS/Selektivität, § 14a, Allgemeinstrom, ÜSS Typ 1 …), Kalkulation und PDF
>
> Stromlaufplan und Beschriftung (Label/Moser) folgen in Etappe 8. Fahrplan: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md#7-etappen).

---

## Inhalt
1. [Architektur kurz](#architektur-kurz)
2. [Installation auf Unraid (einfach)](#installation-auf-unraid-einfach-empfohlen) · [mit Compose](#installation-mit-compose-fortgeschritten)
3. [Nginx Proxy Manager einrichten](#nginx-proxy-manager-einrichten)
4. [Ersteinrichtung & erster Login](#ersteinrichtung)
5. [Updates](#updates)
6. [Backup & Wiederherstellung](#backup--wiederherstellung)
7. [Sicherheit](#sicherheit)
8. [Notfall-Befehle](#notfall-befehle)
9. [Entwicklung](#entwicklung)

---

## Architektur kurz

| Container | Aufgabe | nach außen |
|---|---|---|
| `verteilerplaner-web` | nginx: PWA ausliefern, `/api` an die API weiterleiten | **ein Port** (Standard 8088) |
| `verteilerplaner-api` | Node.js/Fastify-API, Migrationen beim Start | nein |
| `verteilerplaner-db` | PostgreSQL 16 | **nein** |
| `verteilerplaner-backup` | täglicher `pg_dump` mit Aufbewahrungsdauer | nein |
| `verteilerplaner-init` | legt die appdata-Ordner an, setzt die Rechte, beendet sich danach | – |

Persistente Daten liegen unter `/mnt/user/appdata/verteilerplaner/`:

```
appdata/verteilerplaner/
├── postgres/   Datenbank
├── data/       Uploads (DATANORM, DXF, Symbole), Firmenlogo, Exporte
└── backups/    tägliche Datenbank-Dumps
```

Details zu Architektur und Datenmodell: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md)

---

## Installation auf Unraid (einfach, empfohlen)

Ein einziger Container. Datenbank, Oberfläche, API und tägliches Backup sind schon drin.
Du brauchst weder Git noch Compose noch ein Terminal.

**1. Vorlage holen.** Unraid → **Docker** → unten **Add Container**. Ins Feld **Template** (oben, mit dem Stift-Symbol)
oder bei *Template repositories* folgende URL einfügen:
```
https://raw.githubusercontent.com/JNDMNK/verteilerplan/main/unraid/verteilerplaner.xml
```
Ohne Template-URL geht es auch so: Datei [`unraid/verteilerplaner.xml`](unraid/verteilerplaner.xml) als
`/boot/config/plugins/dockerMan/templates-user/my-verteilerplaner.xml` auf den USB-Stick legen (z. B. über die
Freigabe `flash`). Danach unter **Add Container → Template → User templates → verteilerplaner** auswählen.

**2. Felder prüfen.**

| Feld | Wert |
|---|---|
| Repository | `ghcr.io/jndmnk/verteilerplaner:latest` (vorbelegt) |
| WebUI-Port | `8088`, oder ein anderer freier Port |
| Daten (appdata) | `/mnt/user/appdata/verteilerplaner`. Liegt appdata auf dem Cache-Pool, besser `/mnt/cache/appdata/verteilerplaner` |
| PUBLIC_URL | später die NPM-Adresse, z. B. `https://verteiler.meine-firma.de`. Zum ersten Test leer lassen |
| TZ / Backup | passt so |

**Apply** klicken. Unraid lädt das Image und startet den Container. Der erste Start dauert etwa 20 Sekunden,
weil die Datenbank angelegt wird.

**3. Setup-Token holen.** Docker → Symbol **verteilerplaner** → **Logs**. Dort steht ein Kasten
`ERSTEINRICHTUNG … SETUP-TOKEN: …`. Den Token kopieren. Er steht zusätzlich in
`/mnt/user/appdata/verteilerplaner/secrets.env` als `GENERATED_SETUP_TOKEN`.

**4. Admin anlegen.** Im Browser `http://<unraid-ip>:8088` öffnen, den Token eingeben und den ersten Admin
anlegen. Danach ist die Ersteinrichtung gesperrt.

**5. HTTPS über Nginx Proxy Manager** (Pflicht für Handy-Installation, Offline-Betrieb und den Zugriff von außen):
siehe [Nginx Proxy Manager einrichten](#nginx-proxy-manager-einrichten). Forward Hostname ist die Unraid-IP,
Forward Port ist `8088`. Danach den Container bearbeiten, **PUBLIC_URL** auf die https-Adresse setzen und **Apply** klicken.

**Was liegt wo** (`/mnt/user/appdata/verteilerplaner`):

| Ordner/Datei | Inhalt |
|---|---|
| `postgres/` | Datenbank (nicht von Hand anfassen) |
| `backups/` | tägliche Sicherungen `verteilerplaner_*.dump` |
| `data/` | Uploads (ab Etappe 4) |
| `secrets.env` | **Schlüssel der App.** Ohne diese Datei lassen sich 2FA-Geheimnisse nicht mehr entschlüsseln. Mitsichern! |

**Update:** Docker → verteilerplaner → **Update** (oder „Check for Updates"). Datenbank-Migrationen laufen beim Start automatisch.

**Notfall-Befehle** (Docker → verteilerplaner → **Console**):
```bash
vp-cli list-users
vp-cli reset-password <benutzername>   # gibt ein Einmal-Passwort aus
vp-cli unlock <benutzername>
vp-cli reset-2fa <benutzername>
vp-backup now                          # sofort sichern
vp-restore                             # Sicherungen anzeigen
vp-restore /config/backups/verteilerplaner_2026-01-01_0330.dump   # zurückspielen, danach Container neu starten
```

---

## Installation mit Compose (fortgeschritten)

Mehrere Container über den Compose Manager. Das lohnt sich nur, wenn du die Datenbank getrennt betreiben willst.


### Voraussetzungen
* Unraid 6.12 oder neuer
* Plugin **Docker Compose Manager** (Apps → „Compose Manager“ suchen → installieren)
* Ein laufender **Nginx Proxy Manager** (NPM) und eine (Sub-)Domain, die auf Ihren Anschluss zeigt,
  z. B. `verteiler.meine-firma.de` (DynDNS oder feste IP; Ports 80/443 sind am Router auf NPM weitergeleitet)

> **HTTPS ist Pflicht.** Installation am Handy und Offline-Betrieb funktionieren nur über HTTPS.
> Für einen ersten Test im LAN geht auch `http://UNRAID-IP:8088`.

### Schritt 1: Code auf den Server holen
Im Unraid-Terminal (Symbol `>_` oben rechts):

```bash
mkdir -p /mnt/user/appdata/verteilerplaner
cd /mnt/user/appdata/verteilerplaner
git clone https://github.com/JNDMNK/verteilerplan.git app
cd app
```

> Das Repository ist privat? Dann `git clone https://<GITHUB-TOKEN>@github.com/JNDMNK/verteilerplan.git app`
> verwenden, oder das ZIP von GitHub herunterladen und nach `/mnt/user/appdata/verteilerplaner/app` entpacken.

### Schritt 2: Konfiguration anlegen

```bash
cp .env.example .env
# Zufallswerte erzeugen und eintragen:
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
sed -i "s|^APP_SECRET=.*|APP_SECRET=$(openssl rand -hex 32)|" .env
sed -i "s|^SETUP_TOKEN=.*|SETUP_TOKEN=$(openssl rand -hex 12)|" .env
nano .env     # PUBLIC_URL, HTTP_PORT und ggf. APPDATA_PATH prüfen
```

Wichtige Werte:

| Variable | Bedeutung |
|---|---|
| `PUBLIC_URL` | genau die Adresse aus NPM, z. B. `https://verteiler.meine-firma.de` |
| `HTTP_PORT` | Port auf dem Unraid-Host (Standard `8088`), Ziel für NPM |
| `APPDATA_PATH` | Ablage der Daten. Liegt appdata auf dem Cache-Pool, ist `/mnt/cache/appdata/verteilerplaner` für PostgreSQL besser |
| `PUID`/`PGID` | Unraid-Standard `99`/`100` |
| `SETUP_TOKEN` | Einmal-Token für die Ersteinrichtung, steht danach nur noch in der `.env` |
| `APP_SECRET` | nach der Einrichtung **nicht mehr ändern**, sonst ist 2FA aller Benutzer ungültig |

> Bitte keine Anführungszeichen in der `.env` verwenden, und `$` in Passwörtern vermeiden.

### Schritt 3: Stack im Compose Manager anlegen
1. **Docker → Compose → „Add New Stack“**, Name `verteilerplaner`.
2. Unter „Advanced“ das **Stack-Verzeichnis** auf `/mnt/user/appdata/verteilerplaner/app` setzen.
   Dort liegen bereits `docker-compose.yml` und `.env`.
3. **„Compose Up“** klicken. Beim ersten Mal werden die Images gebaut, das dauert ein paar Minuten.

Alternativ im Terminal:

```bash
cd /mnt/user/appdata/verteilerplaner/app
docker compose up -d --build
docker compose ps        # alle Container sollten "healthy" sein
```

Test im LAN: `http://UNRAID-IP:8088` öffnet die Ersteinrichtung.

---

## Nginx Proxy Manager einrichten

Ausführliche Anleitung mit allen Feldern: **[docs/NGINX-PROXY-MANAGER.md](docs/NGINX-PROXY-MANAGER.md)**

Kurzfassung (**Hosts → Proxy Hosts → Add Proxy Host**):

| Reiter | Feld | Wert |
|---|---|---|
| Details | Domain Names | `verteiler.meine-firma.de` |
| | Scheme | `http` |
| | Forward Hostname / IP | IP des Unraid-Servers (z. B. `192.168.1.10`) **oder** `verteilerplaner-web` bei gemeinsamem Netzwerk |
| | Forward Port | `8088` (bzw. `8080` bei gemeinsamem Netzwerk) |
| | Block Common Exploits | ✔ |
| | Websockets Support | ✔ |
| SSL | SSL Certificate | „Request a new SSL Certificate“ (Let's Encrypt) |
| | Force SSL / HTTP/2 Support / HSTS Enabled | ✔ / ✔ / ✔ |
| Advanced | Custom Nginx Configuration | siehe unten |

```nginx
client_max_body_size 200m;
proxy_read_timeout 600s;
proxy_send_timeout 600s;
proxy_request_buffering off;
```

---

## Erste Schritte nach der Installation

1. **Einstellungen → Firma & Briefkopf:** Firmendaten, Logo, Angebotstexte und Fußtext (Zahlungsbedingungen).
2. **Einstellungen → Kalkulation:** Faktor, Stundensatz, Kleinmaterial und die Richtzeiten je Gerät prüfen.
3. **Artikel → CSV-Import:** eigene Artikelliste importieren oder zum Ausprobieren „Beispiel-Artikelstamm laden"
   (Beispielpreise! Vor echten Angeboten durch eigene Preise ersetzen).
4. Projekt anlegen → **Planung** → **Kalkulation öffnen** → **Angebot erstellen** → **Freigabelink erzeugen**
   und dem Kunden schicken. Nimmt er online an, steht das Projekt auf „Auftrag".

> Für den Freigabelink muss die App von außen erreichbar sein (Nginx Proxy Manager) und **PUBLIC_URL** gesetzt sein,
> sonst enthält der Link die interne Adresse.

### Shop-Anbindung (IDS-Connect / OCI)

1. Zugangsdaten beim Großhändler anfragen („IDS-Connect-Zugang" bzw. „OCI-Schnittstelle"): Adresse der Schnittstelle,
   Kundennummer, Benutzer, Passwort.
2. **Artikel → Großhändler → (Händler) → Shop-Anbindung:** Schnittstelle wählen und Daten eintragen. Das Passwort wird mit
   `APP_SECRET` verschlüsselt gespeichert. „Shop testweise öffnen" prüft den Login.
3. Im Projekt **Einkauf & Händlervergleich**: „Warenkorb senden" (IDS) oder „Shop öffnen". Der Shop öffnet sich in einem
   neuen Tab; dort „Warenkorb übertragen" wählen. Der Warenkorb erscheint unter **Einkauf** und kann übernommen werden.

Voraussetzungen: **PUBLIC_URL** mit `https://` (der Shop schickt den Warenkorb an `PUBLIC_URL/api/public/punchout/<Einmal-Token>`),
und der Pfad `/api/public/` darf nicht hinter einer NPM-Access-List/Basic-Auth liegen. Der Rücksprung-Link gilt 4 Stunden
und nur einmal. Die IDS-Felder folgen IDS-Connect 2.5; Shops verhalten sich unterschiedlich – bitte mit dem eigenen
Händler-Zugang testen und Abweichungen melden.

## Ersteinrichtung
1. `https://verteiler.meine-firma.de` öffnen. Solange es keinen Benutzer gibt, erscheint die **Ersteinrichtung**.
2. Den **Setup-Token** aus der `.env` eingeben, dazu Firmenname, eigenen Namen, E-Mail und ein sicheres Passwort.
   Es gibt **keine Standardpasswörter**.
3. Unter **Einstellungen → Mein Konto** die **2FA** einrichten (empfohlen).
4. Unter **Benutzer** Mitarbeiter anlegen:
   * **Administrator:** alles
   * **Planer:** Projekte bearbeiten. EK-Preise und Faktoren nur mit Haken „darf EK-Preise sehen“
   * **Nur Lesen:** Projekte ansehen
5. Projekt anlegen → **Planung starten**: Vorlage wählen (z. B. „EFH Standard“) oder Schritt für Schritt planen.
   Geräte in der Zeichnung per Finger oder Maus verschieben. Hinweise rechts bzw. im Reiter „Zeichnung“ beachten.
6. Unter **Einstellungen → Firma & Briefkopf / Kalkulation** Firmendaten, Faktor, Stundensatz und MwSt. hinterlegen.
7. Am Handy: Seite öffnen, dann **„Zum Home-Bildschirm“** (iOS, Safari) bzw. **„App installieren“** (Android, Chrome).

---

## Updates

```bash
cd /mnt/user/appdata/verteilerplaner/app
git pull
# optional die Version in .env hochsetzen (VP_VERSION=0.7.0), damit alte Images erhalten bleiben
docker compose up -d --build
```

* Datenbank-Migrationen laufen beim Start der API **automatisch**.
* Vor größeren Updates ein Backup ziehen: `docker exec verteilerplaner-backup vp-backup now`
* Fertige Images aus GitHub (sobald ein Release-Tag `v*` gebaut wurde): in `.env`
  `VP_IMAGE_PREFIX=ghcr.io/jndmnk` setzen, dann `docker compose pull && docker compose up -d`.
* Die geöffnete App zeigt „Neue Version verfügbar“ an. Ein Tipp darauf lädt sie neu.

---

## Backup & Wiederherstellung

Der Container `verteilerplaner-backup` sichert täglich um `BACKUP_TIME` (Standard 03:30) nach
`appdata/verteilerplaner/backups/` und löscht Dumps, die älter als `BACKUP_RETENTION_DAYS` (Standard 14) sind.

Sofort sichern:
```bash
docker exec verteilerplaner-backup vp-backup now
```

Wiederherstellen (überschreibt die aktuelle Datenbank):
```bash
docker stop verteilerplaner-api
docker exec -it verteilerplaner-backup ls /backups
docker exec -it verteilerplaner-backup vp-restore /backups/verteilerplaner_2026-01-31_0330.dump
docker start verteilerplaner-api
```

Zusätzlich empfohlen: den Ordner `appdata/verteilerplaner/` (ohne `postgres/`) mit dem Unraid-Plugin
„Appdata Backup“ oder per Duplicati/rsync auf ein zweites Ziel sichern. Für den Datenbankinhalt sind
die Dumps in `backups/` maßgeblich. Eine Kopie des laufenden `postgres/`-Ordners ist nicht konsistent.

Mehr dazu: [docs/BACKUP.md](docs/BACKUP.md)

---

## Sicherheit
* Anmeldung mit Argon2id-Passworthashes. Passwortregeln: mindestens 10 Zeichen, 3 Zeichenarten oder 16 Zeichen und mehr.
* Optional **2FA (TOTP)** pro Benutzer. Der Admin kann 2FA zurücksetzen, z. B. wenn ein Handy verloren geht.
* **Sperre** nach 5 Fehlversuchen für 15 Minuten. Zusätzlich Rate-Limiting für Login und API.
* Session-Cookie `HttpOnly`, `SameSite=Lax` und `Secure` (bei HTTPS über NPM automatisch). Sessions sind serverseitig widerrufbar.
* CSRF-Schutz und Origin-Prüfung gegen `PUBLIC_URL`. CSP und Sicherheits-Header im Web-Container.
  Ausnahme sind nur die Token-Links unter `/api/public/` (Angebotsfreigabe, Rückgabe vom Händler-Shop).
* Die Datenbank ist nicht nach außen freigegeben. Es gibt nur einen Port.
* **Zusätzlich empfohlen:**
  * **NPM Access List:** z. B. nur deutsche IPs oder Basic-Auth als zweite Hürde (*Access Lists → Add*, dann im Proxy Host auswählen)
  * **VPN statt offener Freigabe:** WireGuard (in Unraid integriert: *Settings → VPN Manager*) oder Tailscale (Unraid-Plugin).
    Dann muss die App gar nicht im Internet stehen. Für Let's Encrypt eignet sich in diesem Fall die DNS-Challenge in NPM.

---

## Notfall-Befehle

```bash
# Benutzer anzeigen
docker exec verteilerplaner-api node dist/cli.js list-users
# Passwort zurücksetzen (gibt ein Einmal-Passwort aus)
docker exec verteilerplaner-api node dist/cli.js reset-password max@firma.de
# Sperre aufheben / 2FA zurücksetzen
docker exec verteilerplaner-api node dist/cli.js unlock max@firma.de
docker exec verteilerplaner-api node dist/cli.js reset-2fa max@firma.de
# Logs
docker logs -f verteilerplaner-api
```

---

## Entwicklung

Voraussetzungen: Node.js 22 und ein lokales PostgreSQL 16 (oder `docker compose up db`).

```bash
npm install
npm run build:shared
# API (liest ../../.env; DATABASE_URL, APP_SECRET, SETUP_TOKEN setzen, COOKIE_SECURE=false)
npm run dev:api
# Frontend mit Proxy auf die API (http://localhost:5173)
npm run dev:web

# Tests (Integrationstests brauchen eine LEERE Test-DB, sie wird geleert!)
TEST_DATABASE_URL=postgres://postgres@localhost:5432/vptest npm test
npm run typecheck
```

Projektstruktur:

```
packages/shared   Fachmodell (Plandokument), zod-Schemas, Rollen, Passwortregeln – Browser + Server
apps/api          Fastify-API, SQL-Migrationen (apps/api/migrations), CLI
apps/web          React-PWA (Vite), nginx.conf
docker/           Backup-Container
unraid/           Unraid-Templates
docs/             Architektur, NPM, Backup
```
