# OpenStellwerk

Projektseite: <https://openstellwerk.de> · Quellcode, Releases und Issues: <https://github.com/zap2021/openstellwerk> · Kontakt: <mail@openstellwerk.de>

Freie Modellbahnsteuerung im Browser für Zentralen mit Z21-LAN-Protokoll: Fahren, Stellwerk mit gesicherten Fahrstraßen, Fahrplan und Verwaltung. Ersetzt außerdem die meisten Funktionen der `Z21_Maintenance.exe` (Windows/Delphi). Läuft auf macOS, Linux und Windows mit Node.js ab 22.19.

OpenStellwerk ist ein privates Projekt und kein Produkt von Roco, Fleischmann oder der Modelleisenbahn GmbH und wird von ihnen nicht unterstützt. „Z21“ ist eine Marke ihres Inhabers und steht hier nur für das Gerät und sein öffentlich dokumentiertes LAN-Protokoll. Bis Version 0.4.1 hieß das Projekt „z21-web“.

## Architektur

```
Browser (React/Vite)  ──HTTP + WebSocket──▶  Node-Server (Fastify)  ──UDP :21105──▶  Z21
                                                  │                  ──Serial (später)──▶ zLink-USB
                                                  └── @openstellwerk/protocol (Codec, ohne I/O)
```

Ein Browser kann weder UDP noch zuverlässig serielle Ports ansprechen (Web Serial gibt es nicht in Safari/Firefox). Deshalb übernimmt ein lokaler Node-Server die Hardware-Anbindung; die Oberfläche läuft im Browser und ist damit auch auf Tablet/Handy am Anlagenrand nutzbar.

| Paket | Inhalt |
|---|---|
| `packages/z21-protocol` | Frames, XOR-Checksummen, Befehle, Antwort-Parser. Reines TypeScript, ohne I/O, mit Tests. |
| `packages/interlocking` | Stellwerkslogik (Sicherung): Zustandsautomat für Fahrstraßen mit Verriegelung, Belegtprüfung und Auflösung. Rein, ohne I/O, mit Tests. |
| `packages/scenery` | Plan der Anlage und seine Lichter: Datenmodell, Prüfung, Verteilung der Räume auf Fenster. Rein, ohne I/O, mit Tests. |
| `packages/z21-simulator` | Z21 in Software (UDP). Entwicklung und Tests ohne Hardware. |
| `apps/server` | UDP-Client mit Keepalive, `Station`-Modell (Zustand der Zentrale), REST- und WebSocket-API. |
| `apps/web` | Oberfläche: Zentrale, Fahren, Weichen, CV-Programmierung, Protokoll-Monitor. |

Die Sicherung (`packages/interlocking`) läuft im Server oberhalb von `Station` und nutzt die Schaltqueue der `SignalBox`. Der Fahrplan (`packages/timetable`, Automatik Stufe 1) baut darauf auf und fordert die gesicherten Fahrstraßen zur Abfahrtszeit an. `Station` ist die einzige Stelle, die Hardware-Zustand besitzt.

## Starten

```bash
npm install
npm run dev        # Simulator + Server (:3001) + Web (:5173)
npm run dev:wled   # bei Bedarf dazu: simulierter ESP mit WLED (127.0.0.1:8090, 60 LEDs), siehe „Licht“
npm run dev:vision -- --help   # bei Bedarf dazu: nachgespielte Kamera-Software, siehe „Kamera als Melder“
```

Dann <http://localhost:5173> öffnen und mit `127.0.0.1` (Simulator) oder der IP der echten Z21 verbinden. Der Server bindet standardmäßig nur an `127.0.0.1` und fragt dann kein Passwort ab. Für den Zugriff aus dem Netz siehe „Dauerbetrieb“.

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
| `OPENSTELLWERK_MQTT_URL` | Fremder MQTT-Broker, `mqtt://host:1883` oder `mqtts://host:8883`, ohne Name und Passwort. Der eingebaute Broker (siehe „Module über MQTT anmelden“) bleibt dann aus. |
| `OPENSTELLWERK_MQTT_USER`, `OPENSTELLWERK_MQTT_PASSWORD` | Zugang zum fremden Broker, falls er einen verlangt |

Installationen aus der Zeit vor der Umbenennung (bis 0.4.1) laufen weiter: Wo eine Variable `OPENSTELLWERK_…` fehlt, gilt die gleichnamige mit dem alten Präfix `Z21_…`. Sicherungsdateien aus dieser Zeit lassen sich weiter einspielen.

### Raspberry Pi: Installation per Kommandozeile

**Neu am Raspberry Pi?** Die Schritt-für-Schritt-Anleitung von der leeren SD-Karte bis zur ersten Fahrt steht in [docs/INSTALLATION-RASPBERRY-PI.md](docs/INSTALLATION-RASPBERRY-PI.md).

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

Build und manueller Produktionsstart wurden auf einem Raspberry Pi mit Raspbian 11 (ARMv7) getestet; die vollständige Installation als Dienst noch nicht.

### Systemstatus

Verwaltung → Verbindung → Systemstatus (nur Admin) zeigt den Zustand des Rechners, auf dem OpenStellwerk läuft: Prozessorauslastung (gesamt und je Kern), Last, Temperatur, Arbeitsspeicher und Auslagerung, Größe und Füllstand der Datenträger bzw. der SD-Karte, Netzwerkadressen, Laufzeit und auf dem Raspberry Pi einen Hinweis auf Unterspannung oder Drosselung. Die Werte stammen aus dem Betriebssystem (`/proc`, `/sys`) und werden alle 3 Sekunden aufgefrischt, solange die Seite offen ist; `GET /api/system` liefert sie als JSON.

### Version und Update

Die installierte Version steht oben in der Kopfzeile neben „OpenStellwerk“ (z. B. `v0.16.0`) und über `GET /api/version`. Sie kommt aus dem `version`-Feld der `package.json`; Releases sind Git-Tags der Form `vX.Y.Z` mit einem GitHub-Release im öffentlichen Repository `zap2021/openstellwerk`.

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
| `OPENSTELLWERK_FEEDBACK_TOKEN` | Zugriffstoken der Forgejo-Instanz für den Knopf „Problem melden“ (Berechtigung „Issue: Lesen und Schreiben“). Ohne Token bleibt nur „Text kopieren“. |
| `OPENSTELLWERK_FEEDBACK_URL`, `OPENSTELLWERK_FEEDBACK_REPO` | Ziel der Meldungen, Standard `https://git.wuelfi.ng` und `sebastian/z21-web`. |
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
# auf dem Rechner mit dem Checkout (neue Version ausgecheckt, z. B. git checkout v0.16.0)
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

Am Rechner öffnet das Handy-Piktogramm in der Kopfzeile **Handy verbinden**: ein QR-Code mit der Adresse der Oberfläche. Er enthält nur die Adresse, nie Passwort oder Anmeldung, und entsteht im Browser. Das Handy muss im selben Netz sein. Lauscht der Server nur auf dem eigenen Rechner (`HOST=127.0.0.1`), steht dort stattdessen ein Hinweis.

Die Seite bringt ein App-Icon und ein Web-Manifest mit. Auf **iOS/iPadOS** in Safari „Teilen → Zum Home-Bildschirm“: Die Oberfläche startet dann ohne Browserleisten, auch ohne HTTPS. Unter **Android** legt Chrome ohne HTTPS nur ein Lesezeichen mit Icon an; als eigenständige App lässt sie sich erst mit HTTPS und einem gültigen Zertifikat installieren (siehe „HTTPS“ oben, am einfachsten mit Caddy). In jedem Browser schaltet das Vollbild-Piktogramm in der Kopfzeile auf **Vollbild**.

## Gestaltung

