# Kamera als Melder: Protokoll für die Kamera-Software

Für alle, die eine Software schreiben, die im Kamerabild erkennt, ob ein Gleis belegt ist. Sie meldet das über MQTT, und OpenStellwerk behandelt die Meldung wie einen Besetztmelder: Fahrstraßen, Regeln, Fahrplan und Fahrautomat richten sich danach.

**Beta.** Geprüft ist die Schnittstelle bisher nur mit dem mitgelieferten Prüfprogramm, nicht mit einer echten Kamera. Eine Erkennung bringt OpenStellwerk nicht mit.

Ein falsches „frei“ kann zwei Züge in denselben Block schicken. Daher der Grundsatz auf beiden Seiten: **im Zweifel unbekannt, nie frei.** Über MQTT nimmt OpenStellwerk weder Fahr- noch Weichen- noch Nothaltbefehle an.

## Voraussetzungen in OpenStellwerk

1. **Verwaltung → Anlage → Kameras einrichten:** die Kamera anlegen. Sie bekommt eine feste ID, zum Beispiel `a1b2c3d4`.
2. **Verwaltung → Anlage → Kamerazonen:** im Bild der Kamera die Gleise einzeichnen.
3. **Verwaltung → Verbindung → MQTT-Zugänge:** den Broker einschalten und einen Zugang anlegen, zum Beispiel `decke`.
4. **Verwaltung → Anlage → Gleisbild bearbeiten:** einem Gleisfeld den Melder „Kamera“ und eine Zone geben, das Feld in einen Block aufnehmen.

Die Kamera-ID steht in jeder Zone der `config`. Woher deine Software das Bild bekommt, regelt sie selbst: Adresse und Zugangsdaten der Kamera schickt OpenStellwerk nicht mit. Das Bild muss denselben Ausschnitt zeigen wie das in OpenStellwerk, sonst liegen die Zonen falsch.

## Verbindung

| | Eingebauter Broker |
|---|---|
| Protokoll | MQTT 3.1.1 über TCP, ohne TLS. MQTT 5 kann der Broker nur teilweise. |
| Port | 1883, in der Oberfläche änderbar |
| Anmeldung | Name des Zugangs und das angezeigte Passwort |
| Themen | nur unter `openstellwerk/vision/<name>/`, `<name>` ist der Name des Zugangs |

| Thema | Schreibt | Gespeichert (retain) | QoS | Inhalt |
|---|---|---|---|---|
| `status` | Kamera-Software, auch als Last Will | ja | 1 | Anmeldung und Abmeldung |
| `report` | Kamera-Software | **nein** | 0 | Zustand der Zonen |
| `config` | OpenStellwerk | ja | 1 | Zonen, Loks, Zeiten |
| `drive` | OpenStellwerk | nein | 1 | Fahrstufe und Richtung der Loks |
| `assign` | OpenStellwerk | nein | 1 | Diese Lok steht in diesen Zonen |
| `error` | OpenStellwerk | nein | 0 | Was an deiner Meldung nicht stimmt |

Abonniere die vier Themen von OpenStellwerk einzeln oder zusammen mit `openstellwerk/vision/<name>/#`. Jede Nachricht ist ein JSON-Objekt in UTF-8. Unbekannte Felder werden überlesen; tu das auch, dann läuft deine Software mit späteren Versionen weiter.

Jede Verbindung beginnt leer (Clean Session): Der eingebaute Broker liefert nichts nach, was während einer Unterbrechung kam. Abonniere deshalb nach jedem Verbinden neu.

## Ablauf bis zum ersten „frei“

```
Kamera-Software                                       OpenStellwerk
  verbinden, Last Will „online: false“ hinterlegen
  config, drive, assign, error abonnieren
  status (online, neue session)        ───────────▶
                                       ◀───────────   config, revision 1798434000001
  sofort: report mit dieser revision   ───────────▶   kommt er binnen 2 s an, gilt er als pünktlich
                                                      „belegt“ gilt sofort
  report alle 500 ms                   ───────────▶   nach 1 s ununterbrochen „frei“ aus Bildern,
                                                      die jünger sind als dieser erste Report: Zone ist frei
```

