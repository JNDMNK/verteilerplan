# Verteilerplaner – Architektur, Datenmodell, Docker-Struktur

Stand: Etappe 7. Dieses Dokument beschreibt das Zielbild für alle Etappen; was schon umgesetzt
ist, steht jeweils in der Spalte „Etappe".

## 1. Überblick

```
                Internet / LAN
                      │  HTTPS (Let's Encrypt)
            ┌─────────▼──────────┐
            │ Nginx Proxy Manager│  (läuft bereits auf Unraid)
            └─────────┬──────────┘
                      │  HTTP, ein Port (Standard 8088) oder Containername im NPM-Netz
 ┌────────────────────▼─────────────────────────────────────────┐
 │ verteilerplaner-web   nginx (non-root, Port 8080)            │
 │   /          → statische PWA (React, Service Worker)         │
 │   /api/*     → proxy_pass http://api:3000                    │
 └────────────────────┬─────────────────────────────────────────┘
                      │ internes Docker-Netz "vp_internal"
 ┌────────────────────▼──────────┐   ┌────────────────────────────┐
 │ verteilerplaner-api           │   │ verteilerplaner-backup     │
 │ Node.js 22 / Fastify / TS     │   │ pg_dump täglich, Rotation  │
 │ Migrationen beim Start        │   └──────────────┬─────────────┘
 └────────────────────┬──────────┘                  │
                      │                             │
 ┌────────────────────▼─────────────────────────────▼──────────┐
 │ verteilerplaner-db   PostgreSQL 16 (kein Port nach außen)   │
 └─────────────────────────────────────────────────────────────┘
 Volumes: /mnt/user/appdata/verteilerplaner/{postgres,data,backups}
```

### Technologie-Entscheidungen

| Bereich | Wahl | Begründung |
|---|---|---|
| Sprache | TypeScript überall | Eine Sprache für Frontend, Backend und **gemeinsame Fachlogik** |
| Gemeinsame Logik | `packages/shared` | TE-Berechnung, Plausibilitätsregeln, Kalkulation laufen **offline im Browser** und identisch im Backend (PDF/Export) |
| Backend | Node.js 22 + Fastify 5 | schnell, schlank, gute Plugins (Rate-Limit, Cookies, Helmet) |
| DB-Zugriff | `pg` + handgeschriebene SQL-Migrationen | transparent, keine ORM-Magie, Migrationen sind lesbare `.sql`-Dateien |
| Validierung | zod (shared) | dieselben Schemas im Browser und in der API |
| Frontend | React 19 + Vite + TanStack Query + React Router | Standard, gute PWA-Unterstützung |
| Zeichnung | SVG (Etappe 2) | maßstäblich, skalierbar, druck- und DXF-fähig, Drag & Drop per Pointer-Events |
| Offline | Service Worker (vite-plugin-pwa) + IndexedDB (Dexie) | App-Shell offline, Projekte lokal, Ausgangs-Warteschlange für Änderungen |
| Passwörter | Argon2id (`@node-rs/argon2`) | aktueller Standard |
| 2FA | TOTP (RFC 6238), eigene Implementierung | keine Abhängigkeit, Secret AES-256-GCM-verschlüsselt in der DB |
| PDF (Etappe 5) | serverseitig mit pdfkit/SVG-to-PDF | reproduzierbare Ausgabe, Logo/Briefkopf |
| Redis | vorerst nicht | Rate-Limit und Sessions laufen ohne; nur bei mehreren API-Instanzen nötig |

## 2. Repository-Struktur

```
packages/shared/      Fachmodell, zod-Schemas, Rollen/Rechte, Passwortregeln, (ab E2) TE-Logik & Regeln
apps/api/             Fastify-API, SQL-Migrationen, CLI (Passwort-Reset)
  migrations/         001_core.sql, 002_..., werden beim Start automatisch ausgeführt
apps/web/             React-PWA, nginx.conf für den Web-Container
docker/backup/        Backup-Skript (pg_dump + Rotation)
docker/init/          Rechte-Initialisierung der appdata-Ordner (PUID/PGID)
unraid/               Unraid-Docker-Templates (XML)
docs/                 Architektur, NPM-Anleitung, Backup/Restore
testdata/             Beispiel-DATANORM, Beispielprojekt
```

## 3. Datenmodell