Die Oberfläche ist einem Stelltisch nachempfunden: ein dunkles Pult trägt die Tischfelder mit den Inhalten. Zustände leuchten wie am Gleisbildstellwerk: **gelb** = gestellt oder gewählt, gelb blinkend = wird gestellt, **rot** = belegt oder Störung, **grün** nur für Signal „Fahrt“ und Gleisspannung. Gewählte Tasten sind dunkel mit gelbem Leuchtstreifen, die Fahrstufe erscheint als Leuchtband.

Das Mond-Piktogramm **Nachtschaltung** in der Kopfzeile schaltet die Nachtschaltung (dunkle Felder, Standard) aus und ein; ohne sie sind die Felder hell. Die Wahl bleibt je Browser gespeichert.

Daneben schaltet das Piktogramm mit den zwei Scheiben das **Glasdesign** aus und ein (Standard: ein): durchscheinende Felder über einer unscharfen Bahnlandschaft, bei Tag und Nacht; gewählte Tasten sind darin ganz gelb. Ausgeschaltet erscheint das klassische Pult, auch als sparsamere Wahl für ältere Tablets. Verlangt das Betriebssystem weniger Transparenz, sind die Felder deckend. Die Regeln stehen in `apps/web/src/glass.css`.

Schrift ist Barlow (SIL Open Font License), sie wird mit der App ausgeliefert und braucht kein Internet. Auf schmalen Bildschirmen bleibt der Nothalt am unteren Rand stehen. Farben und Maße stehen als Variablen am Anfang von `apps/web/src/styles.css`.

## Tests

```bash
npm test           # Protokoll- und Integrationstests (Simulator ↔ Server)
npm run typecheck
```

## Stand

Umgesetzt ist das **gesamte öffentliche Z21-LAN-Protokoll** (Spezifikation V1.13, Kap. 2–12), gebaut und getestet gegen die offiziellen Beispiel-Frames und gegen den Simulator:

| Reiter | Inhalt | Spez.-Kapitel |
|---|---|---|
| Zentrale | Suche im Netz, Status, Firmware (BCD), Seriennummer, z21-start-Sperre, Strom/Spannung/Temperatur | 2 |
| Fahren | Geschwindigkeit, Richtung, F0–F31, Lok-Nothalt, Lok entfernen, Ausgabeformat DCC/Motorola, Binärzustände | 3, 4 |
| Stellwerk | Gleisbild-Editor auf Kachelraster, verknüpft mit Weichen, Signalen (Weichenadresse oder DCCext) und Besetztmeldern (R-BUS, LocoNet, CAN, Kamerazonen); Blöcke und gesicherte Fahrstraßen (siehe unten). Beispiel zum Importieren: `docs/beispiel-gleisbild.json` | 5, 7–10 |
| Weichen | Schalten, Ausgabeformat DCC/Motorola | 3, 5 |
| Signale | DCCext (RCN-213): Signalbilder 10837, Weichen mit Schaltzeit 10836, Zubehör-Nothalt | 5.4–5.6 |
| CV-Programmierung | Programmiergleis (direkt), POM Lok (Byte/Bit/Lesen per RailCom), POM Zubehör, Registermodus, Motorola | 6 |
| R-BUS | Rückmeldemodule 1–20, Modul-Adresse programmieren | 7 |
| Uhr | Modellbahn-Uhr: Anzeige, Start/Stopp, Zeit/Faktor, dauerhafte Einstellungen | 12 |
| Booster | CAN-Booster 10806/7/9 an der Z21: Status, Namen, Ausgänge einzeln schalten | 10.2 |
| Gerät | zLink-Booster und -Decoder 10836/10837 hinter einem 10838 Z21 pro LINK: Status, Namen, Ausgänge | 11 |
| RailCom, LocoNet, Melder | Monitore, LocoNet-Rohnachrichten, LocoNet-/CAN-Gleisbesetztmelder | 8, 9, 10.1 |

Die Monitore (RailCom, LocoNet, Melder, R-BUS, Booster, Uhr) sind standardmäßig aus, weil sie viel Netzwerkverkehr erzeugen; der Server aktiviert die Broadcast-Flags nur, solange der Reiter offen ist.

### Gesicherte Fahrstraßen und Anzeige

Im Gleisbild-Editor fasst du Gleisfelder zu **Blöcken** zusammen; ein Block gilt als belegt, sobald einer seiner Melder belegt meldet. Eine Fahrstraße mit Start- oder Ziel-Block ist **gesichert**. Streckenblöcke ohne Weiche trägst du bei der Fahrstraße unter „Blöcke dazwischen“ ein, sonst werden sie weder geprüft noch verriegelt. Schritte einer Fahrstraße müssen schaltbare Felder sein (Weiche, Signal):

- Sie wird nur eingestellt, wenn alle ihre Blöcke sicher frei sind. Einzige Ausnahme ist der Startblock: Er darf belegt sein, denn dort steht der Zug, für den die Fahrstraße ist. Ein Melder, der noch nichts gemeldet hat, zählt nicht als frei.
- Weichen werden zuerst gestellt, das Startsignal erst, wenn alle Lagen zurückgemeldet sind. Sie bleiben verriegelt: Handschaltung (auch über den Weichen-Tab, die Signal-Seite und „Testen“ im Editor) und ungesicherte Fahrstraßen auf diese Adressen werden abgelehnt. Halt-Befehle der Sicherung überholen andere Schaltaufträge in der Warteschlange.
- Fährt der Zug ein (ein anderer Block als der schon belegte Startblock meldet besetzt), geht das Signal auf Halt. Die Fahrstraße löst sich auf, sobald der Zug angekommen ist: Der Zielblock wurde erreicht und alle anderen Blöcke sind wieder frei; im Zielblock darf der Zug stehen bleiben. Eine kurze Lücke zwischen zwei Meldern löst nichts aus. Erreicht der Zug das Ziel nie, bleibt sie bis zur Notauflösung verriegelt.
- Wird eine verriegelte Weiche verstellt, fällt ein Block aus oder melden die Weichen nicht rechtzeitig (15 s), geht die Fahrstraße in **Störung**: Signal auf Halt, Verriegelung bleibt, bis du sie quittierst. Eine Fahrstraße mit Zug darin löst nur die Notauflösung.
- Bei getrennter Verbindung friert die Sicherung ein und löst nichts auf.
- Gleisbild-Änderungen sind nur ohne angeforderte Fahrstraßen möglich.

Die Sicherung braucht Belegtmelder. Ohne sie lassen sich Fahrstraßen nicht einstellen (im Simulator über `sim.extras.setRmBus` testen). Auflösung gibt es bisher nur für die ganze Fahrstraße, nicht blockweise; Flankenschutz-Weichen lassen sich über die JSON-Datei (`flank`) eintragen, noch nicht im Editor.

**Züge im Gleisbild:** In „Stellwerk“, „Fahren + Stellwerk“ und auf der Anzeige nennt ein Schild am Block den Zug, der dort steht (Zugnummer, sonst Name). ↔ heißt: Die Lok fährt. Ein gestrichelter Rand mit „?“ heißt: Der Standort ist unsicher, oder der Block meldet frei. Voraussetzung ist ein Standort des Zugs (siehe „Fahrplan und Abfahrtstafel“). Das Schild zoomt mit und nimmt keine Klicks an.

**Anzeige für einen zweiten Bildschirm:** `http://<adresse>:3001/#/anzeige` zeigt die Fahrplanuhr (siehe unten), eingestellte Fahrstraßen und das Gleisbild live, ohne Bedienelemente. Die Seite braucht dieselbe Anmeldung wie die Bedienung (Sitzung bleibt 30 Tage).

### Fahrplan und Abfahrtstafel

