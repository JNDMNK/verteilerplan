# Verteilerplaner hinter Nginx Proxy Manager (NPM) auf Unraid

Ziel: `https://verteiler.meine-firma.de`, dann NPM (TLS), dann `verteilerplaner-web` (Port 8088 bzw. 8080).

## Vorbereitung
1. **DNS:** Ein A-Record (oder CNAME auf Ihre DynDNS-Adresse) für `verteiler.meine-firma.de` zeigt auf Ihre öffentliche IP.
2. **Router:** Die Ports 80 und 443 sind auf den NPM weitergeleitet. Das ist bei laufendem NPM meist schon erledigt.
3. In der `.env` des Verteilerplaners: `PUBLIC_URL=https://verteiler.meine-firma.de`, danach `docker compose up -d`.

## Variante A: Weiterleitung über IP und Port (am einfachsten)
NPM erreicht den Web-Container über die Unraid-IP und `HTTP_PORT` (Standard 8088).

## Variante B: Gemeinsames Docker-Netzwerk (empfohlen)
NPM leitet direkt an den Containernamen weiter. Der Port muss dann nicht im LAN offen sein.

1. Netzwerknamen des NPM herausfinden:
   ```bash
   docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' Nginx-Proxy-Manager-Official
   ```
   (Containername ggf. anpassen: `docker ps | grep -i proxy`.) Läuft NPM im Netz `bridge`, ein eigenes anlegen:
   ```bash
   docker network create proxynet
   docker network connect proxynet Nginx-Proxy-Manager-Official
   ```
   In Unraid zusätzlich im NPM-Template „Network Type“ auf `proxynet` stellen, damit es nach einem Neustart erhalten bleibt
   (Settings → Docker → „Preserve user defined networks“ = Yes).
2. In der `.env`: `NPM_NETWORK=proxynet`, optional `HTTP_BIND=127.0.0.1`. Damit ist Port 8088 nur noch lokal erreichbar.
3. Starten mit beiden Compose-Dateien:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.npm.yml up -d
   ```
   Im Compose Manager: unter „Edit Stack → Compose File“ den Inhalt von `docker-compose.npm.yml` zusätzlich übernehmen,
   oder die Override-Datei als `docker-compose.override.yml` ablegen (wird automatisch geladen):
   ```bash
   cp docker-compose.npm.yml docker-compose.override.yml
   ```

## Proxy Host anlegen
**Hosts → Proxy Hosts → Add Proxy Host**

### Reiter „Details“
| Feld | Variante A | Variante B |
|---|---|---|
| Domain Names | `verteiler.meine-firma.de` | `verteiler.meine-firma.de` |
| Scheme | `http` | `http` |
| Forward Hostname / IP | `192.168.1.10` (Unraid-IP) | `verteilerplaner-web` |
| Forward Port | `8088` | `8080` |
| Cache Assets | **aus** (die App regelt ihr Caching selbst, sonst kommen Updates verzögert an) | aus |
| Block Common Exploits | ✔ | ✔ |
| Websockets Support | ✔ | ✔ |
| Access List | optional (siehe unten) | optional |

### Reiter „SSL“
| Feld | Wert |
|---|---|
| SSL Certificate | „Request a new SSL Certificate“ |
| Force SSL | ✔ |
| HTTP/2 Support | ✔ |
| HSTS Enabled | ✔ (erst aktivieren, wenn HTTPS sicher funktioniert) |
| HSTS Subdomains | nur wenn **alle** Subdomains HTTPS haben |
| E-Mail / Agree to ToS | ausfüllen / ✔ |

Bei reinem VPN-Zugriff ohne offene Ports: „Use a DNS Challenge“ mit Ihrem DNS-Anbieter (z. B. Cloudflare, IONOS, Hetzner).

### Reiter „Advanced“ → Custom Nginx Configuration
```nginx
# Große Uploads: DATANORM-Dateien, DXF-Zeichnungen, Symbolbibliotheken
client_max_body_size 200m;

# Lange Importe (DATANORM mit >100.000 Artikeln) und PDF-Erzeugung
proxy_read_timeout 600s;
proxy_send_timeout 600s;
proxy_connect_timeout 60s;

# Uploads direkt durchreichen statt zwischenzuspeichern
proxy_request_buffering off;
```

NPM setzt `X-Forwarded-For`, `X-Forwarded-Proto` und `X-Real-IP` selbst. Die App wertet sie aus
(`TRUST_PROXY` = private Netze). Dadurch werden die echte Client-IP für Sperre und Rate-Limit sowie
das Secure-Cookie korrekt erkannt.

## Prüfen
1. `https://verteiler.meine-firma.de` öffnen. Das Schloss im Browser ist grün, die Ersteinrichtung bzw. der Login erscheint.
2. `https://verteiler.meine-firma.de/api/health` liefert `{"status":"ok",…}`.
3. Nach dem Login: Browser-Entwicklertools → Anwendung → Cookies → `vp_session` hat `Secure` und `HttpOnly`.
4. Am Handy erscheint „App installieren“ bzw. „Zum Home-Bildschirm“.

## Zusätzlicher Schutz
* **Access List (NPM → Access Lists → Add):**
  * *Authorization:* Benutzer/Passwort als zweite Hürde vor der App (Achtung: die installierte PWA fragt dann gelegentlich danach).
  * *Access:* `allow 192.168.0.0/16; deny all;` für reinen LAN-Zugriff, oder nur bestimmte Netze freigeben.
* **VPN:** WireGuard (Unraid → Settings → VPN Manager) oder Tailscale. Dann wird der Proxy Host nur über das VPN erreicht,
  die App ist nicht öffentlich. Für Baustellen-Handys gibt es WireGuard- und Tailscale-Apps.
* **Fail2ban/CrowdSec** am NPM für zusätzliche IP-Sperren (optional).

## Fehlersuche
| Symptom | Ursache / Lösung |
|---|---|
| 502 Bad Gateway | Forward-IP/Port falsch, oder `verteilerplaner-web` läuft nicht (`docker compose ps`). Bei Variante B: Liegen NPM und Web im selben Netz? (`docker network inspect proxynet`) |
| Login klappt, aber man ist sofort wieder abgemeldet | Aufruf über `http://` bei `COOKIE_SECURE=true`. Über HTTPS aufrufen oder `COOKIE_SECURE=auto` setzen |
| „Anfrage von fremder Herkunft abgelehnt“ | `PUBLIC_URL` stimmt nicht exakt mit der Adresse im Browser überein (Schreibweise, `www`, Port) |
| Upload bricht mit 413 ab | `client_max_body_size` in NPM fehlt |
| Import bricht nach 60 s ab | Timeouts in NPM fehlen |
| App-Update kommt nicht an | „Cache Assets“ in NPM deaktivieren, dann in der App „Jetzt aktualisieren“ tippen |