1. **Verbinden.** Hinterlege als Last Will (Thema `status`, retain, QoS 1) einen Status mit `"online": false`. Reißt die Verbindung ab, verschickt ihn der Broker, und die Zonen sind sofort unbekannt. Nimm eine feste Client-Kennung: Mit einer neuen kann der Last Will der alten Verbindung noch nach deinem neuen Status eintreffen.
2. **Status senden**, nach jedem Verbinden und wenn ein `bad_message` ihn verlangt. Vorher schickt OpenStellwerk keine `config` und verwirft jeden Report.
3. **`config` abwarten.** Es gilt immer die zuletzt empfangene. Direkt nach dem Abonnieren kann noch eine gespeicherte von früher kommen, die neue folgt gleich danach.
4. **Sofort einen Report senden**, der die `revision` dieser `config` nennt. Kommt er höchstens 2 s nach dem Absenden der `config` an, ist bewiesen, dass deine Meldungen pünktlich sind. Ohne diesen Nachweis wird keine Zone frei: `occupied` gilt sofort als belegt, alles andere als unbekannt. Gelingt er nicht, folgt nach 5, 10, 20 und dann alle 30 Sekunden eine neue `config` mit neuer `revision`, solange du meldest.
5. **Weiter melden**, alle `reportMs`. Eine Zone wird frei, wenn sie mindestens 1 s ohne Unterbrechung und ohne Lücke in `seq` sicher frei gemeldet war. Dafür zählen nur Bilder, die nach dem ersten Report mit der neuen `revision` aufgenommen sind: Was dein Puffer von vorher enthält, sagt nichts über jetzt.

Bis zum ersten „frei“ dauert es also gut 1 s und ein Bildalter, aufgerundet auf den nächsten Report: bei Bildern von 100 bis 300 ms 1,5 bis 2 s, bei 300 bis 900 ms 1,5 bis 2,6 s, bei 1500 ms 3 bis 3,6 s. Dasselbe gilt nach einem Neustart deiner Software und nach jeder Unterbrechung über 3 s.

## Nachrichten der Kamera-Software

### `status`

```json
{ "type": "status", "online": true, "version": 1, "software": "kamera-melder 0.1.0", "session": "k3f9x2", "cameras": ["a1b2c3d4"] }
```

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `type` | ja | immer `"status"` |
| `online` | ja | `false` meldet ab: alle Zonen sofort unbekannt. Dann zählt sonst kein Feld. |
| `version` | ja | Version dieses Protokolls, die Zahl `1` |
| `session` | ja | 1 bis 64 Zeichen, bei jedem Start deiner Software neu und zufällig |
| `software` | nein | Name und Version für die Anzeige. Gezeigt werden höchstens 60 druckbare Zeichen, ein Text mit `://` gar nicht. |
| `cameras` | nein | IDs deiner Kameras, nur zur Information. Ausgewertet wird die Liste im `report`. |

Last Will und ordentliche Abmeldung:

```json
{ "type": "status", "online": false, "version": 1, "session": "k3f9x2" }
```

### `report`