- **Züge** (Verwaltung → Züge): Name, Nummer (z. B. „RE 1“) und Lokadresse. Den **Standort** (Block) setzt du von Hand; nach einem Neustart oder wenn die Automatik den Zug nicht sicher verfolgen kann, gilt er als **unsicher** und wird so angezeigt, bis du ihn bestätigst oder neu setzt. Ein Zug mit unsicherem Standort startet keine Fahrplanfahrt.
- **Fahrten** (Verwaltung → Fahrplan): ein Zug fährt auf einer gesicherten Fahrstraße zu einer Abfahrtszeit, mit Haltezeit und Zieltext. Mit **Takt** wiederholt sich die Fahrt alle N Minuten bis zu einer Endzeit.
- **Bildfahrplan** (Bedienen → Fahrplan und Verwaltung → Fahrplan): waagerecht die Zeit, senkrecht die Blöcke, jede Linie ein Zug, im Fenster von 2, 6 oder 24 Stunden. Rot sind **mögliche Konflikte**: zwei Züge gleichzeitig in einem Block, oder ein Zug startet, wo er laut Fahrplan nicht steht. Wie lange eine Fahrt dauert, trägst du freiwillig als „Fahrzeit“ ein; ohne Angabe nimmt das Bild 2 Minuten an und strichelt die Linie. Die Automatik richtet sich nicht nach der Fahrzeit, und gemeinsam benutzte Weichen prüft das Bild nicht. „Blöcke ordnen“ ändert die Reihenfolge je Browser. In der Verwaltung öffnet ein Klick auf eine Linie die Fahrt.
- **Fahrplanuhr** (Bedienen → Fahrplan): eigene Modellzeit, unabhängig von der Z21-Uhr. Start/Stopp, Faktor (1 bis 120) und „Uhr stellen“. Sie läuft nur bei bestehender Verbindung.
- **Automatik (Stufe 1):** Zur Abfahrtszeit fordert der Server die gesicherte Fahrstraße an und stellt Weichen und Signal. Die Lok fährst du am Fahrregler, oder der Server fährt sie (Stufe 2, siehe unten). Lehnt die Sicherung die Fahrstraße ab (z. B. Block belegt), wartet die Abfahrt und versucht es erneut; ist die **Verspätungsgrenze** (Minuten, Standard 5) überschritten, geht sie in Störung. Erreicht der Zug den Zielblock, steht er dort als „mitgeführt“.
- **Abfahrtstafel:** `#/anzeige` zeigt die nächsten Abfahrten mit Fahrplanuhr statt Z21-Uhr.
- **Nach einem Neustart:** Fahrplanuhr gestoppt, alle Standorte unsicher, und die Signale gesicherter Fahrstraßen gehen bei jedem Verbinden auf Halt, solange keine Fahrstraße eingestellt ist.
- **Datensicherung:** enthält Züge (ohne Standort) und den Fahrplan (Fahrten, Verspätungsgrenze).
- **Demo-Modus:** zeigt ein Beispiel mit Zügen und Fahrplan, die Uhr startet bei 05:58 mit Faktor 20. **Deine eigenen Daten bleiben unberührt:** Gleisbild, Züge, Fahrplan, Loks, Messwerte und Erfolge sind in der Demo nur im Arbeitsspeicher ausgetauscht, ihre Dateien werden so lange nicht geschrieben. Nach dem Beenden, einem Neustart oder Stromausfall ist alles wie vorher. Deshalb lassen sich diese Daten in der Demo auch nicht ändern, sichern oder wiederherstellen. Beim Start wählst du:
  - **Bahnhof mit Zufahrt** (`docs/beispiel-gleisbild.json`, Fahrplan `docs/beispiel-fahrplan.json`): zwei Züge pendeln zwischen Zufahrt und zwei Bahnhofsgleisen; die Loks fährst du selbst.
  - **Rundkurs** (`docs/beispiel-rundkurs.json`, Fahrplan `docs/beispiel-rundkurs-fahrplan.json`): ein Oval mit zweigleisigem Bahnhof, fünf Blöcken (Gleis 1, Gleis 2, Strecke West, Nord, Ost) und sechs Fahrstraßen im Uhrzeigersinn. Ein Güterzug und eine Regionalbahn umrunden den Kurs im 20-Minuten-Takt, der Server fährt die Loks (Automatik Stufe 2) und hält sie in jedem Block.

  - **Mein Gleisbild:** deine eigene Anlage mit deinen Zügen an der simulierten Zentrale.
- **Automatik (Stufe 2), Lok fährt selbst:** Bei einer Fahrt stellst du unter „Lok fahren“ ein, ob der Server die Lok vorwärts oder rückwärts fährt. Er fährt erst an, wenn die Sicherung die Fahrstraße gestellt hat, bremst beim Einfahren in den Zielblock auf Kriechfahrt und hält dort an. Ein Pendelzug sind zwei Fahrten im Takt mit entgegengesetzter Richtung.

**Problem melden.** In der Kopfzeile jeder Seite öffnet „Problem melden“ einen Dialog: Fehler oder Wunsch, Titel, Beschreibung, auf Wunsch der eigene Name als Absender. Die Vorschau zeigt genau den Text, der gesendet wird; es wird nichts automatisch erfasst. „Senden“ legt über den Server ein Issue auf der Forgejo-Instanz des Projekts an (eigenes Token `OPENSTELLWERK_FEEDBACK_TOKEN`, höchstens eine Meldung je 20 s und Person; Label `bug` oder `enhancement`, wenn es existiert). Ohne Token oder ohne Schreibrecht erklärt der Dialog das, und „Text kopieren“ bleibt möglich.

### Sicherung bei Störungen

- **Gleisspannung aus:** Es werden keine Fahrstraßen gestellt und keine aufgelöst, denn manche Melder melden ohne Spannung „frei“. Jede Lok wird auf Fahrstufe 0 gesetzt, auch wenn ein Handregler ihr in dieser Zeit eine andere gibt.
- **Flackernde Melder:** Eine Fahrstraße löst sich erst auf, wenn der Zielblock 1,5 Sekunden lang ohne Unterbrechung belegt war und die übrigen Blöcke ebenso lange frei sind.
- **Gleiche Adresse auf mehreren Feldern:** Verriegelt wird die Adresse, nicht nur das Feld. Zwei Fahrstraßen, die dieselbe Weiche in verschiedener Lage brauchen, schließen sich aus.
- **Verlorener Halt:** Meldet die Zentrale eine Lok nach einem Halt weiter als fahrend, wiederholt der Server ihn bis zu fünfmal.
- **Neustart der Z21:** Der Server merkt das nach spätestens 20 Sekunden und fordert Meldungen und Melderzustände neu an.

### Unterbrochene Verbindung

Hört die Oberfläche 5 Sekunden nichts vom Server, sperrt sie die Bedienung, zeigt „Server offline“ und verbindet sich neu; der Nothalt bleibt bedienbar und wird mehrmals versucht. Fahrbefehle, die nach einer Funklücke verspätet ankommen (älter als 3 Sekunden) oder von einem neueren Befehl derselben Seite überholt wurden, führt der Server nicht mehr aus. Ein Halt gilt immer. Skripte an der REST-Schnittstelle sind davon nicht betroffen.

### Zugriff und Diagnose