Grundprinzip: **Stammdaten relational, Planung als versioniertes JSON-Dokument.**
Das Plandokument (`PlanDocument`, zod-Schema in `packages/shared`) ist die einzige Quelle für
Zeichnung, Stückliste und später den einpoligen Stromlaufplan. Weil es ein Dokument mit
Revisionsnummer ist, funktioniert die Offline-Synchronisation einfach und sicher
(optimistische Sperre statt Feld-für-Feld-Merge).

### 3.1 Tabellen

| Tabelle | Zweck | Etappe |
|---|---|---|
| `users` | Mitarbeiter: E-Mail, Name, Argon2-Hash, Rolle (`admin`/`planer`/`leser`), Flag `can_see_purchase_prices`, TOTP (verschlüsselt), Fehlversuche, Sperre bis | 1 |
| `sessions` | Server-Sessions (nur SHA-256 des Tokens gespeichert), Ablauf, IP, User-Agent | 1 |
| `settings` | Schlüssel/Wert (jsonb): Firmendaten, Briefkopf, MwSt, globaler Faktor, Stundensatz, Angebotsnummernkreis | 1 |
| `projects` | Projekt: Nummer, Name, Kunde (jsonb), Objekt, Bemerkung, Verteilerart, Status, **aktuelles Plandokument + Revision** | 1 |
| `project_versions` | Benannte Versionsstände (Snapshot des Plandokuments) | 1 |
| `audit_log` | Wer hat wann was geändert (Login, Benutzer, Projekte, Preise) | 1 |
| `article_groups` | Warengruppen mit optionalem Faktor | 3 |
| `articles` | Eigener Artikelstamm: Hersteller, Hersteller-Art.-Nr., EAN, Bezeichnung, Gerätetyp, **Breite in TE**, Montagezeit (min), technische Attribute (jsonb), Symbol | 2/3 |
| `symbols` | Hochgeladene Symbole (SVG/DXF), Breite in TE | 2 |
| `templates` | Eigene Vorlagen („EFH Standard") = gespeichertes Plandokument | 2 |
| `suppliers` | Großhändler (Sonepar, Rexel, …), Kundennummer, IDS/OCI-Konfiguration (Secrets verschlüsselt) | 4/6 |
| `supplier_articles` | Großhändler-Artikel aus DATANORM: Händler-Art.-Nr., EAN, Hersteller-Nr., Listenpreis, Preiseinheit, Rabattgruppe, **Preisstand-Datum**, Verknüpfung `article_id` | 4 |
| `discount_groups` | Rabattgruppen je Händler | 4 |
| `article_mappings` | Manuelle Zuordnung Händlerartikel ↔ eigener Artikel | 4 |
| `imports` | Protokoll der DATANORM-/BMEcat-Importe | 4 |
| `offers` | Angebot: Nummer, Projektversion, Gültigkeit, eingefrorene Kalkulation (jsonb), Freigabelink (Token-Hash + Ablauf) | 3 |
| `tab_rulesets` | (geplant, noch nicht umgesetzt) TAB-Regelsätze je Netzbetreiber. Bisher stecken die Regeln im Code (`meter.ts`) | – |

### 3.2 Plandokument (vereinfacht)

```ts
PlanDocument {
  schemaVersion: 1
  distributionType: 'uv' | 'zs'
  network: { system: 'TN-C' | 'TN-S' | 'TN-C-S' | 'TT' }
  enclosure: { articleId?, manufacturer?, series?, mounting: 'AP'|'UP'|'HW',
               fields, rows, tePerRow, ipRating } | null
  reservePercent: number
  devices: Device[]
  meterCabinet?: MeterCabinet         // Etappe 7, nur bei 'zs'
  priceOverrides?: { factor?, perGroup? }
}

Device {
  id: string                          // stabile UUID
  kind: 'main_switch'|'sls'|'spd'|'rcd'|'mcb'|'rcbo'|'afdd'|'contactor'|
        'bell_transformer'|'timer'|'terminal'|'other'
  articleId?: string                  // Verknüpfung zum Artikelstamm (Preis, Symbol, TE)
  poles: 1|2|3|4, ratedCurrent?, characteristic?: 'B'|'C'|'D',
  rcdType?: 'A'|'F'|'B', residualCurrentMa?: 30|100|300, spdType?: '1'|'2'|'1+2'
  teWidth: number
  upstreamId?: string                 // ← elektrische Zuordnung (welcher FI/Hauptschalter speist)
  phases?: ('L1'|'L2'|'L3')[]         // ← Phasenzuordnung
  circuit?: { bmk, designation, cable?, lengthM?, room? }   // Stromkreis
  placement?: { row, slot }           // mechanische Position in der Zeichnung
}
```

**Warum das für den Stromlaufplan reicht:** `upstreamId` bildet den Einspeisebaum
(Hauptschalter → ÜSS/FI → LS → Stromkreis), `phases` die Phasenaufteilung, `circuit` die
Bezeichnung und Leitung. Die Aufbauzeichnung nutzt nur `placement` + `teWidth`. Mechanik und
Elektrik sind damit getrennt – ein einpoliger Plan ist eine zweite Sicht auf dieselben Daten.

### 3.3 Rollen & Rechte

| Recht | admin | planer | leser |
|---|:-:|:-:|:-:|
| Projekte lesen | ✔ | ✔ | ✔ |
| Projekte anlegen/ändern | ✔ | ✔ | – |
| Benutzer verwalten | ✔ | – | – |
| Einstellungen/Firmendaten | ✔ | – | – |
| EK-Preise, Händler, Faktoren sehen | ✔ | nur mit Flag `can_see_purchase_prices` | nur mit Flag |

Die API entfernt EK/Händler/Faktor **serverseitig** aus Antworten, wenn das Recht fehlt –
nicht nur im Frontend ausgeblendet.

## 4. Offline & Synchronisation

* Service Worker cached die App-Shell → App startet ohne Netz.
* Projekte werden nach dem Laden in IndexedDB (Dexie) gespiegelt; Liste und Details sind offline lesbar.
* Ab Etappe 2: Änderungen am Plandokument gehen in eine **Outbox** (IndexedDB) mit `baseRevision`.
  Bei Verbindung: `PUT /api/projects/:id/plan { baseRevision, plan }`.
  Server antwortet `409 Conflict`, wenn jemand anderes inzwischen gespeichert hat →
  Anwender wählt „Meine Version speichern" (der Serverstand wird vorher automatisch als
  Version gesichert) oder „Serverstand übernehmen" (lokale Änderungen werden nach Rückfrage verworfen).
  Umgesetzt in `apps/web/src/offline/sync.ts`; Autosave 1,5 s nach der letzten Änderung.