```json
{ "type": "report", "session": "k3f9x2", "seq": 1841, "uptimeMs": 1840500, "revision": 1798434000001,
  "cameras": [{ "id": "a1b2c3d4", "ok": true, "ageMs": 420 }],
  "zones": [
    { "id": "gleis1", "state": "occupied", "confidence": 0.97, "basis": "seen",
      "locos": [{ "address": 23, "direction": "forward", "confidence": 0.91 }] },
    { "id": "gleis2", "state": "free", "confidence": 0.98, "basis": "seen" },
    { "id": "gleis3", "state": "unknown" }
  ] }
```

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `type` | ja | immer `"report"` |
| `session` | ja | wie im letzten `status` |
| `seq` | ja | ganze Zahl ab 0, mit jedem gesendeten Report um genau 1 größer. Eine Lücke heißt: Ein Report ging verloren, die Sekunde für „frei“ beginnt neu. |
| `uptimeMs` | ja | stetige Uhr in Millisekunden, abgelesen beim Erstellen des Reports |
| `revision` | ja | `revision` der `config`, mit deren Zonen dieser Report entstand |
| `cameras` | ja | jede Kamera, die du auswertest, höchstens 50 |
| `cameras[].id` | ja | ID der Kamera, bis 64 Zeichen aus Buchstaben, Ziffern, `_` und `-` |
| `cameras[].ok` | ja | `false`: kein brauchbares Bild, ihre Zonen sind sofort unbekannt |
| `cameras[].ageMs` | bei `ok: true` | Alter des ausgewerteten Bildes beim Erstellen des Reports |
| `cameras[].reason` | nein | Grund für die Anzeige: `"no_image"` (kein Bild), `"dark"` (zu dunkel) oder `"moved"` (Kamera verstellt). Alles andere erscheint als „unbekannter Grund“, denn die Anzeige sehen alle Benutzer. |
| `zones` | ja | jede Zone deiner Kameras, höchstens 200, jede nur einmal. Eine fehlende ist sofort unbekannt. |
| `zones[].id` | ja | ID aus der `config`, dieselben Zeichen wie bei der Kamera |
| `zones[].state` | ja | `"occupied"`, `"free"` oder `"unknown"` |
| `zones[].confidence` | für `free` | Sicherheit von 0 bis 1. Fehlt sie, zählt sie als 0. |
| `zones[].basis` | für `free` | `"seen"`, wenn die ganze Zone im Bild zu sehen ist. Jeder andere Text bis 64 Zeichen, etwa `"inferred"` für erschlossen, macht aus `free` ein „unbekannt“. |
| `zones[].locos` | nein | erkannte Loks, höchstens 50 |
| `locos[].address` | ja | Lokadresse von 1 bis 9999 |
| `locos[].direction` | nein | `"forward"`, `"backward"` oder `"unknown"` (Vorgabe) |
| `locos[].confidence` | für die Adresse | Sicherheit von 0 bis 1, fehlend 0. Unter 0,8 wird die Adresse übergangen, belegt bleibt die Zone trotzdem. |

Loks zählen nur bei `state: "occupied"`. Ein Verstoß gegen diese Tabelle macht den ganzen Report ungültig (`bad_message`), auch die richtigen Zonen darin.

**`vehicles`, freiwillig, wird noch nicht ausgewertet.** Gedacht für eine spätere Anzeige fahrender Züge im 3D-Plan. OpenStellwerk liest das Feld heute nicht: Es kann weder den Report ungültig machen noch eine Zone beeinflussen.

```json
{ "vehicles": [{ "track": 12, "cameraId": "a1b2c3d4", "address": 23, "position": [0.27, 0.09], "heading": 90, "confidence": 0.88 }] }
```

`track` ist die Nummer der Verfolgung, `address` fehlt bei unbekannter Lok, `position` ist die Mitte als Anteil des Bildes, `heading` die Richtung im Bild in Grad (0 = rechts, im Uhrzeigersinn).

## Nachrichten von OpenStellwerk

### `config`

```json
{ "type": "config", "version": 1, "revision": 1798434000001,
  "zones": [{ "id": "gleis1", "name": "Gleis 1", "cameraId": "a1b2c3d4", "mode": "occupancy", "polygon": [[0.12, 0.08], [0.41, 0.08], [0.41, 0.11]] }],
  "locos": [{ "address": 23, "name": "BR 218" }, { "address": 3 }],
  "reportMs": 500, "timeoutMs": 3000, "maxAgeMs": 2000 }
```