- **Kameras:** Benutzer ohne Admin-Rolle sehen das Bild, aber weder Adresse noch Zugangsdaten. Ausnahme ist der Typ „Webseite“: Die Seite lädt jeder Browser selbst und braucht dafür die Adresse.
- **Ohne Anmeldung** lehnt der Server Befehle ab, die ein Browser im Namen einer fremden Webseite schickt. Aufrufe aus Skripten (ohne `Origin`) funktionieren weiter. Ein Reverse Proxy muss dann den ursprünglichen `Host` durchreichen (Caddy tut das von selbst).
- **Diagnose-Anzeigen** (RailCom, LocoNet, Melder …) bleiben an, solange sie auf irgendeinem Gerät offen sind. Rohdaten bekommt nur, wer die Seite „Rohdaten“ ansieht.
- **Datensicherung:** Eine Datei darf beim Wiederherstellen höchstens 64 MB groß sein.

### Realistische Beschleunigung

Unter **Fahren → Einstellungen** (Feld „Beschleunigung“) stellst du je Lok ein, wie träge sie anfährt und bremst: **Sofort** (Standard, wie bisher), **Rangierlok** (ca. 15 s), **Reisezug** (ca. 40 s) oder **Schwerer Güterzug** (ca. 70 s) von Stillstand bis Höchstgeschwindigkeit. Der Server führt die Fahrstufe dann in kleinen Schritten an die Zielgeschwindigkeit heran, beim Anfahren wie beim Abbremsen. Der Stopp-Knopf bremst ebenfalls entlang der Rampe, doppelt so schnell wie normales Langsamerwerden; ein zweiter Druck, während die Lok schon auf 0 bremst, hält sie sofort an. Das Fahrpult zeigt die tatsächliche Geschwindigkeit groß und darunter „Ziel N“, solange die Lok noch rollt. Sofort wirken dagegen Lok-Nothalt, Notaus, Gleisspannung aus, Richtungswechsel in Fahrt und Verbindungsverlust; dasselbe gilt, wenn ein Handregler oder eine andere App die Lok anhält oder umsteuert. Fahrautomat, Zielfahrt und Einmessen fahren weiter ohne Rampe. Auch Befehle vom Fahrpult wirken sofort, solange der Server diese Lok gerade selbst fährt. Die Einstellung gehört zur Lok, steht in der Garage und ist Teil der Datensicherung.

### Selbst fahren: Fahrautomat, Zielfahrt, Einmessen

**Fahrautomat.** Er fährt eine Lok über eine gesicherte Fahrstraße und stellt selbst nichts: Weichen, Signale und Verriegelung bleiben Sache der Sicherung.

- Fahrdaten je Zug (Verwaltung → Züge): Fahrstufe (Standard 40), Kriechzeit im Zielblock (Standard 1,5 s) und optional ein Halteweg in cm. Im Zielblock fährt die Lok mit einem Drittel der Fahrstufe (mindestens Stufe 8) weiter und hält dann.
- Störung oder Auflösung der Fahrstraße unterwegs: Die Lok hält sofort. Erreicht sie das Ziel nicht in 5 Minuten, hält sie ebenfalls.
- Meldet ein Block der Fahrstraße nichts mehr (Melder ausgefallen, Verbindung zum Melder weg), hält die Lok sofort, auch beim Auslaufen im Zielblock. Ein solcher Halt zählt wie eine Störung: Der Zug wird nicht von selbst wieder losgeschickt.
- Hältst du die Lok am Fahrregler an, wechselst die Richtung oder löst den Lok-Nothalt aus, lässt der Automat die Lok los und fährt nicht wieder an. Änderst du nur die Geschwindigkeit, hält er trotzdem im Ziel.
- Bei ausgeschalteter Gleisspannung, Nothalt oder Kurzschluss enden alle Aufträge. Beim Einschalten fährt nichts von selbst los, auch keine Fahrplanabfahrt, die in dieser Zeit fällig war.
- Beim Trennen, beim Wechsel der Zentrale und beim Beenden oder Neustart des Servers hält jede Lok an, die der Server gefahren hat. Stürzt der Rechner ab oder fällt sein Strom aus, geht das nicht: Dann hilft der Nothalt an der Zentrale.
- Gehalten wird mit Fahrstufe 0, also mit der Bremsverzögerung des Decoders (CV 4). Wie weit die Lok im Zielblock kommt, hängt davon ab; taste dich mit der Kriechzeit heran.

**Zielfahrt** (Bedienen → Fahrplan). Zug und Zielblock wählen: Der Server sucht die kürzeste Kette gesicherter Fahrstraßen vom Standort des Zugs zum Ziel und stellt sie Abschnitt für Abschnitt. Wahlweise fährst du selbst, oder der Server fährt die Lok vorwärts bzw. rückwärts. Ist ein Abschnitt nicht frei, wartet die Fahrt und fordert ihn alle 2 s neu an, höchstens 5 Minuten. Zwischen zwei Abschnitten hält die Lok kurz, bis die nächste Fahrstraße steht; steht sie rechtzeitig, fährt die Lok durch. Hältst du die Lok unterwegs an oder fällt die Gleisspannung weg, fährt der Server sie auf dieser Zielfahrt nicht mehr; er stellt aber die weiteren Fahrstraßen, damit du den Zug von Hand ans Ziel bringen kannst. Müsste der Zug unterwegs umkehren (der nächste Abschnitt führt über dieselbe Weiche zurück), lehnt der Server das Fahren ab; mach daraus zwei Zielfahrten oder fahre selbst. Der Standort des Zugs muss bekannt und bestätigt sein. Bis die Lok steht, lassen sich Gleisbild und Kamerazonen nicht ändern. REST: `GET/POST /api/journeys`, `POST /api/journeys/:id/cancel`.

**Einmessen** (Verwaltung → Programmieren → Einmessen). Misst die Geschwindigkeit einer Lok je Fahrstufe über zwei Blöcke mit Meldern: Zeit vom Belegen des Startblocks bis zum Belegen des Zielblocks über eine Strecke, die du in cm angibst. Die Lok steht vor dem Startblock, beide Blöcke sind frei; nach jeder Messung fährt sie selbst zurück vor die Messstrecke. Jede Phase hat eine Zeitgrenze von 90 s, bei jedem Fehler und bei „Abbrechen“ hält die Lok. Stopp, Nothalt, ausgeschaltete Gleisspannung und jeder Eingriff am Fahrregler beenden die Messreihe. Solange sie läuft, lassen sich Gleisbild und Kamerazonen nicht ändern. Aus den Messpunkten entsteht eine Kennlinie (Fahrstufe → cm/s, mit dem Maßstab in km/h umgerechnet). Sie zeigt am Fahrpult die Geschwindigkeit in km/h und rechnet den Halteweg eines Zugs in die passende Kriechzeit um. Gespeichert in `calibration.json`, Teil der Datensicherung.

**Mit echter Hardware noch nicht erprobt.** Fahrautomat, Zielfahrt und Einmessen sind mit Tests und im Demo-Modus geprüft, nicht an einer echten Anlage. Beginne mit niedriger Fahrstufe und bleib beim ersten Versuch am Nothalt. Die Messfahrt beim Einmessen prüft keine Fahrstraße: Sorge selbst für freie Strecke und richtig gestellte Weichen.

### Noch nicht enthalten

| Funktion der `Z21_Maintenance.exe` | Grund |
|---|---|
| **Firmware-Updates** (Z21, Booster, Decoder, Multimaus, LocoNet-Adapter, Zimo MX/MS inkl. Sound/SUSI) | Proprietärer Bootloader, nicht öffentlich dokumentiert. Erfordert Reverse Engineering und ein Testgerät; ein Fehler beim Flashen kann das Gerät unbrauchbar machen. Bewusst nicht „blind“ gebaut. |
| LNCV lesen/schreiben (Uhlenbrock) | Nicht in der Z21-Spezifikation; das Bitpacking der LocoNet-Nachrichten ist hier nicht verifiziert. |
| IP-/WLAN-Einstellungen, Signaltyp/Signal Box, Decoder-Konfiguration über die EXE-Oberfläche | Teils proprietär bzw. nur über CV-Zugriff möglich (CV-Reiter funktioniert auch an den zLink-Decodern). |
| Zimo-Decoder-Updates, Multimaus-Update, CAN-Detektor-Firmware | siehe Firmware-Updates |

