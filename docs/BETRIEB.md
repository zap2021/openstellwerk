# Betrieb, Update und Zugriff

[Zurück zur Übersicht](../README.md)

## Dauerbetrieb (z. B. Raspberry Pi 3 ohne Bildschirm)

```bash
npm ci
npm run build                                   # Oberfläche einmal bauen (apps/web/dist)
NODE_ENV=production HOST=0.0.0.0 OPENSTELLWERK_PASSWORD='…' npm start
```

Ein einziger Node-Prozess liefert Oberfläche, API und WebSocket auf Port 3001 aus (rund 90 MB RAM). Bedient wird im Browser eines anderen Geräts: `http://<adresse-des-pi>:3001`.

| Variable | Bedeutung |
|---|---|
| `HOST`, `PORT` | Bindeadresse und Port (Standard `127.0.0.1:3001`) |
| `OPENSTELLWERK_PASSWORD` | Gemeinsames Passwort. **Pflicht**, sobald `HOST` nicht `127.0.0.1` ist – ohne startet der Server nicht (bewusst offen: `OPENSTELLWERK_ALLOW_OPEN=1`) |
| `DATA_DIR` | Ordner für Lokliste, Kameras und Gleisbild (Standard `apps/server/data`) |
| `LOG_LEVEL` | Standard `warn` bei `NODE_ENV=production` (schont die SD-Karte), sonst `info` |
| `TLS_CERT`, `TLS_KEY` | Pfade zu Zertifikat und Schlüssel: der Server spricht dann selbst HTTPS und lädt erneuerte Dateien ohne Neustart nach |
| `TRUST_PROXY=1` | Hinter einem Proxy (Caddy, nginx): `X-Forwarded-*` auswerten |
| `OPENSTELLWERK_REQUIRE_HTTPS=1` | Anmeldung über unverschlüsseltes HTTP ablehnen |
| `OPENSTELLWERK_MIN_PASSWORD` | Mindestlänge der Passwörter (Standard 3), z. B. `8` |
| `OPENSTELLWERK_MQTT_URL` | Fremder MQTT-Broker, `mqtt://host:1883` oder `mqtts://host:8883`, ohne Name und Passwort. Der eingebaute Broker (siehe [Module über MQTT anmelden](KAMERA-UND-MODULE.md#module-über-mqtt-anmelden)) bleibt dann aus. |
| `OPENSTELLWERK_MQTT_USER`, `OPENSTELLWERK_MQTT_PASSWORD` | Zugang zum fremden Broker, falls er einen verlangt |

Installationen aus der Zeit vor der Umbenennung (bis 0.4.1) laufen weiter: Wo eine Variable `OPENSTELLWERK_…` fehlt, gilt die gleichnamige mit dem alten Präfix `Z21_…`. Sicherungsdateien aus dieser Zeit lassen sich weiter einspielen.

### Raspberry Pi: Installation per Kommandozeile

**Neu am Raspberry Pi?** Die Schritt-für-Schritt-Anleitung von der leeren SD-Karte bis zur ersten Fahrt steht in [INSTALLATION-RASPBERRY-PI.md](INSTALLATION-RASPBERRY-PI.md).

Voraussetzungen sind Raspberry Pi OS (ARM64/64 Bit oder ARMv7/32 Bit), Internetzugang, `sudo`, systemd und ein Projekt-Checkout auf dem Pi. Im Projektverzeichnis ausführen:

```bash
sudo bash deploy/install-raspberry-pi.sh
```

Das Skript fragt interaktiv nach einem Passwort (druckbare ASCII-Zeichen), installiert fehlende Hilfsprogramme und bei Bedarf Node.js 22 passend zur Architektur, kopiert das Projekt nach `/opt/openstellwerk`, baut die Oberfläche und aktiviert den systemd-Dienst. Die Konfiguration liegt in `/etc/openstellwerk.env`, die Anwendungsdaten liegen in `/var/lib/openstellwerk`. Anschließend `http://<adresse-des-pi>:3001` im Browser öffnen. `npm ci` und der Build können auf einem Pi 3 einige Minuten dauern.

Das Skript ist für eine **Erstinstallation** gedacht: Es überschreibt weder eine vorhandene Installation noch eine bestehende Konfiguration oder Dienstdatei. Nach einem Fehler bleiben bereits angelegte Dateien zur Prüfung erhalten; für einen erneuten Versuch müssen diese gezielt geprüft und gegebenenfalls entfernt werden. Bestehende Daten in `/var/lib/openstellwerk` werden nicht gelöscht.

```bash
sudo systemctl status openstellwerk      # Dienststatus
sudo journalctl -u openstellwerk -f      # Protokoll
sudo systemctl restart openstellwerk     # nach Konfigurationsänderungen
```

Bei Netzwerkkameras einen kleinen Stream (Substream) wählen, jedes Bild läuft durch den Pi.

**HTTPS (optional):** Ohne HTTPS ist das Passwort im Netz mitlesbar. Let's Encrypt stellt nur für einen öffentlichen Domainnamen aus, nicht für `192.168.x.x`.
- *Empfohlen:* Caddy davor, siehe `deploy/Caddyfile`. Caddy holt und erneuert das Zertifikat selbst; mit der DNS-Bestätigung (DNS-01) muss kein Port aus dem Internet erreichbar sein.
- *Ohne Proxy:* Zertifikat z. B. mit certbot holen und `TLS_CERT=/etc/letsencrypt/live/<domain>/fullchain.pem`, `TLS_KEY=…/privkey.pem` setzen (der Dienst-Benutzer braucht Leserechte). Geht auch mit einem selbst erstellten Zertifikat.

Als systemd-Dienst läuft OpenStellwerk auf einem Raspberry Pi mit Raspbian 12 (ARMv7). Das Installationsskript ist auf einem frisch aufgesetzten Pi noch nicht durchgespielt.

### Systemstatus

Verwaltung → Verbindung → Systemstatus (nur Admin) zeigt den Zustand des Rechners, auf dem OpenStellwerk läuft: Prozessorauslastung (gesamt und je Kern), Last, Temperatur, Arbeitsspeicher und Auslagerung, Größe und Füllstand der Datenträger bzw. der SD-Karte, Netzwerkadressen, Laufzeit und auf dem Raspberry Pi einen Hinweis auf Unterspannung oder Drosselung. Die Werte stammen aus dem Betriebssystem (`/proc`, `/sys`) und werden alle 3 Sekunden aufgefrischt, solange die Seite offen ist; `GET /api/system` liefert sie als JSON.

### Version und Update

Die installierte Version steht im Menü der Kopfzeile, auf breiten Bildschirmen auch neben „OpenStellwerk“ (z. B. `v0.16.1`) und über `GET /api/version`. Sie kommt aus dem `version`-Feld der `package.json`; Releases sind Git-Tags der Form `vX.Y.Z` mit einem GitHub-Release im öffentlichen Repository `zap2021/openstellwerk`.

**Update aus der Oberfläche** (Verwaltung → Verbindung → Update, nur Admin). Der Server fragt GitHub alle 12 Stunden nach dem neuesten Release; Admins sehen dann oben „Update vX.Y.Z“. Die Seite zeigt die Release-Notizen und spielt die Version auf Knopfdruck ein:

1. Archiv des Release-Tags laden und in einen Arbeitsordner entpacken (`<Datenordner>/update/staging`)
2. dort `npm ci` und `npm run build`
3. Probelauf: Die neue Version startet auf einem freien Port mit leerem Datenordner und muss antworten
4. die laufende Installation nach `<Datenordner>/update/previous` sichern
5. die neue Version einspielen und den Prozess beenden; systemd startet ihn neu (`Restart=on-failure`)

Scheitert ein Schritt vor 5, bleibt die laufende Installation unberührt und die Seite zeigt den Grund. Die Anwendungsdaten werden nie angefasst. Solange Fahrstraßen angefordert sind oder eine Zielfahrt, eine Fahrplanfahrt oder eine Messreihe läuft, startet kein Update. Alles läuft als Dienstbenutzer, ohne root; auf einem Raspberry Pi 3 dauert es einige Minuten.

Einstellungen in `/etc/openstellwerk.env` (danach `sudo systemctl restart openstellwerk`):

| Variable | Bedeutung |
|---|---|
| `OPENSTELLWERK_UPDATE_REPO` | GitHub-Repository „besitzer/name“, Standard `zap2021/openstellwerk` (nur für einen eigenen Fork nötig). Ein alter Eintrag `sebastian/z21-web` wird ignoriert. |
| `OPENSTELLWERK_UPDATE_TOKEN` | Optional und für Update und Prüfung nicht nötig, das Repository ist öffentlich; ein ungültiges (z. B. altes) Token wird dabei übergangen. |
| `OPENSTELLWERK_FEEDBACK_TOKEN` | Nur für Betreiber mit eigener Forgejo-Instanz: Zugriffstoken für den Knopf „Problem melden“ (Berechtigung „Issue: Lesen und Schreiben“). Ohne Token bleibt „Text kopieren“; den Text kannst du als [Issue auf GitHub](https://github.com/zap2021/openstellwerk/issues) einstellen. |
| `OPENSTELLWERK_FEEDBACK_URL`, `OPENSTELLWERK_FEEDBACK_REPO` | Forgejo-Instanz und Repository für die Meldungen. Der Standard zeigt auf die nicht öffentliche Instanz des Projekts; GitHub geht hier nicht. |
| `OPENSTELLWERK_UPDATE_CHECK=0` | keine regelmäßige Prüfung (die Seite kann weiter von Hand prüfen) |

**Zurück zur vorherigen Version**, falls die neue nach dem Neustart Ärger macht (über SSH):

```bash
sudo systemctl stop openstellwerk
sudo rsync -a --delete /var/lib/openstellwerk/update/previous/ /opt/openstellwerk/
sudo chown -R openstellwerk: /opt/openstellwerk && sudo systemctl start openstellwerk
```

**Vorsicht beim Rückgang auf eine Version vor 0.16, wenn im Gleisbild der Melder „Kamera“ vorkommt:** Diese Versionen kennen ihn nicht, starten deshalb mit leerem Gleisbild und löschen dabei die Standorte aller Züge. Entferne vorher die Kameramelder im Gleisbild und speichere, oder sichere den Datenordner (`sudo cp -a /var/lib/openstellwerk /var/lib/openstellwerk-sicherung`). Startet die alte Version schon mit leerem Gleisbild, speichere dort keines: Solange du das nicht tust, bleibt die Datei `layout.json` erhalten und gilt nach dem Update wieder. Die Zugstandorte trägst du dann neu ein.

**Update von Hand** (ohne Zugriff des Pi auf GitHub); die Daten in `/var/lib/openstellwerk` und `/etc/openstellwerk.env` bleiben unberührt:

```bash
# auf dem Rechner mit dem Checkout (neue Version ausgecheckt, z. B. git checkout v0.16.1)
rsync -az --delete --exclude=.git --exclude=node_modules --exclude='*/node_modules' --exclude='*/dist' ./ <pi>:/tmp/openstellwerk-new/

# auf dem Pi
sudo tar -czf ~/openstellwerk-backup-$(date +%Y%m%d).tgz --exclude=node_modules -C / opt/openstellwerk var/lib/openstellwerk   # Sicherung
sudo rsync -a --delete --exclude=node_modules --exclude='*/node_modules' --exclude='*/dist' /tmp/openstellwerk-new/ /opt/openstellwerk/
sudo chown -R openstellwerk: /opt/openstellwerk && sudo systemctl stop openstellwerk
sudo runuser -u openstellwerk -- env PATH="/opt/openstellwerk-node/bin:/usr/bin:/bin" bash -c 'cd /opt/openstellwerk && npm ci && npm run build'
sudo systemctl start openstellwerk && sudo journalctl -u openstellwerk -n 20 --no-pager
```

(`/opt/openstellwerk-node/bin` gilt, wenn das Skript Node.js selbst installiert hat; sonst den Pfad des systemweiten Node verwenden.)

### Als App auf dem Handy oder Tablet

Am Rechner öffnet das Menü rechts in der Kopfzeile **Handy verbinden**: ein QR-Code mit der Adresse der Oberfläche. Er enthält nur die Adresse, nie Passwort oder Anmeldung, und entsteht im Browser. Das Handy muss im selben Netz sein. Lauscht der Server nur auf dem eigenen Rechner (`HOST=127.0.0.1`), steht dort stattdessen ein Hinweis.

Die Seite bringt ein App-Icon und ein Web-Manifest mit. Auf **iOS/iPadOS** in Safari „Teilen → Zum Home-Bildschirm“: Die Oberfläche startet dann ohne Browserleisten, auch ohne HTTPS. Unter **Android** legt Chrome ohne HTTPS nur ein Lesezeichen mit Icon an; als eigenständige App lässt sie sich erst mit HTTPS und einem gültigen Zertifikat installieren (siehe „HTTPS“ oben, am einfachsten mit Caddy). In jedem Browser schaltet das Menü der Kopfzeile auf **Vollbild**.

### Zugriff und Diagnose

- **Kameras:** Benutzer ohne Admin-Rolle sehen das Bild, aber weder Adresse noch Zugangsdaten. Ausnahme ist der Typ „Webseite“: Die Seite lädt jeder Browser selbst und braucht dafür die Adresse.
- **Ohne Anmeldung** lehnt der Server Befehle ab, die ein Browser im Namen einer fremden Webseite schickt. Aufrufe aus Skripten (ohne `Origin`) funktionieren weiter. Ein Reverse Proxy muss dann den ursprünglichen `Host` durchreichen (Caddy tut das von selbst).
- **Diagnose-Anzeigen** (RailCom, LocoNet, Melder …) bleiben an, solange sie auf irgendeinem Gerät offen sind. Rohdaten bekommt nur, wer die Seite „Rohdaten“ ansieht.
- **Datensicherung:** Eine Datei darf beim Wiederherstellen höchstens 64 MB groß sein.

## Benutzer und Rollen

Zugriff mit **Benutzername und Passwort**, zwei Rollen:

| Rolle | Darf |
|---|---|
| **Benutzer** | Fahren, Weichen und Signale schalten, Licht schalten und dimmen, Fahrstraßen anfordern, Zielfahrten starten, Nothalt, Fahrplan und Stellwerk ansehen, Lok-Bilder ändern, eigenes Profil (Anzeigename, Passwort) und eigene Erfolge |
| **Admin** | zusätzlich die ganze Verwaltung: Benutzer, Gleisbild, Plan der Anlage und Lichtgeräte, Regeln, Züge, Fahrplan, Kameras und Kamerazonen, CV-Programmierung, Netzwerk, MQTT-Zugänge, Datensicherung, Automatismen, Zurücksetzen der Erfolge |

- **Erster Start:** Gibt es keine `users.json` und ist `OPENSTELLWERK_PASSWORD` gesetzt, entsteht der Admin `admin` mit diesem Passwort (einmalige Neuanmeldung). Danach gilt das Konto; `OPENSTELLWERK_PASSWORD` wird nicht mehr zum Anmelden benutzt. Läuft der Server nur lokal ohne Passwort und ohne Konten, ist alles offen wie bisher; das erste in der Verwaltung angelegte Konto wird Admin und schaltet die Anmeldung ein.
- **Verwaltung → Anlage → Benutzer** (Admin): anlegen, Rolle ändern, sperren, Passwort setzen, löschen. Der letzte aktive Admin lässt sich nicht löschen, sperren oder herabstufen. Rollenwechsel und Sperren wirken sofort.
- **Passwörter** (mindestens 3 Zeichen; mit `OPENSTELLWERK_MIN_PASSWORD=8` in `/etc/openstellwerk.env` strenger, empfohlen sobald der Server von außen erreichbar ist) liegen nur als scrypt-Hash in `users.json`. Wer sein Passwort ändert, meldet alle anderen Geräte ab. Fehlversuche werden gebremst.
- **Rechte** prüft der Server (`apps/server/src/roles.ts`): Standard ist *Admin*, nur ausdrücklich freigegebene Routen sind für Benutzer offen. Die Oberfläche blendet die Verwaltung für Benutzer nur zusätzlich aus.
- **Erfolge je Benutzer:** Anfahren, Halten und Nothalt zählen für den Benutzer, der der Lok zuletzt (bis 15 s vorher) einen Fahrbefehl gegeben hat, und immer auch für die Anlage. Fahrplanfahrten zählen für die Anlage. Die Abfahrtstafel nennt den Benutzer beim Freischalten. Profil mit eigenen Erfolgen und Rangliste unter dem Namen oben rechts.
- **Datensicherung** enthält die Konten mit Passwort-Hashes; Wiederherstellen verlangt mindestens einen aktiven Admin in der Datei.

## Erfolge

Eine kleine Wertung **pro Anlage** (zusätzlich je Benutzer, siehe „Benutzer und Rollen“). Gezählt wird serverseitig: Anfahren und Halten einer Lok, Lok-Nothalt und abgeschlossene Fahrplanfahrten. Beispiele: „Anfahrer“ (zehnmal anfahren), „Fahrdienstleiter“ (zehn Fahrplanfahrten). Die Liste mit Fortschritt steht unter **Verwaltung → Anlage → Erfolge**; dort lässt sich die Wertung auch zurücksetzen. Wird ein Erfolg freigeschaltet, blendet die Abfahrtstafel (`#/anzeige`) ihn 15 Sekunden lang groß ein. Gespeichert in `achievements.json`; Erfolge und Zähler sind Teil der Datensicherung.

## Datensicherung

Unter **Verwaltung → Anlage → Datensicherung** lädst du alles herunter, was du in der Oberfläche pflegst und was nicht in der Z21 gespeichert ist:

- **Loks:** Namen, Funktionsbezeichnungen und von Hand ergänzte Loks
- **Gleisbild:** Felder, Blöcke und Fahrstraßen
- **Züge und Fahrplan:** Züge (ohne Standort), Fahrten und Verspätungsgrenze
- **Lok-Bilder:** die kleinen Bilder der Loks (standardmäßig dabei, über „Lok-Bilder einschließen“ abwählbar); die Datei wird dadurch etwas größer
- **Automatismen** der Loks, **Regeln der Anlage**, **Kennlinien** (Einmessen), gesicherte **CV-Werte** und **Erfolge** mit Zählern
- **Licht:** Plan der Anlage und Lichtgeräte (nicht, was gerade leuchtet)
- **Benutzer** mit Rollen und Passwort-Hashes (Wiederherstellen verlangt mindestens einen aktiven Admin)
- **Kameras:** Kamera-Passwörter nur, wenn du sie ausdrücklich einschließt (sie stehen dann im Klartext in der Datei)
- **Kamerazonen** (nur zusammen mit ihren Kameras oder wenn es diese schon gibt); **MQTT-Zugänge** sind nicht dabei

Beim Wiederherstellen wählst du die Teile einzeln aus. Alles wird vorher geprüft; ist ein Teil fehlerhaft, ändert sich nichts. Das Gleisbild lässt sich nicht ersetzen, solange Fahrstraßen angefordert sind. Fahrzustand, Weichenlagen, CVs, Uhr und Netzwerk-Einstellungen liegen in der Z21 selbst und gehören nicht dazu. Das Gleisbild allein kannst du weiter im Editor exportieren und importieren.