| Feld | Bedeutung |
|---|---|
| `revision` | Nummer dieses Stands, nur für deinen Zugang. Sie steigt, aber nicht in Einerschritten, und ist größer als 32 Bit: Nimm eine 64-Bit-Zahl. |
| `zones` | **alle** Zonen der Anlage, höchstens 100, auch die fremder Kameras. Such dir die mit deiner `cameraId` heraus. |
| `zones[].mode` | `occupancy`: Die Zone meldet belegt und frei. `identity`: Sie nennt nur die Lok, siehe unten. |
| `zones[].polygon` | 3 bis 20 Ecken als Anteil von Bildbreite und Bildhöhe, 0 bis 1, Ursprung oben links. Die letzte Ecke ist mit der ersten verbunden. |
| `locos` | Lokliste. `name` fehlt, wenn keiner vergeben ist oder die Nachricht sonst zu groß würde. |
| `reportMs` | so oft sollst du melden |
| `timeoutMs` | so lange ohne gültigen Report, dann sind deine Zonen unbekannt |
| `maxAgeMs` | älter darf weder Bild noch Report sein |

Eine neue `config` kommt nach einer neuen `session`, wenn sich Zonen oder Lokliste ändern, wenn OpenStellwerk sich neu mit dem Broker verbindet und wenn ein neuer Nachweis der Pünktlichkeit nötig ist.

**Zonen vom Typ `identity`** meldest du genauso. OpenStellwerk übernimmt aus ihnen nur die Lok, und nur solange ein anderer Melder den Block belegt meldet. Einen Block belegen oder frei machen können sie nicht.

### `drive`

```json
{ "type": "drive", "locos": [{ "address": 23, "speed": 40, "forward": true }] }
```

Was die Zentrale über die Loks weiß, als Hilfe beim Zuordnen: Von zwei Zügen im Bild ist der fahrende der mit `speed` über 0. Nach jeder `config` und jedem `status` kommen alle bekannten Loks, danach nur geänderte, höchstens viermal je Sekunde. `speed` ist die Fahrstufe (0 bis 126, bei Loks mit 14 oder 28 Stufen deren Wert), bei Nothalt und ausgeschalteter Gleisspannung sofort 0. `forward` ist die Richtung aus Sicht der Lok, nicht im Bild. Ohne Verbindung zur Zentrale kommt nichts.

### `assign`

```json
{ "type": "assign", "address": 23, "zones": ["gleis1"] }
```

Jemand hat in OpenStellwerk von Hand eingetragen, dass diese Lok jetzt in diesen Zonen steht. Gib dem Zug, den du dort siehst, diese Adresse und melde sie ab dann in `locos`. Die Nachricht kommt einmal, wird nicht gespeichert und geht nur an die Software, die für die Kamera gerade ein brauchbares Bild meldet.

### `error`

```json
{ "type": "error", "seq": 1841, "code": "stale_revision", "message": "Die Kamera-Software arbeitet noch mit einem alten Stand der Zonen (1798434000000)" }
```

`seq` nennt den Report und fehlt, wenn er nicht lesbar war oder der Fehler einen `status` betrifft. Von jedem Code kommt höchstens eine Nachricht je Sekunde; stimmen in einem Report drei Zonen nicht, erfährst du also zuerst nur von einer. Schreib die Nachrichten in dein Protokoll. Richte dich nach `code`, `message` ist für Menschen und kann sich ändern. Den aktuellen Fehler zeigt auch **Verwaltung → Diagnose → Melder**.

