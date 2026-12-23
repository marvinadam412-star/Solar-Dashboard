# SolarHub – Tablet-Dashboard für GoodWe, Anker Solix und Shelly 3EM

Drei Dateien, keine Abhängigkeiten, keine Build-Kette:

| Pfad | Zweck |
| --- | --- |
| `index.html` | Das Dashboard. Eine Datei, reines HTML/CSS/JS, kein CDN, kein Framework. |
| `bridge.mjs` | Node-Server (Node 18+): liest Shelly 3EM im LAN, fragt GoodWe (SEMS) und Anker Solix ab, normalisiert zu einem JSON, cached 4 s und liefert Dashboard, Manifest und Icons gleich mit aus. |
| `config.example.json` | Vorlage für Zugangsdaten. Nach `config.json` kopieren (steht in `.gitignore`). |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA-Teile: installierbar und offline-fähig, sobald die Seite über HTTPS läuft. |
| `android/` | WebView-Hülle als Android-App (Java, ohne Fremdbibliotheken, Gradle 8.7 / AGP 8.5, minSdk 23). |
| `.github/workflows/` | `pages.yml` veröffentlicht die Web-Dateien, `android.yml` baut das APK. |

Weil die Bridge das Dashboard selbst ausliefert, gibt es keine CORS-Probleme: Tablet und Daten kommen vom selben Origin.

## Warum eine Bridge und nicht alles im Browser?

- Das Tablet darf GoodWe (SEMS) und Anker Solix nicht direkt aufrufen: fremde Origin, CORS, und die Cloud-APIs brauchen Login-Tokens.
- Der Shelly 3EM antwortet im LAN ohne CORS-Header, ein `fetch` aus dem Browser scheitert.
- Die Bridge hält die Zugangsdaten an einer Stelle und liefert immer dieselbe, stabile JSON-Struktur – auch wenn eine Quelle ausfällt (dann kommt der letzte bekannte Wert plus Fehler-Flag).

Die Bridge muss deshalb im Heimnetz laufen (Raspberry Pi, NAS, Mini-PC, Heimserver) und den Shelly 3EM per LAN erreichen können.

## Schnellstart

```bash
cp config.example.json config.json
# config.json anpassen: shelly.url, goodwe (SEMS), anker
node bridge.mjs
```

Auf dem Tablet im Browser öffnen: `http://<IP-des-Rechners>:8080`

Das Dashboard startet im Demo-Modus. Unter ⚙ die Bridge-URL eintragen (`http://<IP>:8080/api/solar`, ist bei gleichem Server schon vorbelegt), Demo-Modus aus, „Testen“ drücken, „Speichern“.

Port ändern: `config.port` oder Umgebungsvariable `SOLARHUB_PORT`. Bindung: `config.host` (Standard `0.0.0.0`, damit das Tablet zugreifen kann) oder `SOLARHUB_HOST`.

## Online-Version (GitHub Pages)

Jeder Push auf `main` löst `.github/workflows/pages.yml` aus. Der Workflow kopiert **nur** die Web-Dateien (`index.html`, `manifest.webmanifest`, `sw.js`, `icons/`) in ein Artefakt und deployt das nach Pages – Bridge, Android-Projekt und README landen nicht im Netz.

Adresse: `https://marvinadam412-star.github.io/Solar-Dashboard/`

Wichtig: Auf Pages läuft die Seite über HTTPS und **darf deine LAN-Bridge nicht abfragen** (Mixed Content). Dort bekommst du den Demo-Modus als Schaufenster; die Test-Schaltfläche im Einstellungsdialog warnt jetzt ausdrücklich, statt still zu scheitern. Für echte Werte von unterwegs: siehe Tailscale unten.

## APK bauen

`.github/workflows/android.yml` baut bei jedem Push auf `android/**` und per „Run workflow“ ein Debug-APK und legt es als Artefakt `solarhub-tablet-apk` ab. Wird ein Release veröffentlicht, hängt der Workflow das APK zusätzlich an das Release.