Diese Teile sind vorgesehen, sobald Testhardware vorhanden ist.

Rund um Kamera und MQTT fehlen noch: die Erkennung im Kamerabild selbst (OpenStellwerk wertet nur aus, was eine Kamera-Software meldet), fahrende Züge im 3D-Plan, verschlüsseltes MQTT am eingebauten Broker, WLED über MQTT (Lichtgeräte laufen über HTTP) und eine Anbindung an Home Assistant.

## Lok-Bilder

Unter **Bedienen → Fahren** lässt sich zu jeder Lok ein kleines Bild hinzufügen („Bild hinzufügen“ im Kopf des Fahrpults, auf dem Handy auch direkt mit der Kamera). Der Browser verkleinert das Foto auf höchstens 256 Pixel Kantenlänge und lädt es als JPEG hoch; der Server nimmt nur echte JPEG-Dateien bis 200 KB an. Das Bild erscheint in der Lokliste und im Fahrpult. Gespeichert wird es als Datei im Datenordner (`loco-images/<adresse>.jpg`); im Zustand, den der Server an die Browser schickt, steht nur eine Versionsnummer. Wird eine Lok aus der Liste entfernt, verschwindet auch ihr Bild.

**Funktionssymbole.** Die Funktionstasten unter „Fahren“ zeigen ein Piktogramm statt des Namens; der Name erscheint beim Überfahren der Taste (Hover) und als Beschriftung für Screenreader, die F-Nummer steht klein in der Ecke. Für die Namen aus den Funktionsvorlagen und gängige Bezeichnungen (Licht, Horn, Pfeife, Kuppeln, Lüfter, Bremse, Sanden …) wird das Symbol automatisch aus dem Namen gewählt. Unter **Fahren → Einstellungen → Funktionen beschriften** lässt es sich je Funktion ändern („Auto“ = Vorschlag aus dem Namen, „Kein“ = keine Symbolanzeige). Die Wahl gehört zur Lok, steht in `garage.json` (`functionIcons`) und ist Teil der Datensicherung; eine übernommene Vorlage setzt die eigene Auswahl zurück.

**Fahren + Stellwerk.** Ist ein Gleisbild vorhanden, gibt es unter „Bedienen“ den Reiter „Fahren + Stellwerk“: ab 1100 Pixel Breite stehen Lok und Stellwerk nebeneinander, auf schmaleren Bildschirmen schaltet „Lok | Stellwerk“ zwischen beiden um (die Wahl merkt sich der Browser).

**Kamera zuschalten.** Die Kamera steht nicht mehr standardmäßig neben den Bedienfeldern. In der Kopfzeile von „Bedienen“ blendet der Schalter „Kamera“ sie ein und aus; die Einstellung merkt sich der Browser je Gerät, Standard ist aus. Der Schalter erscheint, wenn eine Kamera eingerichtet ist oder die Demo läuft, für Administratoren immer (Einrichtung unter Verwaltung → Kameras).

## CV-Werte einer Lok sichern

Unter **Fahren → Einstellungen → CV-Werte** (Admin) liest OpenStellwerk die Einstellungen eines Decoders aus und sichert sie, etwa bevor du etwas änderst. Nach einem Reset oder Fehlgriff zeigt der Vergleich, was abweicht, und spielt die ausgewählten Werte zurück.

- **Lesen** geht auf dem Programmiergleis oder per RailCom auf dem Hauptgleis. „Wichtige CVs“ sind 1–8, 17–19 und 27–29, weitere gibst du als Bereiche an. CV 257–512 gehen nicht, weil ihr Inhalt von der Seitenwahl (CV 31/32) abhängt.
- **Zurückspielen** geht nur auf dem Programmiergleis, denn nur dort bestätigt der Decoder jeden Wert. Vorher vergleicht der Server Hersteller (CV 8) und Adresse und schreibt nichts, wenn eines nicht passt. Mit dem Häkchen für die Adresse gilt auch die Werksadresse 3 als passend: Nach einem Reset lassen sich zwei Loks mit Decodern desselben Herstellers nicht unterscheiden, stell dann nur die richtige auf das Gleis.
- **Die Adresse** (CV 1, 17, 18, 19, 29) wird nur mit eigenem Häkchen geschrieben, zuletzt und mit CV 29 am Ende. CV 19 und 29 werden dabei immer mitgeschrieben, weil manche Decoder sie mit der Adresse verstellen; abgewählt behalten sie den Wert aus dem Decoder. Nie geschrieben werden Version und Hersteller (7, 8), Decodersperre (15, 16) und Seitenwahl (31, 32).
- **Programmiergleis:** Die übrige Anlage hat dabei keinen Strom. Der Vorgang startet nicht, solange etwas fährt oder Fahrstraßen angefordert sind, und schaltet die Gleisspannung danach nicht von selbst ein. Der Nothalt bricht ihn ab.
- Die Werte liegen in `cv-profiles.json`, sind Teil der Datensicherung und bleiben erhalten, wenn du die Lok aus der Liste entfernst.

**Mit echter Hardware noch nicht erprobt.** Geprüft ist die Funktion mit Tests und am Simulator. Nimm für den ersten Versuch eine unkritische Lok.

## Automatik je Lok

Unter **Bedienen → Fahren** hat jede Lok drei Untermenüs: **Fahren** (Fahrpult und Funktionen), **Automatik** und **Einstellungen** (Name, Bild, Beschriftung der Funktionen, Format in der Zentrale, Binärzustand, Lok aus der Zentrale entfernen). Ein Automatismus besteht aus **Auslöser → Bedingungen → Aktionen** (nach dem Muster von Home Assistant):

- **Auslöser:** Lok fährt an, hält an, beschleunigt, bremst, Richtung wechselt, Lok-Nothalt, Funktion wird ein-/ausgeschaltet.
- **Bedingungen** (alle müssen zutreffen): Richtung, fährt/steht, Funktion ein/aus.
- **Aktionen:** Funktion F0–F28 ein-, ausschalten oder umschalten, optional mit Verzögerung und (beim Einschalten) mit Dauer.

Die Funktionsbezeichnungen der Lok erscheinen in den Auswahlfeldern. Gespeichert wird in `automations.json` im Datenordner. Beschleunigen und Bremsen lösen höchstens alle 3 s aus, alle anderen Auslöser höchstens alle 0,5 s je Automatismus. Eine Funktion, die ein Automatismus eben selbst geschaltet hat, löst 1,5 s lang keinen weiteren aus (Schutz vor Schleifen). Offene Verzögerungen verfallen, wenn die Verbindung getrennt wird. REST: `GET/PUT /api/locos/:addr/automations`.

## Regeln der Anlage (Rückmelder lösen etwas aus)

Unter **Verwaltung → Anlage → Regeln** (Admin) legst du Regeln nach dem Muster **Auslöser → Bedingungen → Aktionen** an, unabhängig von einer Lok:

- **Auslöser:** Ein Block wird belegt oder frei, auf Wunsch erst, wenn das eine einstellbare Zeit so bleibt (gegen flackernde Melder). Oder ein **Taster**: Die Regel wird zum Ablauf (Makro) und erscheint mit ihrem Namen als Knopf oben in der Bedienung, auch für Benutzer ohne Admin-Rolle.
- **Bedingungen** (alle müssen zutreffen): anderer Block belegt/frei, Weiche oder Signal in bestimmter Lage, Fahrstraße angefordert oder nicht.
- **Aktionen** (optional verzögert): Weiche oder Signal stellen, Fahrstraße anfordern oder auflösen, die Lok im auslösenden Block anhalten.