## 4a. Planungslogik (Etappe 2, `packages/shared`)

| Modul | Inhalt |
|---|---|
| `catalog.ts` | Standardbreiten in TE je Gerätetyp, Schrankserien, Rastermaße (Feld 250 mm/12 TE, Reihe 150 mm) |
| `layout.ts` | automatische Anordnung (Einspeisung oben, FI-Gruppen zusammenhängend, kein Gerät über eine Feldgrenze), Drag & Drop (`moveDevice`), Einfügen neuer Geräte hinter ihre Gruppe (`ensureLayout`), Schrankvorschlag (`suggestEnclosure`) |
| `rules.ts` | Plausibilitätshinweise: Platz/Reserve, fehlender ÜSS, ÜSS passend zur Netzform, FI im TN-C, max. 6 Kreise je FI, FI-Bemessungsstrom, Selektivität Hauptschalter/SLS ↔ LS, fehlender FI ≤ 30 mA, AFDD-Empfehlung, Phasenverteilung, doppelte BMK |
| `planOps.ts` | Geräte anlegen/ändern/entfernen, BMK-Vergabe (-Q1, -F1 … in Einbaureihenfolge), Phasen verteilen, mitgelieferte Vorlagen |

Eigene Vorlagen liegen in der Tabelle `templates` (Migration `002_templates.sql`).

* Feste Anordnungsregeln (`layout.ts`, `enforceRcdGroups`, nach jeder Änderung): Geräte eines FI stehen direkt hinter
  ihm; jeder 4-polige FI bekommt mit seinen Geräten eine eigene Reihe. Drag & Drop in eine fremde FI-Gruppe ordnet
  LS/AFDD diesem FI zu, ein FI zieht seine Geräte mit.

## 4b. Kalkulation und Angebot (Etappe 3)