Installation: Artefakt herunterladen, auf dem Tablet „Unbekannte Quellen“ erlauben, APK öffnen.

Was die App tut:

- Vollbild-WebView auf die Dashboard-Adresse, kein Actionbar, Systemleisten ausgeblendet
- Bildschirm bleibt an (`FLAG_KEEP_SCREEN_ON`), Querformat
- Zahnrad oben rechts (blass) öffnet die Adresseingabe, gespeichert in `SharedPreferences`
- Zurück-Taste navigiert im Verlauf, zweimal drücken beendet die App

Startadresse fest einbacken – ohne Code anzufassen:

1. Repo → **Actions** → Workflow **APK** → *Run workflow*
2. `startUrl` ausfüllen, z. B. `http://192.168.1.50:8080/`
3. optional `lockSettings` = true, dann ist das Zahnrad unsichtbar (Langdruck oben rechts öffnet die Adresseingabe weiterhin)
4. Starten, Artefakt herunterladen

Dauerhaft statt pro Build: Repo → **Settings → Secrets and variables → Actions → Variables** → `SOLARHUB_START_URL` (und optional `SOLARHUB_LOCK_SETTINGS=true`) anlegen. Diese Werte gelten dann auch für Release-Builds, Inputs am Workflow haben Vorrang.

Lokal identisch:

```bash
cd android
gradle assembleDebug -PsolarhubUrl=http://192.168.1.50:8080/ -PsolarhubLockSettings=true
```

Ohne Property gilt der Default aus `android/app/build.gradle.kts` (`http://192.168.1.50:8080/`), jederzeit änderbar in der Adresseingabe der App.

**Bewusst nicht eingebaut:** Zugangsdaten. Das APK ist ein ZIP und damit auspackbar; SEMS-Passwort oder Shelly-Zugang darin wären in einem öffentlichen Release für jeden lesbar. Die Logins gehören in `config.json` auf dem Bridge-Rechner, die App braucht nur dessen Adresse.

Ehrliche Grenzen:

- **Autostart nach dem Booten**: `BootReceiver` ist enthalten, aber Android 10+ blockiert Hintergrundstarts von Activities. Zuverlässig wird das erst als Gerätebesitzer/Launcher. Für Wandtablets bleibt Fully Kiosk Browser die robustere Wahl.
- **Debug-Signatur**: Das Artefakt ist mit dem Debug-Key signiert – installierbar, aber nicht release-tauglich. Für ein Release-APK braucht es einen eigenen Keystore und eine Signing-Konfiguration im Workflow.
- **Kein lokaler Build hier**: Im Sandbox gibt es kein Android SDK, der erste echte Gradle-Lauf passiert in Actions. Wenn dort etwas bricht, sehe ich es im Log und korrigiere es.

## Live-Daten von unterwegs (Tailscale)

Wer das Dashboard nicht nur im Heimnetz, sondern auch unterwegs mit echten Werten sehen will, ohne einen Port im Router zu öffnen:

1. Tailscale auf dem Bridge-Rechner und auf dem Tablet installieren, beide im selben Tailnet.
2. Auf dem Rechner `tailscale cert <name>.ts.net` (oder HTTPS in der Admin-Konsole aktivieren) – damit bekommt die Bridge eine echte Let's-Encrypt-Adresse.
3. Die Bridge hinter diesen HTTPS-Endpunkt legen (Reverse Proxy oder Tailscale Serve) und im Dashboard als Bridge-URL eintragen.

Damit ist der Mixed-Content-Blocker weg, die Seite wird als PWA installierbar, und trotzdem bleibt die Bridge aus dem offenen Internet heraus.

## Quellen konfigurieren

### Shelly 3EM (lokal, keine Cloud nötig)

```json
"shelly": { "url": "http://192.168.1.60" }
```

Die Bridge erkennt das Gerät selbst:

