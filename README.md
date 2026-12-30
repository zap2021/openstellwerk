# OpenStellwerk

Freie Modellbahnsteuerung im Browser für Zentralen mit Z21-LAN-Protokoll: Fahren, Stellwerk mit gesicherten Fahrstraßen, Fahrplan, Licht und Verwaltung. Ein kleiner Server läuft auf deinem Rechner oder einem Raspberry Pi, bedient wird auf Tablet, Handy oder PC.

*OpenStellwerk is a free, browser-based control system for model railways using command stations with the Z21 LAN protocol: driving, interlocking, timetable and layout lighting. The user interface and documentation are in German.*

[Projektseite](https://openstellwerk.de) · [Hilfe](https://openstellwerk.de/hilfe.html) · [Releases](https://github.com/zap2021/openstellwerk/releases) · [Issues](https://github.com/zap2021/openstellwerk/issues) · <mail@openstellwerk.de>

![Fahren und Stellwerk im Demo-Modus: Lokleiste, Fahrregler und Gleisbild mit einem gestellten Weg](docs/bilder/stellwerk.webp)

## Was es kann

- **Fahren:** Geschwindigkeit, Richtung und Funktionen, auf Wunsch mit realistischer Beschleunigung, Lok-Bildern und Automatik je Lok
- **Stellwerk:** eigenes Gleisbild, Fahrstraßen durch Antippen von Start und Ziel, Sicherung über Blöcke, Züge im Gleisbild, Regeln für Rückmelder
- **Fahrplan:** Züge, Takt, Bildfahrplan und Abfahrtstafel für einen zweiten Bildschirm; der Server kann Loks selbst fahren
- **Licht:** 3D-Plan der Anlage, Räume und Laternen über WLED (ESP32) oder Schaltdecoder
- **Verwaltung:** CV-Programmierung, Benutzer und Rollen, Datensicherung, Update aus der Oberfläche, Diagnose
- **Kamera als Melder (Beta):** Anschluss für eine Kamera-Software über den eingebauten MQTT-Broker

Gesicherte Fahrstraßen brauchen Besetztmelder. Ohne Melder stellen Fahrstraßen nur die Weichen, ohne Prüfung und Verriegelung; Fahren, Weichen, Signale und Licht gehen uneingeschränkt.

## Ausprobieren ohne Hardware

Nötig ist [Node.js](https://nodejs.org) ab Version 22.19 (Linux, macOS oder Windows).

```bash
git clone https://github.com/zap2021/openstellwerk.git
cd openstellwerk
npm ci
npm run build
npm start
```

Dann <http://localhost:3001> öffnen und „Demo starten“ wählen. Die Demo ersetzt die Zentrale durch eine simulierte und lässt eigene Daten unberührt. Mit einer echten Zentrale trägst du unter **Verwaltung → Verbindung → Zentrale und Demo** deren IP-Adresse ein.

Der Server ist so nur auf dem eigenen Rechner erreichbar und fragt kein Passwort ab. Für Tablet und Handy siehe [Betrieb](docs/BETRIEB.md).

## Auf dem Raspberry Pi

Die [Schritt-für-Schritt-Anleitung](docs/INSTALLATION-RASPBERRY-PI.md) führt von der leeren SD-Karte bis zur ersten Fahrt. Ein Raspberry Pi 3 genügt.

## Was erprobt ist

| Bereich | Stand |
|---|---|
| Verbinden und Loks fahren | an einer echten z21 erprobt |
| Dauerbetrieb als Dienst | läuft auf einem Raspberry Pi mit Raspbian 12 |
| Fahrautomat, Zielfahrt, Einmessen, CV-Werte sichern | nur mit Tests und Simulator geprüft |
| Licht über WLED und Schaltdecoder | nur mit Simulator geprüft |
| Kamera als Melder | Beta, nur mit nachgespielter Kamera-Software geprüft |

Bleib beim ersten Versuch mit einer neuen Funktion am Nothalt und beginne mit niedriger Fahrstufe. OpenStellwerk ersetzt viele Funktionen der `Z21_Maintenance.exe`, aber keine Firmware-Updates ([Einzelheiten](docs/ENTWICKLUNG.md#noch-nicht-enthalten)).

## Dokumentation

| Thema | Inhalt |
|---|---|
| [Installation auf dem Raspberry Pi](docs/INSTALLATION-RASPBERRY-PI.md) | Schritt für Schritt, auch für Einsteiger |
| [Betrieb](docs/BETRIEB.md) | Einstellungen, HTTPS, Update und Rückweg, Benutzer und Rollen, Datensicherung, App auf Handy und Tablet |
| [Bedienung](docs/BEDIENUNG.md) | Fahrstraßen, Fahrplan, Automatik, Regeln, CV-Werte, Verhalten bei Störungen |
| [Licht](docs/LICHT.md) | Einkaufsliste, Verdrahtung, WLED, Plan zeichnen, REST |
| [Kamera und Module über MQTT](docs/KAMERA-UND-MODULE.md) | Broker, Zugänge, Kamerazonen |
| [Protokoll für Kamera-Software](docs/KAMERA-MQTT.md) | Nachrichten und Fehlercodes für Entwickler |
| [Entwicklung und Protokoll](docs/ENTWICKLUNG.md) | Architektur, Simulator, Tests, Umfang des Z21-Protokolls |

## Fehler melden und mitmachen

Fehler und Wünsche bitte als [Issue](https://github.com/zap2021/openstellwerk/issues). Hilfreich sind Version (steht im Menü der Kopfzeile), Zentrale und die Schritte bis zum Fehler. Den Text aus „Problem melden“ in der Oberfläche kannst du dafür kopieren.

Sicherheitslücken bitte **nicht** öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben.

## Rechtliches

OpenStellwerk ist ein privates Projekt und kein Produkt von Roco, Fleischmann oder der Modelleisenbahn GmbH und wird von ihnen nicht unterstützt. „Z21“ ist eine Marke ihres Inhabers und steht hier nur für das Gerät und sein öffentlich dokumentiertes LAN-Protokoll. Bis Version 0.4.1 hieß das Projekt „z21-web“.

Lizenz: MIT, siehe [LICENSE](LICENSE). Die mitgelieferten Schriften stehen unter der SIL Open Font License 1.1.