| Modul | Inhalt |
|---|---|
| `packages/shared/src/articles.ts` | Artikel-Schemas, automatische Zuordnung Gerät → Artikel über Typ + Merkmale (Pole, Nennstrom, Charakteristik, FI-Typ, mA, ÜSS-Typ), Schrank über Felder/Reihen/Montageart, Zubehör über `accessoryKey`; CSV-Parser |
| `packages/shared/src/calculation.ts` | Stückliste (gleiche Geräte = eine Position), Zubehör (Phasenschienen, Abdeckstreifen, N/PE-Klemmen, Einspeiseklemmen), Kleinmaterial %, Zusatzpositionen, Arbeitszeit (Verteiler, Geräte, Stromkreise, Prüfung), Montage separat oder im EP, Rabatt, MwSt; `redactCalculation` entfernt EK/Faktor/Marge |
| `packages/shared/src/offers.ts` | Angebotsstatus, `OfferSnapshot` (nur Kundensicht) |
| `apps/api/src/routes/articles.ts` | Artikel/Warengruppen-CRUD, CSV-Import mit Probelauf |
| `apps/api/src/routes/offers.ts` | Projektkalkulation (`projects.calc`), Live-Berechnung, Angebote, Freigabelink |
| `apps/api/src/routes/public.ts` | `/api/public/offers/:token` ansehen, annehmen/ablehnen (Rate-Limit 30 bzw. 5 pro Minute) |

**Faktor-Reihenfolge:** Projekt-Gruppenfaktor → Projektfaktor → Warengruppenfaktor → Standardfaktor.

**EK-Schutz:** Gerechnet wird auf dem Server. Ohne Recht `prices.purchase` liefert die API weder EK noch Faktoren noch
Marge; beim Speichern der Projektkalkulation bleiben Faktor und EK-Werte unverändert (`mergeProtectedCalc`).
Ein Angebot speichert die Kundensicht (`snapshot`) und die vollständige Kalkulation (`internal`) getrennt.

**Freigabelink:** 24 Byte Zufall (base64url), in der DB nur SHA-256. Gültig bis Angebotsende (oder n Tage), widerrufbar,
neu erzeugen macht den alten ungültig. Annahme nur im Status „versendet" und vor Ablauf, mit Name + Bestätigung;
IP und Zeitpunkt werden gespeichert, das Projekt geht auf „Auftrag".

## 4c. Großhändler und DATANORM (Etappe 4)

* Tabellen: `suppliers`, `supplier_discounts` (eigene Konditionen je Rabattgruppe), `supplier_articles`
  (Händler-Nr., Text, EAN, Listen-/Nettopreis je Preiseinheit, Rabatt-/Warengruppe, Preisstand, `article_id` → eigener Artikel),
  `imports` (Protokoll). `articles.price_source` zeigt die Herkunft des EK (manuell, CSV-Import, Händlername).
* Parser `packages/shared/src/datanorm.ts`: tolerant, Feldpositionen in `DN_FIELDS` zentral anpassbar
  (die genaue Satzbeschreibung ist urheberrechtlich geschützt). EAN werden zusätzlich per Prüfziffer gefunden.
  Preise ohne Komma = Cent, Preiseinheit 0–3 = je 1/10/100/1000. Zeichensatz: UTF-8 → CP850 → Windows-1252.
* Upload: Browser packt die Dateien per `CompressionStream('gzip')`, Server entpackt (max. 400 MB) und schreibt in Blöcken
  à 2000 Zeilen (`unnest` + `ON CONFLICT`). Vorschau = gleiche Transaktion mit Rollback.
* Netto-EK je Einheit = Nettopreis bzw. Listenpreis × (1 − Rabatt) ÷ Preiseinheit (`netUnitPrice`). Bei mehreren
  Händlerartikeln je eigenem Artikel wird bei der Übernahme der günstigste genommen (Vergleich je Projekt: Abschnitt 4e).
* Rechte: alles unter `articles.manage`; Händlerpreise am Artikel nur mit `prices.purchase`.

* Große Kataloge: Der Import läuft mit `background: true` als Job im API-Prozess (`POST …/datanorm` → 202 mit Job-ID,
  Fortschritt über `GET /api/datanorm-jobs/:id`). So greift kein Proxy-Zeitlimit (Nginx Proxy Manager: 60 s → 504).
  Vollbestand löscht über `updated_at <> now()` statt über eine Liste aller Artikelnummern.