- Gen2/Gen3 (Pro 3EM, 3EM Gen3): `GET /rpc/Shelly.GetStatus` → Komponente `em:0`
- Fallback: `GET /rpc/EM.GetStatus?id=0`
- Gen1 3EM: `GET /status` → `emeters[]`

Wichtig auf dem Gerät: feste IP bzw. DHCP-Reservierung. Zählerstände werden von Wh nach kWh umgerechnet.

### GoodWe über SEMS+ (Cloud, inoffiziell)

SEMS+ ist das neuere Portal unter `semsplus.goodwe.com`. Es ist regional getrennt – die Region steht in der `config.js` des Portals, der API-Host ist eine eigene Subdomain:

| Region | API-Host |
| --- | --- |
| eu | `https://eu-semsplus.goodwe.com` |
| cn | `https://cn-semsplus.goodwe.com` |
| au | `https://au-semsplus.goodwe.com` |
| hk | `https://hk-semsplus.goodwe.com` |
| us | `https://us-semsplus.goodwe.com` |

```json
"goodwe": {
  "mode": "semsplus",
  "base": "https://eu-semsplus.goodwe.com",
  "account": "deine@mail.de",
  "password": "…",
  "plantId": "8f3c1e2a-…"
}
```

Ablauf: `POST /auth/cross-login` mit `account` und `pwd`, wobei das Portal das Passwort nur mit `Base64(UTF-8)` maskiert – nicht wirklich verschlüsselt. Die Antwort liefert `token` und `uid`; damit wird `POST /stations/simple-query` abgefragt und die Anlage über die `plantId` herausgesucht.

Die **Plant-ID** steht in der Adresse der Anlagen-Detailseite als Base64-Parameter. Dekodiert ergibt er unter anderem `stationId` – genau die UUID gehört in `plantId`.

### Login vorab prüfen (ohne Dashboard, ohne config.json)

`sems-check.mjs` prüft ausschließlich die Anmeldung – direkt im Terminal:

```bash
node sems-check.mjs
```

E-Mail und Passwort werden abgefragt, das Passwort ohne Anzeige. Das Skript sagt, ob der Login durchgeht, listet alle Anlagen mit Plant-ID und alle Zahlenfelder (daraus wird später die PV-Kachel gespeist) und gibt den fertigen `config.json`-Block aus. Es speichert nichts und spricht nur mit GoodWe.

- andere Region: `--region cn|au|hk|us`
- anderer Host: `--base https://…`
- ohne Rückfragen: `--email … --password …` bzw. `SEMS_PASSWORD`

Feldnamen sind über `map` überschreibbar, falls GoodWe die Antwort umbenennt:

```json
"map": { "pv": ["power", "currentPower", "pac"], "day": ["todayEnergy"], "total": ["totalEnergy"], "soc": ["batterySoc"] }
```

### GoodWe über das klassische SEMS (Fallback)

Ältere Konten liegen auf `www.semsportal.com`. Dafür gibt es den zweiten Modus:

```json
"goodwe": {
  "mode": "sems",
  "base": "https://www.semsportal.com",
  "account": "deine@mail.de",
  "password": "…",
  "plantId": "…"
}
```

Ablauf: `Common/CrossLogin` liefert Token, danach `GetMonitorDetailByPowerstationId` für die Anlage. Gelesen werden `in_pac` (PV-Leistung), `e_day`, `e_total`, optional Batteriefelder.

Beide Wege sind nicht offiziell dokumentiert und können sich ändern. Wenn GoodWe etwas umstellt, landet die Ursache im Feld `sources.goodwe.error` – inklusive der Antwort, die der Server tatsächlich geschickt hat, aber ohne Token oder Passwort im Klartext.

### Anker Solix

Anker bietet keine offizielle, dokumentierte Schnittstelle. Statt eine Endpunkt-URL zu raten, ist die Quelle generisch als **Feld-Mapping** umgesetzt:

