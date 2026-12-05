# Testdaten

## Beispielprojekt
`beispielprojekt-efh.json`: Einfamilienhaus-Unterverteiler (Hauptschalter, ÜSS Typ 2, 4 FI mit Stromkreisen, Klingeltrafo)
im Format von `POST /api/projects`. Import, z. B. nach dem Login im Browser über die Entwicklerkonsole:

```js
fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'verteilerplaner' },
  body: JSON.stringify(await (await fetch('https://raw.githubusercontent.com/JNDMNK/verteilerplan/main/testdata/beispielprojekt-efh.json')).json()) })
```

oder per `curl` mit Session-Cookie. Einfacher: In der App ein Projekt anlegen und unter **Planung → Grundlagen** die Vorlage
„EFH Standard“ übernehmen. Das ergibt denselben Inhalt.

## DATANORM
`datanorm/`: Beispiel-DATANORM-4.0/5.0-Dateien (ab Etappe 4)