* Warengruppen-Bezeichnungen aus S-Sätzen (`DATANORM.WRG`) in `supplier_product_groups`.

## 4d. Exporte (Etappe 5)

* `packages/shared`: `drawing.ts` (Geometrie der Aufbauzeichnung, gemeinsam für SVG/PDF/DXF), `dxf.ts` (AutoCAD R12 ASCII,
  mm 1:1, Ebenen, Umlaute als `\U+XXXX`), `exports.ts` (CSV: UTF-8 mit BOM, `;`, deutsche Zahlen, Schutz vor Formel-Injektion),
  `gaeb.ts` (GAEB DA XML 3.2: X83 Texte ohne Preise, X84 nur Preise, X86 vollständig; Titel 2-stellig / Position 4-stellig).
* PDF entsteht im Browser (`apps/web/src/exports/pdf.ts`, jsPDF + autotable + svg2pdf, per dynamischem Import geladen) –
  auch offline. Schrift: Helvetica (WinAnsi).
* Artikelstamm-CSV über `GET /api/articles/export.csv` (EK-Spalte nur mit `prices.purchase`).

## 4e. Großhändlervergleich und Shop-Anbindung (Etappe 6)

* `packages/shared/src/punchout.ts`: `compareSuppliers` (Bedarf je Artikel aus der Stückliste × Händlerartikel, je Händler
  das günstigste zugeordnete Angebot, Bestmix), `buildIdsCart` (warenkorb_senden, Namespace
  `http://www.itek.de/Shop-Anbindung/Warenkorb/`), `parseIdsCart` (warenkorb_empfangen; DOCTYPE/ENTITY abgelehnt,
  fehlende Anführungszeichen im Kopf repariert), `parseOciCart` (`NEW_ITEM-…[n]`), eigener Multipart-/urlencoded-Parser auf
  Rohbytes, damit falsch deklarierte Zeichensätze (Windows-1252 statt UTF-8) erkannt werden.
* Ablauf: `POST /api/suppliers/:id/punchout` (Recht `prices.purchase`) legt einen Vorgang mit Einmal-Token an (DB: SHA-256,
  4 h gültig) und liefert ein Formular; der Browser öffnet einen Tab und sendet es an den Shop. Der Shop schickt den Warenkorb an
  `POST|GET /api/public/punchout/:token` (eigene Content-Type-Parser nur in diesem Kontext, 5 MB, Rate-Limit), danach
  303 auf `/einkauf/:id`. Übernahme `POST /api/punchouts/:id/apply` (`articles.manage`): Netto-Preise mit Preisstand heute,
  neue Händlerartikel, optional Zusatzpositionen im Projekt.
* Tabellen: `suppliers` + Shop-Felder (`shop_password_enc` AES-256-GCM), `punchouts`.
* CSP: `form-action 'self' https:`, damit das Formular an den Shop gesendet werden kann.

## 4f. Zählerschränke nach VDE-AR-N 4100 (Etappe 7)

* `packages/shared/src/meter.ts`: `MeterCabinetSchema` (Ausgabe 2019/2026, Bauhöhe 1050/1350 mm, Montage, Unterkante,
  Hausanschlusssicherung, Blitzschutz, ÜSS Typ 1, bis 10 Felder). Feldarten: Zählerplatz (eHZ/Dreipunkt, Verwendung, SLS,
  § 14a, Zweirichtung), APZ/SG-Feld, Verteilerfeld, Reserve. Alle Felder haben Vorgaben, alte Pläne laden weiter.
* Geometrie (`meterGeometry`): Feldbreite 250 mm; Zählerplatz von oben VF 300 (nur 1350), AAR 300, Zählerfeld 450
  (eHZ 300 + RfZ 150), NAR 300. Die Verteilerfelder bilden `plan.enclosure` (n Felder × 5 bzw. 7 Reihen), damit
  Layout, Drag & Drop, Platzprüfung, DXF und Stromkreisliste unverändert funktionieren (`setMeterCabinet`).
* `checkMeterCabinet` (Codes `TAB_*`): Zählerplatz, APZ/SG-Feld, Direktmessung ≤ 63 A, SLS je Zählerplatz, Selektivität
  zur HA-Sicherung, Zählermitte 0,80–1,80 m, Dreipunkt mit Hauptschalter im AAR, Allgemeinstrom im MFH, § 14a, PV,
  ÜSS Typ 1 bei Blitzschutz, Reserve, Verteilerfeld, Breite, Arbeitsbereich 1,20 × 1,00 × 2,00 m. `checkPlan` bindet sie ein.