| Code | Ursache | Abhilfe | Report verworfen |
|---|---|---|---|
| `bad_message` | kein JSON, Pflichtfeld fehlt, falscher Wert, doppelte Zone oder Kamera; `message` nennt das Feld | nach den Tabellen oben korrigieren | ja |
| `bad_message` | „Unbekannte Sitzung“: kein `status` gesendet, oder ein zweites Programm nutzt denselben Zugang | `status` (noch einmal) senden; je Programm ein eigener Zugang | ja |
| `bad_message` | „Abgemeldet“: Nach dem Last Will kam kein neuer `status` | `status` noch einmal senden | ja |
| `bad_message` | „Meldung … kam nach Meldung …“: `seq` ist nicht gestiegen | je Report um 1 hochzählen, die Reihenfolge einhalten | ja |
| `unsupported_version` | `version` im `status` ist nicht 1 | Software oder OpenStellwerk aktualisieren | Sitzung beendet |
| `stale_revision` | Der Report nennt nicht die zuletzt gesendete `revision` | neue `config` sofort übernehmen. Einzelne Fehler direkt nach einer neuen `config` sind normal, dauernde heißen: `config` nicht übernommen oder mehrere Sekunden Rückstau. | ja |
| `late_report` | Der Report kam mehr als 2 s zu spät, oder die Uhr deiner Software geht falsch | Rückstau vermeiden: Kannst du nicht senden, wirf alte Reports weg | ja |
| `unknown_zone` | Diese Zone gibt es nicht | nur IDs aus der letzten `config` verwenden | nein, der Rest gilt |
| `unknown_loco` | Diese Adresse steht nicht in der Lokliste | nur Adressen aus `locos` der `config` verwenden | nein, die Zone ist belegt ohne Adresse |
| `camera_taken` | Ein anderer Zugang wertet diese Kamera schon aus | nur eine Software je Kamera. Frei wird sie, wenn die andere sie 3 s lang nicht mehr meldet, auch wenn deren Zugang gelöscht wurde. | nein, aber die Zonen dieser Kamera zählen nicht |

Kein `error` kommt, wenn schon der Broker etwas verwirft (falsches Thema, zu groß, zu oft) oder ein Report gespeichert gesendet wurde. Das Verworfene steht beim eingebauten Broker unter **MQTT-Zugänge**.

## Pflichten

1. **Stetige Uhr für `uptimeMs`:** in Python `time.monotonic()`, in Node.js `performance.now()`. Nie die Uhrzeit, denn die springt beim Stellen.
2. **`revision`, `seq` und `uptimeMs` beim Erstellen des Reports eintragen**, nicht beim Absenden. Nur so erkennt OpenStellwerk, dass ein Report in einer Warteschlange lag.
3. **Neue `config` zügig übernehmen.** Bis du ihre `revision` nennst, wird jeder Report verworfen. Nach 3 s sind alle deine Zonen unbekannt und bleiben es. Nenne sie aber erst, wenn du auch mit den neuen Zonen rechnest.
4. **Alle `reportMs` melden, bei einer Änderung sofort**, zusammen höchstens 20-mal je Sekunde. Mehr verwirft der eingebaute Broker.
5. **Bei jedem Start eine neue `session`.** Nach einem Verbindungsabbruch darf sie bleiben, dann muss `seq` weiterzählen. Zähl nur, was du wirklich sendest.
6. **Je Zugang nur ein Programm.**
7. **`ageMs` ehrlich angeben:** vom Moment der Aufnahme an, mit Übertragung und Puffer der Kamera, nicht ab dem Empfang des Bildes. Bleibt das Bild stehen, muss `ageMs` steigen.
8. **Verdeckt ist `unknown`**, nicht `free`: eine Hand im Bild, ein Zug davor, Dunkelheit, ein Schwenk der Kamera.
9. **Last Will hinterlegen** und beim Beenden `online: false` senden.
10. **Nichts aufheben.** Reports nie mit retain senden und nach einer Unterbrechung nichts nachsenden.

## Wie OpenStellwerk auswertet