Alle Stellbefehle laufen über die Sicherung: Ein von einer Fahrstraße verriegeltes Feld wird nicht umgestellt, eine abgelehnte Fahrstraße bleibt abgelehnt. „Lok anhalten“ wirkt nur, wenn der Block eine Lok kennt (Melder mit Lokerkennung über LocoNet/CAN oder ein Zug mit Standort im Block); sonst passiert nichts. Unter jeder Regel steht, wann sie zuletzt ausgelöst hat und was dabei herauskam, z. B. „Fahrstraße abgelehnt: …“.

Das erste Lesen der Melder nach dem Verbinden löst nichts aus, ein ausgefallener Melder gilt weder als belegt noch als frei, und jede Regel löst höchstens alle 2 s aus. Verweist eine Regel auf einen Block, ein Feld oder eine Fahrstraße, die es im Gleisbild nicht mehr gibt, läuft sie nicht und wird markiert. Gespeichert in `layout-rules.json` im Datenordner, Teil der Datensicherung. REST: `GET/PUT /api/layout-rules`.

## Licht

Unter **Bedienen → Licht** steht deine Anlage als Plan in 3D. Du tippst ein Haus oder eine Laternengruppe an und schaltest oder dimmst die Räume einzeln. Angeschlossen wird das Licht über einen ESP32 mit der freien Software [WLED](https://kno.wled.ge) oder über Schaltdecoder an der Zentrale. WLED braucht keine Zentrale: Das Register ist auch ohne Verbindung zur Z21 da.

**Mit echter Hardware noch nicht erprobt.** Die Steuerung von WLED ist bisher nur gegen einen Simulator geprüft (`npm run dev:wled`), nicht an einem echten ESP. Lampen an Schaltdecodern sind ebenfalls nur gegen den Z21-Simulator geprüft. Fang mit einem ESP und wenigen LEDs an, bevor du Häuser fest verkabelst.

### Einkaufsliste und Verdrahtung

| Teil | Hinweis |
|---|---|
| ESP32-Board | Am einfachsten eines mit USB-Anschluss |
| LEDs WS2812B | Als Band oder als einzelne Module, 5 V, eine LED je Raum genügt |
| Netzteil 5 V | Mit Reserve, siehe Rechnung |
| Leitungen | Für 5 V und Masse kräftiger als für die Datenleitung |

**Netzteil berechnen.** Eine LED braucht bei vollem Weiß bis zu 60 mA. Beispiel: 40 LEDs × 60 mA = 2,4 A. Dazu kommen der ESP und etwas Reserve, also ein Netzteil mit 5 V und 4 A.

**Verdrahten**, bei ausgeschaltetem Netzteil:

1. Netzteil +5 V an 5 V der LEDs, Netzteil Masse (GND) an GND der LEDs.
2. GND des ESP mit derselben Masse verbinden. Ohne gemeinsame Masse kommen die Daten nicht sauber an.
3. Datenausgang des ESP (der in WLED eingestellte Pin) an **DIN** der ersten LED, von dort DOUT an DIN der nächsten. Die Pfeile auf den LEDs zeigen vom ESP weg.
4. Den ESP über USB versorgen oder über seinen 5-V-Anschluss aus demselben Netzteil, nicht beides zugleich.

Der ESP32 sendet mit 3,3 V, die LEDs erwarten an 5 V eigentlich 5 V. Halte die Datenleitung zur ersten LED kurz. Flackert es trotzdem, hilft ein Pegelwandler (z. B. 74AHCT125).

**Nur Kleinspannung.** In der Anlage liegen höchstens die 5 V für die LEDs. 230 V gehören nicht hinein: Nimm ein fertiges, geschlossenes Netzteil. Die LEDs hängen an ihrem eigenen Netzteil, nicht am Gleis.

### WLED einrichten

1. **Aufspielen:** ESP per USB an den Rechner stecken, <https://install.wled.me> in Chrome oder Edge öffnen und der Anleitung folgen.
2. **Ins WLAN:** Mit dem WLAN `WLED-AP` verbinden (Passwort `wled1234`), `4.3.2.1` im Browser öffnen, unter **Config → WiFi Setup** Name und Passwort deines WLANs eintragen.
3. **Feste Adresse:** Im Router dafür sorgen, dass der ESP immer dieselbe IP-Adresse bekommt, oder sie unter „WiFi Setup“ bei „Static IP“ eintragen.
4. **LEDs:** Unter **Config → LED Preferences** bei „Hardware setup“ den LED-Typ (WS281x), die Anzahl („Length“) und den Pin („Data GPIO“) einstellen. Stimmen die Farben nicht, die Farbreihenfolge („Color Order“) ändern, bis Rot rot ist.
5. **Strom begrenzen:** Auf derselben Seite „Enable automatic brightness limiter“ einschalten und bei „Maximum PSU Current“ weniger eintragen, als das Netzteil liefert, im Beispiel 3000 mA.
6. **Beim Einschalten dunkel:** „Turn LEDs on after power up/reset“ ausschalten. Sonst leuchtet nach jedem Einschalten die ganze Kette, bis OpenStellwerk den ESP gefunden hat.

Ein ESP gehört ganz OpenStellwerk: Der Server macht aus der Kette ein einziges Segment und stellt Helligkeit und Farben ein. Was du daneben in der WLED-App änderst, wird nach spätestens etwa 10 Sekunden überschrieben. Ein ESP, mit dem noch kein Raum verbunden ist, bleibt unberührt.

### Gerät eintragen

**Verwaltung → Licht → Lichtgeräte** (Admin): „+ Neues Gerät“, Name und Adresse eintragen, „Prüfen“ zeigt WLED-Version und Zahl der LEDs, dann „Speichern“. Es gehen bis zu 16 Geräte. Zum Ausprobieren ohne ESP startet `npm run dev:wled` einen simulierten mit 60 LEDs; Adresse `127.0.0.1:8090`.

Tauschst du einen ESP aus, ändere nur die Adresse. Die Räume bleiben verbunden.

### Plan zeichnen

**Verwaltung → Licht → Plan bearbeiten** (Admin, Fenster mindestens 900 Pixel breit, also Rechner oder Tablet quer). Ist der Plan leer, bietet er „Beispielplan laden“ an.

- **Setzen:** Links Haus, Kirche, Halle, Laternen, Bäume, Bahnsteig oder Straße wählen, rechts bei Bedarf die Größe einstellen und in den Plan tippen. Mit der Maus siehst du vorher den Umriss. Gelände und Gleise zeichnest du Punkt für Punkt. Gleise sind hier nur Bild, geschaltet wird im Stellwerk.
- **Ändern:** Antippen wählt aus, danach lässt sich das Objekt ziehen. Rechts stehen der Name und zwei Register: „Räume“ und „Aussehen“ mit Maßen, Etagen, Dach, Farbe und Drehung. Ohne Auswahl stehen dort Grundfläche (bis 2000 × 2000 cm) und Ebenen, etwa für einen Schattenbahnhof.
- **Räume:** Ein neues Haus bringt schon Räume mit, weitere legst du mit „Raum hinzufügen“ an. Welche Fenster dazugehören, verteilt der Plan selbst, oder du legst Etage und Seite fest. Eine Laternengruppe hat ein Licht und schaltet gemeinsam.
- **Anschluss:** Je Raum ein Lichtgerät mit LED-Nummern (gezählt ab 0, z. B. `0-2, 7`) oder eine Adresse an der Zentrale. Räume ohne Anschluss darfst du schon anlegen und schalten: Zum Ausprobieren leuchten ihre Fenster im Plan, auf der Raumtafel steht „soll an“ und „nicht angeschlossen“, weil in der Anlage nichts leuchtet.
- **LED suchen:** Mit − und + gehst du die Kette durch, die gewählte LED leuchtet 3 Sekunden weiß. „LED übernehmen“ fügt die Nummer den LEDs des Raums hinzu. Beim Anschließen trägt der Editor die nächste freie Nummer ein; gehört sie nicht zum Raum, lösche sie aus dem Feld.
- **Speichern:** Hat inzwischen jemand anderes gespeichert, wird dein Stand abgelehnt. Dein Entwurf bleibt offen, bis du „Neuen Stand laden“ wählst.

Grenzen: 500 Objekte, 1000 Lichter, 64 LED-Bereiche je Raum.

### Lampen an der Z21

| Anschluss | Wofür | Adresse |
|---|---|---|
| **Z21-Schaltdecoder** | Schaltdecoder, wie er auch Weichen stellt. „An und aus vertauschen“ dreht die Lage um. | 1 bis 16384 |
| **Z21 DCCext** | Decoder für erweiterte Zubehörbefehle; je ein Wert von 0 bis 255 für an und aus | 1 bis 2043 (2044 ist für den Nothalt aller Zubehördecoder reserviert) |

- Der Decoder muss den Zustand nach dem kurzen Impuls selbst halten. Nicht geeignet sind reine Magnetartikeldecoder wie der Märklin k83: Dort leuchtet die Lampe nur während des Impulses. Dimmen geht nicht.
- Adressen aus dem Gleisbild gehören Weichen und Signalen, das Licht lehnt sie ab. Kommt eine Adresse später ins Gleisbild, zeigt der Raum „Adresse belegt“ und schaltet nicht mehr. Bei jeder neuen Adresse bestätigst du, dass dort nur diese Lampe hängt.
- Weichen, Signale und Fahrstraßen gehen vor, Lampen werden nachrangig gesendet.
- Ein Schaltdecoder meldet nichts zurück: „an“ heißt hier, dass der Befehl erteilt ist. Nach dem Verbinden und nach dem Einschalten der Gleisspannung sendet der Server alle Lampen neu.
- Bei ausgeschalteter Gleisspannung, Kurzschluss oder im Programmiermodus zeigt der Raum „soll an“ und den Grund, denn dann bekommt der Decoder nichts mit. Beim Nothalt stehen nur die Loks, die Lampen leuchten weiter.
- Schalte eine Lampe aus, bevor du sie aus dem Plan nimmst: Danach sendet der Server ihr nichts mehr, und eine angeschaltete bleibt an.

### Schalten

„Plan“ zeigt die Anlage, „Liste“ dieselben Häuser als Liste, auch für Browser ohne WebGL. Den Plan gibt es in 3D und von oben.

- **Einzelne Räume:** Haus oder Schild antippen, dann auf der Tafel schalten oder dimmen. Wer die Helligkeit eines dunklen Raums verstellt, schaltet ihn damit ein.
- **Ganzes Haus:** im Plan lange drücken, in der Liste die Lampe rechts antippen. Ist dort etwas an, geht alles aus, sonst alles an.
- **„Alles aus“** schaltet alle Lichter aus. Acht Sekunden lang nimmt „Rückgängig“ es zurück.
- **„Ansicht“** ändert nur das Bild: Tageslicht (nach der Fahrplanuhr, Tag oder Abend), Miniatur oder Stelltisch, Namen und Ebenen ein- und ausblenden. Namen, für die der Platz fehlt, erscheinen beim Heranzoomen.

Ein Raum an einem ESP gilt erst als „an“, wenn der ESP den Befehl bestätigt hat, eine Lampe an der Z21 nur bei eingeschalteter Gleisspannung. Sonst steht dort „soll an“ und der Grund:

| Meldung | Bedeutung |
|---|---|
| nicht angeschlossen | Der Raum hat noch keinen Anschluss. |
| nicht erreichbar | Der ESP antwortet nicht. Der Server versucht es alle 10 Sekunden wieder und stellt dann den gewünschten Zustand her. |
| Dort antwortet kein WLED | Unter der Adresse des Lichtgeräts meldet sich etwas anderes. |
| Keine Verbindung zur Zentrale | Die Lampe hängt an der Z21, und die ist nicht verbunden. |
| Gleisspannung aus | Die Lampe hängt an der Z21, und deren Gleisspannung ist aus. Bei Kurzschluss und im Programmiermodus steht das dabei. |
| Das Gerät hat nur … LEDs | Die LED-Nummern des Raums gehen über das Ende der Kette hinaus. Die übrigen Räume leuchten. |
| Gerät fehlt | Das Lichtgerät wurde gelöscht. |
| Adresse belegt | Das Gleisbild benutzt diese Adresse. |
| Diese Adresse liegt nicht im Heimnetz | Der Server fragt nur Geräte im eigenen Netz an, keine im Internet. |
| Gleisbild beschädigt: gesperrt … | Ohne lesbares Gleisbild weiß der Server nicht, welche Adressen Weichen und Signalen gehören. Lampen an der Z21 schalten erst wieder, wenn ein Gleisbild gespeichert oder wiederhergestellt ist. |

Ein hängender ESP hält weder Fahrbefehle noch Stellwerk oder Nothalt auf. Beim Beenden des Servers bleibt das Licht, wie es ist; nach dem Start gilt der letzte Zustand weiter. Lichtszenen sind geplant, es gibt sie noch nicht.

### Dateien und REST

| Datei im Datenordner | Inhalt | Datensicherung |
|---|---|---|
| `scenery.json` | Plan der Anlage mit Räumen und Anschlüssen | ja |
| `lighting.json` | Lichtgeräte (Name, Adresse) | ja |
| `lighting-state.json` | welches Licht an ist, Helligkeit | nein |

| Aufruf | Zweck | Rolle |
|---|---|---|
| `GET /api/scenery` | Plan mit Stand `rev` | Benutzer |
| `PUT /api/scenery` | Plan speichern; mit altem `rev` Antwort 409 | Admin |
| `GET /api/scenery/example` | Beispielplan (`docs/beispiel-licht.json`) | Admin |
| `GET /api/lighting` | Zustand aller Lichter und Geräte | Benutzer |
| `POST /api/lights/:id` | `{"on":true,"bri":60,"color":"#ffc46b"}`, jedes Feld für sich möglich, `bri` 1 bis 100 | Benutzer |
| `POST /api/lights` | mehrere auf einmal: `{"ids":["…"],"on":true}` | Benutzer |
| `POST /api/scenery/objects/:id/lights` | `{"on":true}` für alle Räume eines Hauses | Benutzer |
| `POST /api/lighting/off` | alles aus | Benutzer |
| `GET/POST /api/light-devices`, `PUT/DELETE /api/light-devices/:id` | Lichtgeräte verwalten, `{"name":"Stadt","host":"192.168.1.50"}` | Admin |
| `POST /api/light-devices/test` | Adresse prüfen, `{"host":"192.168.1.50"}` | Admin |
| `POST /api/light-devices/:id/identify` | eine LED 3 s weiß, `{"led":7}` | Admin |

Schaltbefehle antworten sofort; ob das Gerät erreichbar ist, steht in `GET /api/lighting` bei `status`.

## Module über MQTT anmelden

Unter **Verwaltung → Verbindung → MQTT-Zugänge** (Admin) lässt du Module an der Anlage herein, zum Beispiel eine Kamera-Software. OpenStellwerk bringt den MQTT-Broker dafür mit; er ist aus, bis du ihn einschaltest.

1. **Einschalten:** „Nur dieser Rechner“ für Programme auf demselben Rechner, „Heimnetz“ für andere Geräte. Der Port ist 1883 und lässt sich ändern (1024 bis 65535).
2. **Zugang anlegen:** Jedes Modul bekommt einen eigenen Namen. Adresse, Port, Benutzername und Passwort stehen danach in einem Kasten zum Kopieren. Hast du ihn geschlossen oder die Seite verlassen, lässt sich das Passwort nicht mehr anzeigen; „Neues Passwort“ ersetzt es.
3. **Prüfen:** Die Liste zeigt, seit wann ein Gerät verbunden ist, wann die letzte Meldung kam und was abgelehnt wurde: ein fremdes Thema, eine Meldung über 64 kB oder mehr als 20 in der Sekunde.

Ein Zugang darf nur unter `openstellwerk/vision/<name>/` schreiben (`status`, `report`) und lesen (`config`, `drive`, `assign`, `error`). Fahr-, Weichen- oder Nothaltbefehle nimmt der Server über MQTT nicht an. Stürzt der Broker ab, startet er von selbst neu, und die Anlage fährt weiter. Im Heimnetz gehen die Daten unverschlüsselt durchs Netz: Verwende die Passwörter nirgends sonst, und gib den Port im Router nie für das Internet frei. REST: `GET/PUT /api/mqtt`, `POST /api/mqtt/devices`, `POST /api/mqtt/devices/:name/password`, `DELETE /api/mqtt/devices/:name`.

## Kamera als Melder (Beta)

Eine Kamera über der Anlage kann Besetztmelder ersetzen: Du zeichnest im Kamerabild Gleiszonen ein, und eine Kamera-Software meldet über MQTT, ob dort ein Zug steht und welche Lok es ist. Fahrstraßen, Regeln, Fahrplan und Fahrautomat behandeln die Zone wie jeden anderen Melder.

**Noch nicht mit einer echten Kamera erprobt.** Eine Erkennung bringt OpenStellwerk nicht mit, geprüft ist alles nur mit einer nachgespielten Kamera-Software. Verlass dich beim automatischen Fahren nicht allein auf die Kamera, und bleib am Nothalt.

1. **Verwaltung → Anlage → Kameras einrichten:** Kamera anlegen (MJPEG-Stream oder Standbild, nicht „Webseite“).
2. **Verwaltung → Anlage → Kamerazonen:** Umrisse der Gleise ins Bild zeichnen, bis zu 100 Zonen. „Belegt und frei“ ersetzt einen Melder, „Nur Lok erkennen“ ergänzt einen vorhandenen um die Lokadresse. Ändern geht nur, solange keine Fahrstraße angefordert ist.
3. **Verwaltung → Anlage → Gleisbild bearbeiten:** beim Gleisfeld als Melder „Kamera“ und die Zone wählen.
4. **Zugang anlegen** (siehe „Module über MQTT anmelden“) und die Kamera-Software damit starten. Unter **Verwaltung → Diagnose → Melder** steht, ob sie meldet und was sie sieht.

Im Zweifel gilt eine Zone als unbekannt, nie als frei. Frei wird sie erst nach einer Sekunde sicherer Meldung. Meldet die Software 3 Sekunden nichts, sind ihre Zonen unbekannt: Fahrstraßen werden abgelehnt, und eine Lok, die der Server gerade fährt, hält an. Für das Einmessen taugt eine Kamera nicht, ihr Bild kommt dafür zu spät.

Wer eine Kamera-Software schreibt, findet Ablauf, Nachrichten, Fehlercodes und eine Konfiguration für Mosquitto in [docs/KAMERA-MQTT.md](docs/KAMERA-MQTT.md). Ohne Kamera ausprobieren: `npm run dev:vision -- --help`.

| Datei im Datenordner | Inhalt | Datensicherung |
|---|---|---|
| `mqtt.json` | Einstellung des Brokers und Zugänge, vom Passwort nur eine Prüfsumme | nein, nach dem Wiederherstellen auf einem neuen Rechner Zugänge neu anlegen |
| `zones.json` | Kamerazonen | ja |
| `vision.json` | laufende Nummer für die Kamera-Software | nein, entsteht von selbst neu |

REST (Admin): `GET/POST /api/zones`, `PUT/DELETE /api/zones/:id`.

## Verlauf

Unter **Verwaltung → Diagnose → Verlauf** steht, was die Anlage und der Server getan haben: Verbindung, Ende jeder Fahrstraße, Zielfahrten, Fahrautomat, Regeln und Abläufe, Ausfall und Rückkehr von Lichtgeräten, MQTT-Broker und Kamera-Software, beendete oder gestörte Fahrplanfahrten, Messreihen und Updates, jeweils mit Zeit und Ergebnis; „nur Probleme“ filtert auf das, was nicht gelungen ist. Der Server behält die letzten 500 Einträge (`history.json` im Datenordner, nicht Teil der Datensicherung). REST: `GET /api/history`, `DELETE /api/history` (Admin).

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

Eine kleine Wertung **pro Anlage** (zusätzlich je Benutzer, siehe oben). Gezählt wird serverseitig: Anfahren und Halten einer Lok, Lok-Nothalt und abgeschlossene Fahrplanfahrten. Beispiele: „Anfahrer“ (zehnmal anfahren), „Fahrdienstleiter“ (zehn Fahrplanfahrten). Die Liste mit Fortschritt steht unter **Verwaltung → Anlage → Erfolge**; dort lässt sich die Wertung auch zurücksetzen. Wird ein Erfolg freigeschaltet, blendet die Abfahrtstafel (`#/anzeige`) ihn 15 Sekunden lang groß ein. Gespeichert in `achievements.json`; Erfolge und Zähler sind Teil der Datensicherung.

## Datensicherung

Unter **Verwaltung → Datensicherung** lädst du alles herunter, was du in der Oberfläche pflegst und was nicht in der Z21 gespeichert ist:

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

## Hinweise zum Protokoll

- Öffentliche Spezifikation: „Z21 LAN Protokoll“ von Z21/Roco (PDF auf z21.eu).
- Adressen in der API sind benutzerfreundlich 1-basiert (Weiche, CV); auf dem Draht sind sie 0-basiert. Die Umrechnung steckt ausschließlich in `commands.ts`/`messages.ts`.
- Die Z21 trennt Clients nach ca. 60 s Stille; der Server fragt alle 20 s den Systemzustand ab.
- Lok-Geschwindigkeit wird bisher nur mit 128 Fahrstufen gesendet; 14/28 Stufen werden empfangen, aber nicht umgerechnet.
- Der Simulator spielt im Dev-Modus Demo-Verkehr (Melder wechseln alle 4 s). Abschalten mit `Z21_SIM_DEMO=0`. Als zLink-Gerät starten: `Z21_SIM_PORT=21201 Z21_SIM_DEVICE=booster npm run dev:sim` (auch `switchDecoder`, `signalDecoder`), dann per API `POST /api/connect {"host":"127.0.0.1","port":21201}`.
- LISSY-Abfragen (Typ 0x82) und LocoNet-Dispatch sind im Protokoll vorhanden, aber im Simulator nicht nachgebildet.
- Fehlgeschlagene Programmierungen (kein Decoder-ACK, Kurzschluss) liefern HTTP 422, ausbleibende Antworten der Zentrale HTTP 504.
- Ungeprüft an echter Hardware: bitte beim ersten Test Gleisspannung, Lokfahren und CV-Lesen am Programmiergleis mit einer Zentrale kontrollieren. Die Bytecodes folgen der öffentlichen Spezifikation, sind aber bisher nur gegen den eigenen Simulator getestet.

## Lizenz

MIT, siehe [LICENSE](LICENSE). Die mitgelieferten Schriften stehen unter der SIL Open Font License 1.1.