```json
"anker": {
  "url": "http://127.0.0.1:8787/solix",
  "root": "data",
  "map": { "soc": "battery_soc", "power": "charge_power", "pv": "solar_power", "capacityWh": 5120 }
}
```

- `url`: beliebige HTTP-Quelle, die JSON liefert (z. B. ein kleines Python-Skript auf Basis von `anker-solix-api`, das die Solarbank per MQTT/Cloud liest und als JSON weiterreicht).
- `root`: optionaler Pfad ins JSON, z. B. `data`
- `map`: Zielschlüssel → Pfad in der Antwort. Feste Zahlen sind erlaubt (`"capacityWh": 5120`).
- Zielschlüssel: `soc` (%), `power` (W, **positiv = laden**), `pv` (W Solarbank-Eingang), `capacityWh`.

Solange `anker.url` leer ist, blendet das Dashboard die Speicherwerte nicht aus, sondern zeigt sie als nicht verfügbar – die übrigen Quellen laufen weiter.

## JSON-Vertrag (falls du selbst liefern willst)

`GET /api/solar` liefert:

```json
{
  "ts": 1780000000,
  "demo": false,
  "goodwe": { "pv": 4230, "day": 12.4, "total": 5821.3 },
  "anker":  { "soc": 78, "power": 1200, "pv": 900, "capacityWh": 5120 },
  "grid": {
    "total": 1250,
    "phases": [
      { "label": "L1", "power": 420, "voltage": 231.2, "current": 1.9 },
      { "label": "L2", "power": 410, "voltage": 229.8, "current": 1.8 },
      { "label": "L3", "power": 420, "voltage": 232.4, "current": 1.9 }
    ],
    "energyImport": 12345.7,
    "energyExport": 2345.7
  },
  "house": 2100,
  "sources": {
    "shelly": { "ok": true, "age": 0 },
    "goodwe": { "ok": true, "age": 2 },
    "anker":  { "ok": false, "age": 41, "error": "HTTP 500 …" }
  }
}
```

Vorzeichen-Konvention: **`grid.total` positiv = Netzbezug, negativ = Einspeisung.** `anker.power` positiv = laden, negativ = entladen. Alle Leistungen in Watt, Zähler in kWh. `house` ist optional; fehlt es, rechnet das Dashboard `pv − battery + grid`.

Das Dashboard ist tolerant gegenüber fehlenden Feldern und kennt zusätzlich das flache Altschema der ersten Version (`pvPower`, `houseLoad`, `gridPower`, `batterySoC`, `batteryPower`, `batteryCapacity`, `dayYield`, `totalYield`). Achtung: dort bedeutete ein positives `gridPower` Einspeisung – die Bridge dreht das Vorzeichen entsprechend um.

## Dashboard bedienen

- **Kopfzeile**: Datum, Uhr, drei Quellen-Chips (grün = ok, orange = veraltet, rot = Fehler), Vollbild, Einstellungen.
- **Kacheln**: PV-Leistung (GoodWe + Anker) mit Tagesertrag, Netz-Saldo bzw. Einspeisung, Speicher-SoC mit Ladeleistung, Hausverbrauch mit Autarkie.
- **Energiefluss**: PV oben, unten Netz ↔ Haus ↔ Speicher; gestrichelte Linien laufen und drehen die Richtung, wenn Energie in die andere Richtung fließt.
- **Anker-Solix-Karte**: SoC, kWh von kWh, Lade-/Entladeleistung, PV-Eingang.
- **Bilanz heute**: Autarkie und Eigenverbrauch als Ringe (Momentanwerte aus PV, Verbrauch und Netzsaldo).
- **Tagesverlauf**: PV-Fläche und Verbrauchslinie. Im Demo-Modus aus der Simulation, live aus selbst gesammelten Messpunkten (5-Minuten-Raster, im `localStorage`, tagesweise).
- **Shelly 3EM**: pro Phase ein Balken um die Nulllinie (rechts = Bezug, links = Einspeisung), darunter Spannung und Strom, unten Tageszähler.
- **Einstellungen**: Demo-Modus, Bridge-URL mit Testfunktion, Abfrageintervall (2/5/10/30 s), Display-Dimmen nach 3 Minuten.