* Kalkulation: Schrank, Zählerplätze, APZ-/Verteiler-/Reservefelder als Positionen `zs:*` (Artikel über `accessoryKey`
  `zs_cabinet` … mit Feld-/Reihen-/Montageabgleich), SLS, Hauptschalter (Dreipunkt) und Kombiableiter als Geräte.
* Oberfläche: Schritt „Zählerschrank" mit Vorlagen (EFH, EFH § 14a, MFH 3 WE), SVG-Frontansicht `MeterCabinetDrawing`
  (auch in Projektansicht, Angebot und PDF-Dokumentation).
* Grundlage: Zusammenfassungen der VDE-AR-N 4100 von Herstellern und Netzbetreibern. Die TAB des Netzbetreibers gehen vor.

## 5. Sicherheit

* Kein Standardpasswort: Ersteinrichtung nur mit `SETUP_TOKEN` aus der `.env`, solange kein Benutzer existiert.
* Argon2id, Passwortregeln (≥ 10 Zeichen, 3 Zeichenarten, keine Allerweltspasswörter).
* Sperre nach 5 Fehlversuchen für 15 min (konfigurierbar), Rate-Limit auf Login (10/min/IP) und global.
* Optional TOTP-2FA je Benutzer; Admin kann 2FA zurücksetzen.
* Session-Cookie `httpOnly`, `SameSite=Lax`, `Secure` (hinter NPM automatisch), serverseitig widerrufbar.
* CSRF: zusätzlich Pflicht-Header `X-Requested-With` bei schreibenden Anfragen + Origin-Prüfung gegen `PUBLIC_URL`.
* Trust Proxy nur für private Netze → echte Client-IP aus `X-Forwarded-For` trotz zwei Proxy-Stufen (NPM + nginx).
* Helmet-Header, CSP im Web-Container.
* Datenbank nur im internen Docker-Netz.

## 6. Docker-Struktur

| Container | Image | Benutzer | Port | Volume |
|---|---|---|---|---|
| `verteilerplaner-init` | alpine | root (einmalig) | – | legt appdata-Ordner an, setzt PUID:PGID, beendet sich |
| `verteilerplaner-db` | postgres:16-alpine | PUID:PGID | intern 5432 | `${APPDATA}/postgres` |
| `verteilerplaner-api` | eigenes, node:22-alpine | PUID:PGID | intern 3000 | `${APPDATA}/data` (Uploads, Logo, Exporte) |
| `verteilerplaner-web` | eigenes, nginx:alpine | nginx (non-root) | **`${HTTP_PORT}` → 8080** | – |
| `verteilerplaner-backup` | postgres:16-alpine | PUID:PGID | – | `${APPDATA}/backups` |

Alle mit `restart: unless-stopped` und Healthchecks. Optional: `docker-compose.npm.yml` hängt
den Web-Container zusätzlich in das Netzwerk des Nginx Proxy Managers, dann leitet NPM direkt
an `verteilerplaner-web:8080` weiter und `HTTP_PORT` muss nicht veröffentlicht werden.

## 7. Etappen

1. **Grundgerüst** ✔ – Docker-Compose, Login/2FA, Benutzer, Rollen, Firmeneinstellungen, Projekte (CRUD, Duplizieren, Versionen), PWA-Hülle, Backup, Unraid/NPM-Doku
2. **Planung Unterverteiler** – Assistent, Aufbauzeichnung (SVG, Drag & Drop), TE-Berechnung, Schrankvorschlag, Plausibilitätsprüfung, Vorlagen, Offline-Outbox ✔
3. **Stückliste, Faktor-Kalkulation, Arbeitszeit, Kundenansicht/Angebot, Freigabelink** ✔
4. **DATANORM 4/5-Import**, Großhändler, Rabattgruppen, Zuordnung, EK-Übernahme ✔
5. **Export PDF/DXF/CSV + GAEB DA XML** (X83/X84/X86, z. B. für Streit V.1) ✔
6. **Großhändlervergleich + IDS-Connect/OCI** ✔
7. **Zählerschränke mit TAB-Regeln (VDE-AR-N 4100)** ✔
8. Stromlaufplan, Label/Moser