| Meldung | Wirkung auf die Zone |
|---|---|
| `occupied` | sofort belegt, bei jeder `confidence` und jeder `basis` |
| `free` mit `confidence` ab 0,9 und `basis: "seen"` | frei nach mindestens 1 s ohne Unterbrechung, bis dahin bleibt der alte Zustand. Die Sekunde muss auch zwischen den Bildern liegen: Ein stehendes Bild macht nichts frei, und ein Bild zählt nur, wenn es jünger ist als das letzte, das die Zone nicht frei zeigte. Ein älteres ändert gar nichts. |
| 3 s lang kein freies Bild, das zählt | eine freie Zone wird unbekannt |
| `unknown`, oder `free` ohne diese beiden Bedingungen | unbekannt nach 1 s ohne Unterbrechung, bis dahin bleibt der alte Zustand |
| Zone fehlt, Kamera fehlt, `ok: false` oder `ageMs` über 2000 | sofort unbekannt |
| Pünktlichkeit nicht nachgewiesen | `occupied` sofort belegt, alles andere sofort unbekannt |
| Last Will | alle Zonen der Software sofort unbekannt. Danach braucht es einen neuen `status` und einen Report auf die `config`, die darauf folgt; ältere Reports zählen nicht mehr. |
| 3 s kein gültiger Report, neue `session`, Verbindung zum Broker 3 s weg | alle Zonen der Software unbekannt, danach ist ein neuer Nachweis nötig |
| Kamera, Art oder Umriss der Zone geändert | diese Zone sofort unbekannt |
| Lokadresse mit `confidence` ab 0,8, die in der Lokliste steht | übernommen, sonst belegt ohne Adresse |

Jeder verworfene und jeder fehlende Report (Lücke in `seq`) unterbricht die Sekunde für „frei“, denn er könnte „belegt“ enthalten haben. Sie beginnt dann mit dem ersten Bild neu, das sicher danach entstand. Das gilt auch, wenn ihn schon der Broker verwarf. Eine Zone, die bereits frei ist, bleibt es dabei, aber höchstens 3 s: Bis dahin muss wieder ein Bild zählen. Auch eine neue `config`, ein Report ohne diese Zone oder ohne brauchbares Bild und der Wechsel einer Kamera zu einem anderen Zugang heben die Grenze an, ab der Bilder zählen.

**Bilder in falscher Reihenfolge** schaden nicht: Ein freies Bild, das älter ist als ein belegtes, wird übergangen. Schwankt `ageMs` zwischen 300 und 900 ms, wird eine Zone bei Reports alle 500 ms trotzdem in 1 bis 2 s frei.

**Folgen in der Anlage:** Ein Block mit einer unbekannten Zone gilt nicht als frei, auch wenn ein anderer Melder darin frei meldet. Fahrstraßen durch ihn werden abgelehnt, und eine Lok, die der Server gerade darüber fährt, hält an. Dafür genügt ein einziger Report, in dem die Zone fehlt.

**Zugstandort:** Eine Lokadresse, die nur Kameras nennen, versetzt den Zug erst, wenn eine Zone sie 2 s ununterbrochen gemeldet hat und nur ein Block sie nennt. Es zählen Reports und Bilder, nicht die Dauer der Anzeige: Ein gültiger Report ohne die Adresse, eine Lücke in `seq`, ein verworfener Report oder eine neue `config` lassen die 2 s neu beginnen. Ein von Hand gesetzter Standort gilt 5 s lang gegen jede Kamera. LocoNet- und CAN-Melder gehen immer vor.

## Grenzen

| Grenze | Wert | Darüber |
|---|---|---|
| Größe einer Meldung | 64 kB (65 536 Byte) Nutzdaten, ohne Thema | verworfen; über 256 kB trennt der eingebaute Broker |
| Meldungen je Zugang und Thema | 20 je Sekunde (fremder Broker: 50); eine Abmeldung mit `online: false` zählt nicht mit, nur ihre Wiederholung | verworfen. Kommt trotzdem mehr bei OpenStellwerk an, als es verarbeitet (50 je Sekunde), sind die Zonen der Software sofort unbekannt, und es braucht einen neuen Nachweis. |
| Abos je Verbindung | 50 | weitere Abos abgelehnt |
| Zugänge, Verbindungen | je 50 | abgelehnt |
| Zonen der Anlage | 100 | lässt sich nicht anlegen |

Rechne für die Laufzeit der Nachrichten im Netz hin und zurück zusammen deutlich unter 2 s ein, sonst gelingt der Nachweis der Pünktlichkeit nicht und keine Zone wird frei.

