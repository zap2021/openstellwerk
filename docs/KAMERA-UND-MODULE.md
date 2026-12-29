# Kamera und Module über MQTT

[Zurück zur Übersicht](../README.md)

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

Wer eine Kamera-Software schreibt, findet Ablauf, Nachrichten, Fehlercodes und eine Konfiguration für Mosquitto in [KAMERA-MQTT.md](KAMERA-MQTT.md). Ohne Kamera ausprobieren: `npm run dev:vision -- --help`.

| Datei im Datenordner | Inhalt | Datensicherung |
|---|---|---|
| `mqtt.json` | Einstellung des Brokers und Zugänge, vom Passwort nur eine Prüfsumme | nein, nach dem Wiederherstellen auf einem neuen Rechner Zugänge neu anlegen |
| `zones.json` | Kamerazonen | ja |
| `vision.json` | laufende Nummer für die Kamera-Software | nein, entsteht von selbst neu |

REST (Admin): `GET/POST /api/zones`, `PUT/DELETE /api/zones/:id`.
