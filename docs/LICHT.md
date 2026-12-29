# Licht

[Zurück zur Übersicht](../README.md)

Unter **Bedienen → Licht** steht deine Anlage als Plan in 3D. Du tippst ein Haus oder eine Laternengruppe an und schaltest oder dimmst die Räume einzeln. Angeschlossen wird das Licht über einen ESP32 mit der freien Software [WLED](https://kno.wled.ge) oder über Schaltdecoder an der Zentrale. WLED braucht keine Zentrale: Das Register ist auch ohne Verbindung zur Z21 da.

**Mit echter Hardware noch nicht erprobt.** Die Steuerung von WLED ist bisher nur gegen einen Simulator geprüft (`npm run dev:wled`), nicht an einem echten ESP. Lampen an Schaltdecodern sind ebenfalls nur gegen den Z21-Simulator geprüft. Fang mit einem ESP und wenigen LEDs an, bevor du Häuser fest verkabelst.

## Einkaufsliste und Verdrahtung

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

## WLED einrichten

1. **Aufspielen:** ESP per USB an den Rechner stecken, <https://install.wled.me> in Chrome oder Edge öffnen und der Anleitung folgen.
2. **Ins WLAN:** Mit dem WLAN `WLED-AP` verbinden (Passwort `wled1234`), `4.3.2.1` im Browser öffnen, unter **Config → WiFi Setup** Name und Passwort deines WLANs eintragen.
3. **Feste Adresse:** Im Router dafür sorgen, dass der ESP immer dieselbe IP-Adresse bekommt, oder sie unter „WiFi Setup“ bei „Static IP“ eintragen.
4. **LEDs:** Unter **Config → LED Preferences** bei „Hardware setup“ den LED-Typ (WS281x), die Anzahl („Length“) und den Pin („Data GPIO“) einstellen. Stimmen die Farben nicht, die Farbreihenfolge („Color Order“) ändern, bis Rot rot ist.
5. **Strom begrenzen:** Auf derselben Seite „Enable automatic brightness limiter“ einschalten und bei „Maximum PSU Current“ weniger eintragen, als das Netzteil liefert, im Beispiel 3000 mA.
6. **Beim Einschalten dunkel:** „Turn LEDs on after power up/reset“ ausschalten. Sonst leuchtet nach jedem Einschalten die ganze Kette, bis OpenStellwerk den ESP gefunden hat.

Ein ESP gehört ganz OpenStellwerk: Der Server macht aus der Kette ein einziges Segment und stellt Helligkeit und Farben ein. Was du daneben in der WLED-App änderst, wird nach spätestens etwa 10 Sekunden überschrieben. Ein ESP, mit dem noch kein Raum verbunden ist, bleibt unberührt.

## Gerät eintragen

**Verwaltung → Licht → Lichtgeräte** (Admin): „+ Neues Gerät“, Name und Adresse eintragen, „Prüfen“ zeigt WLED-Version und Zahl der LEDs, dann „Speichern“. Es gehen bis zu 16 Geräte. Zum Ausprobieren ohne ESP startet `npm run dev:wled` einen simulierten mit 60 LEDs; Adresse `127.0.0.1:8090`.

Tauschst du einen ESP aus, ändere nur die Adresse. Die Räume bleiben verbunden.

## Plan zeichnen

**Verwaltung → Licht → Plan bearbeiten** (Admin, Fenster mindestens 900 Pixel breit, also Rechner oder Tablet quer). Ist der Plan leer, bietet er „Beispielplan laden“ an.

- **Setzen:** Links Haus, Kirche, Halle, Laternen, Bäume, Bahnsteig oder Straße wählen, rechts bei Bedarf die Größe einstellen und in den Plan tippen. Mit der Maus siehst du vorher den Umriss. Gelände und Gleise zeichnest du Punkt für Punkt. Gleise sind hier nur Bild, geschaltet wird im Stellwerk.
- **Ändern:** Antippen wählt aus, danach lässt sich das Objekt ziehen. Rechts stehen der Name und zwei Register: „Räume“ und „Aussehen“ mit Maßen, Etagen, Dach, Farbe und Drehung. Ohne Auswahl stehen dort Grundfläche (bis 2000 × 2000 cm) und Ebenen, etwa für einen Schattenbahnhof.
- **Räume:** Ein neues Haus bringt schon Räume mit, weitere legst du mit „Raum hinzufügen“ an. Welche Fenster dazugehören, verteilt der Plan selbst, oder du legst Etage und Seite fest. Eine Laternengruppe hat ein Licht und schaltet gemeinsam.
- **Anschluss:** Je Raum ein Lichtgerät mit LED-Nummern (gezählt ab 0, z. B. `0-2, 7`) oder eine Adresse an der Zentrale. Räume ohne Anschluss darfst du schon anlegen und schalten: Zum Ausprobieren leuchten ihre Fenster im Plan, auf der Raumtafel steht „soll an“ und „nicht angeschlossen“, weil in der Anlage nichts leuchtet.
- **LED suchen:** Mit − und + gehst du die Kette durch, die gewählte LED leuchtet 3 Sekunden weiß. „LED übernehmen“ fügt die Nummer den LEDs des Raums hinzu. Beim Anschließen trägt der Editor die nächste freie Nummer ein; gehört sie nicht zum Raum, lösche sie aus dem Feld.
- **Speichern:** Hat inzwischen jemand anderes gespeichert, wird dein Stand abgelehnt. Dein Entwurf bleibt offen, bis du „Neuen Stand laden“ wählst.

Grenzen: 500 Objekte, 1000 Lichter, 64 LED-Bereiche je Raum.

## Lampen an der Z21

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

## Schalten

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

## Dateien und REST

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

# Module über MQTT anmelden

Unter **Verwaltung → Verbindung → MQTT-Zugänge** (Admin) lässt du Module an der Anlage herein, zum Beispiel eine Kamera-Software. OpenStellwerk bringt den MQTT-Broker dafür mit; er ist aus, bis du ihn einschaltest.

1. **Einschalten:** „Nur dieser Rechner“ für Programme auf demselben Rechner, „Heimnetz“ für andere Geräte. Der Port ist 1883 und lässt sich ändern (1024 bis 65535).