Kiosk-Tipps fürs Tablet:

- **Fully Kiosk Browser** (oder Chrome im Vollbild): Start-URL `http://<IP>:8080`, „Keep screen on“, Autostart nach Boot, ggf. Bildschirm-aus-Zeit des Systems hochsetzen.
- Das Dashboard fordert selbst ein `Wake Lock` an, wo der Browser das unterstützt.
- Querformat 1280×800 ist die Zielgröße; unter 1024 px Breite skaliert das Raster, unter 760 px wird es scrollbar (Hochformat-Notbetrieb).
- Feste IP für das Tablet und die Bridge im Router eintragen, sonst wandert die URL.

## Sicherheit

- Die Bridge hat **keine Authentifizierung**. Sie gehört ins Heim-LAN und nicht ins offene Internet – keinen Port weiterleiten, kein DynDNS-Durchstich.
- `config.json` enthält SEMS-Zugangsdaten im Klartext. Datei mit `chmod 600` schützen, nicht in ein öffentliches Repo legen.
- Eingehende Aufrufe sind auf `GET /`, `GET /api/solar`, `GET /api/health` beschränkt; `config.json` wird nicht ausgeliefert.

## Fehlersuche

| Symptom | Ursache |
| --- | --- |
| Chip rot, „Fehler“ | Quelle in `config.json` falsch oder Gerät aus. Details im Feld `error` von `/api/solar`. |
| `503 keine Datenquelle erreichbar` | Alle Quellen down – Netzwerk, IPs, Zugangsdaten prüfen. |
| Shell zeigt „Nicht erkannt (weder Gen1 noch Gen2)“ | Falscher Port/Schema; `http://IP/rpc/Shelly.GetStatus` im Browser testen. |
| Werte stehen, Chip orange | Eine Quelle liefert verzögert; die Bridge liest solange den letzten Wert (Feld `age` = Alter in Sekunden). |
| SEMS-Login ohne Token | Zugangsdaten oder `base` (Region) falsch. |
| Tagesverlauf leer | Im Live-Modus sammelt das Dashboard erst Messpunkte, nach wenigen Minuten ist die Kurve da. |

## Getestet

- Bridge gegen simulierte Geräte: Shelly Gen2 (`em:0`), Shelly Gen1 (`/status`), SEMS-Login + Anlagenabruf, Anker-Feld-Mapping; Wh→kWh-Umrechnung; Teilausfall behält letzte Werte, Totalausfall → 503; `index.html` wird ausgeliefert, CORS-Header gesetzt.
- Dashboard-JS in einer DOM-Attrappe mit steuerbarer Uhr: Energiebilanz stimmt über den Tag (PV, Speicher, Netz, Haus), Phasensummen entsprechen dem Saldo, SoC bleibt in 0–100 %, Speicher lädt mittags und entlädt abends, Live-Daten aus echtem Bridge-JSON werden korrekt übernommen, Ausfall markiert Daten als veraltet und füllt die Anzeige nicht mit Nullen, Wiederverbindung räumt den Status ab, leere/kaputte Antworten werfen keine Exception.
- Bridge liefert `manifest.webmanifest`, `sw.js` und Icons mit korrektem Content-Type aus; `config.json` bleibt mit 404 verborgen.
- Beide Workflows sind gültiges YAML, Manifest gültiges JSON, Android-Manifest und Drawable wohlgeformtes XML, Icon-PNGs (192/512) gerendert und geprüft.
- Nicht getestet: echter Gradle-Build und Installation auf dem Tablet (kein Android SDK im Sandbox), echtes Rendering im Browser sowie echte SEMS-/Anker-Konten.