## Ausprobieren ohne Kamera

Das Prüfprogramm spielt eine Kamera-Software nach. Im Ordner von OpenStellwerk:

```bash
npm run dev:vision -- --help
VISION_PASSWORD='…' npm run dev:vision -- --user decke --url mqtt://127.0.0.1:1883 --zone gleis1=occupied:23
```

Es meldet alle Zonen als frei, außer du gibst mit `--zone` etwas anderes an. Die Tasten 1 bis 9 schalten eine Zone weiter (frei, belegt, unbekannt), `h` lässt es schweigen, `l` verspätet jeden Report, `q` beendet. Jede Nachricht von OpenStellwerk erscheint im Terminal. Der Quelltext (`apps/server/src/vision-simulator.ts`) ist zugleich ein kurzes Beispiel für eine Software, die sich an dieses Protokoll hält.

Nimm dazu den Z21-Simulator und nicht die echte Anlage: Ein nachgespieltes „frei“ gilt dort wie ein echtes.

## Fremder Broker, zum Beispiel Mosquitto

Mit `OPENSTELLWERK_MQTT_URL`, `OPENSTELLWERK_MQTT_USER` und `OPENSTELLWERK_MQTT_PASSWORD` nutzt OpenStellwerk einen vorhandenen Broker, der eigene bleibt aus. Der Name in den Themen ist dann frei wählbar, 1 bis 32 Zeichen aus `a–z`, `0–9`, `_` und `-` sind sicher. Rechte und Grenzen setzt jetzt dieser Broker. **Ohne Zugriffsregeln könnte jedes Gerät im Netz eine Zone frei melden.** Gib deshalb OpenStellwerk und jeder Kamera-Software einen eigenen Zugang:

```bash
mosquitto_passwd -c /etc/mosquitto/passwd openstellwerk
mosquitto_passwd /etc/mosquitto/passwd decke
```

`/etc/mosquitto/conf.d/openstellwerk.conf`:

```
listener 1883
allow_anonymous false
password_file /etc/mosquitto/passwd
acl_file /etc/mosquitto/acl
```

`/etc/mosquitto/acl`:

```
# OpenStellwerk selbst
user openstellwerk
topic read openstellwerk/vision/+/status
topic read openstellwerk/vision/+/report
topic write openstellwerk/vision/+/config
topic write openstellwerk/vision/+/drive
topic write openstellwerk/vision/+/assign
topic write openstellwerk/vision/+/error

# Kamera-Software: jede nur unter ihrem eigenen Namen (%u)
pattern write openstellwerk/vision/%u/status
pattern write openstellwerk/vision/%u/report
pattern read openstellwerk/vision/%u/config
pattern read openstellwerk/vision/%u/drive
pattern read openstellwerk/vision/%u/assign
pattern read openstellwerk/vision/%u/error
```

Die Zeilen mit `pattern` gelten für alle Benutzer, der Name des Zugangs muss also der Name im Thema sein. Dieses Beispiel folgt der Dokumentation von Mosquitto, mit OpenStellwerk ist es noch nicht erprobt.

Drei Unterschiede zum eingebauten Broker:

- Verbinde dich ausdrücklich mit Clean Session, sonst liefert der Broker nach einer Unterbrechung alte Nachrichten nach.
- Die Größe einer Meldung prüft OpenStellwerk hier erst, wenn es sie ganz empfangen hat. Eine sehr große belastet also den Server selbst. Setz am Broker eine Grenze (Mosquitto: `message_size_limit 262144`; kleiner nicht, denn die `config` kann 200 kB groß werden), oder nimm den eingebauten Broker, der größere Meldungen selbst abfängt. Er ist die empfohlene Lösung.
- Ein gelöschter Zugang hinterlässt seinen gespeicherten `status`. Eine leere, gespeicherte Nachricht an dieses Thema entfernt die Software aus der Anzeige.
