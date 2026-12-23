# Licht und Szenen (Design)

Kennzeichnung: **[N]** = vom Nutzer gewünscht oder bestätigt, **[V]** = Vorschlag, dem der Nutzer im Gespräch nicht widersprochen hat, **[F]** = Festlegung beim Aufschreiben, noch zu prüfen.

## Absicht
OpenStellwerk steuert bisher den Fahrbetrieb. Dazu kommt ein getrennter Bereich für alles rund um die Anlage, zuerst Beleuchtung, später bewegte Elemente [N]. Es geht um Stimmung auf der Anlage und darum, Lichter dort zu finden, wo sie stehen, statt in einer Adressliste [V].

Ausgangslage [N]: Lampen in Gebäuden hängen heute an einfachen Schaltern. Das sind Schalter von Hand, keine Decoder: Keine Lampe hängt heute an der Z21. Geplant sind LED-Leisten oder LED-Module an einem Bus, angesteuert von einem ESP; beides ist noch nicht vorhanden.

## Ziele
- 3D-Plan der Anlage aus einem Baukasten: Grundfläche, Ebenen, Gelände, Häuser, Laternen, Bäume, Gleise in echten Maßen (cm) [N].
- Haus antippen, Räume einzeln schalten und dimmen [N]. Auf Tablet drehbar in 3D, auf dem Handy mindestens als 2D-Ansicht von oben [N].
- Ansteuerung über WLED auf einem ESP [N] und über Zubehöradressen der Z21 [N].
- Szenen mit weichem Übergang und bewohnten Räumen; Automatik nach Uhrzeit und Zugereignissen [N].
- Ein 3D-Scan vom Handy als Vorlage, schematisch dargestellt, als letzte Ausbaustufe [N].

## Nicht-Ziele
- Keine eigene ESP-Firmware, kein MQTT, keine Servos oder Motoren in diesem Vorhaben. Bewegte Elemente bekommen ein eigenes Konzept; Plan, Geräteanbindung und Szenen sind dafür erweiterbar.
- Keine automatische Erkennung von Häusern im Scan. Keine fotorealistische Darstellung.
- Keine Flackereffekte (Fernseher, Kamin, Schweißlicht). Kein Umbau des Gleisbilds, keine Ableitung des Plans daraus.
- Keine 230-V-Geräte.

## Muss nicht passieren (Anti-Ziele)
- Licht darf Fahren, Stellwerk oder Nothalt weder verzögern noch blockieren, auch nicht bei nicht erreichbarem ESP.
- Eine Lampe darf nie eine Weiche oder ein Signal umstellen, die OpenStellwerk kennt (Gleisbild). Unbekannte Weichen kann das Programm nicht erkennen; deshalb bestätigt man beim Eintragen einer Z21-Adresse, dass dort nur die Lampe hängt [F].
- Der Plan darf nie „an“ behaupten, wenn das Gerät nicht erreichbar ist.
- Die übrige Oberfläche darf durch die 3D-Bibliothek nicht langsamer laden.

## Rahmenbedingungen
- Server: Fastify/TypeScript, ein Node-Prozess, ab Raspberry Pi 3. Oberfläche: React/Vite, Bibliotheken werden mitgeliefert, kein Internet zur Laufzeit.
- Speicherung über `JsonFile`, Prüfung beim Speichern mit deutschen Meldungen, Teil der Datensicherung (`backup.ts`), Rollen in `roles.ts` (Standard ist Admin).
- Der Bereich „Bedienen“ zeigt heute ohne verbundene Zentrale keine Register. „Licht“ muss auch dann erreichbar sein.
- Die Fahrplanuhr läuft nur mit verbundener Zentrale.

## Ansätze
**Software auf dem ESP:** WLED [N gewählt], weil fertig, frei und ohne eigene Pflege; einzelne LEDs sind über die JSON-Schnittstelle setzbar. Verworfen: eigene Firmware (großer Aufwand, dauerhafte Pflege), ESPHome/Tasmota über MQTT (zusätzlicher Broker, einzelne LEDs umständlicher).

**3D-Plan:** Baukasten [N gewählt]. Verworfen: Baukasten auf Foto (passt nicht bei mehreren Ebenen), 3D-Scan als Darstellung (große Dateien, nach Umbau neu, Fenster nicht beleuchtbar).

**Darstellung im Browser** [F]: three.js (MIT) direkt, erst beim Öffnen des Registers nachgeladen. Verworfen: react-three-fiber (weitere Abhängigkeit ohne Bedarf), CSS-3D oder SVG-Isometrie (nicht frei drehbar).

**Wer rechnet das Licht** [F]: Der Server hält den Sollzustand und schickt fertige Farben; WLED-Effekte, -Presets und -Segmente bleiben ungenutzt. So gelten Szenen über mehrere Geräte und die Z21 hinweg.

## Bedienung
Vorlage ist der bediente und bestätigte Entwurf (`2026-12-22-licht-und-szenen-entwurf/`, Bilder und Quelltext; Wegwerfcode, verbindlich sind Aussehen und Bedienung, nicht der Aufbau): Plan in der Mitte, Szenenleiste unten, Tafel mit Räumen rechts (Handy: unten). Darstellung **Miniatur** (Standard) und **Stelltisch**, je Browser gemerkt; das Weißmodell entfällt [N].

- Neues Register „Licht“ unter „Bedienen“, ohne Zentrale das einzige Register neben dem heutigen Hinweis [F].
- **Ansicht:** ziehen dreht, zwei Finger zoomen und verschieben. „Von oben“ ist derselbe Plan senkrecht gesehen, verschieben statt drehen; auf hochkanten Bildschirmen um 90° gedreht. Handy startet „Von oben“. Ebenen sind einzeln ausblendbar.
- **Antippen** wählt ein Objekt; Tafel mit „Alles einschalten/ausschalten“, je Raum an/aus und Helligkeit; Helligkeit verstellen schaltet ein, langes Drücken schaltet das ganze Haus (Nachtrag 23.12.2026). Reine Schaltlampen (Z21) haben keinen Helligkeitsregler. Fehlt ein Anschluss, ist der Raum als „nicht angeschlossen“ gekennzeichnet und im Plan trotzdem schaltbar (reine Vorschau) [F].
- **Ohne WebGL** erscheint statt des Plans eine Liste der Objekte mit denselben Schaltern; die Liste ist auch der Weg für Tastatur und Screenreader [F].
- **Tageslicht im Plan** folgt der laufenden Fahrplanuhr, sonst der Angabe der aktiven Szene (hell, dämmrig, dunkel) [F]. Von Hand lässt sich das Bild auf Tag oder Abend festlegen (Nachtrag 23.12.2026).
- **Rollen:** Benutzer schalten und starten Szenen; Administratoren bearbeiten Plan, Geräte, Szenen und Automatik [V].

**Editor** (Administrator, ab Tabletgröße) [F]: Objekte aus einer Palette setzen, ziehen (Raster 1 cm), drehen (15°), Maße, Etagen, Dach und Farbe ändern, kopieren, löschen, rückgängig. Gelände als Flächen mit Höhe, Gleise als Linienzug mit Rundung, beides rein optisch. Laternen lassen sich zu einer Gruppe mit gemeinsamem Licht zusammenfassen. Ungespeichertes ist wie im Gleisbild-Editor geschützt. „Beispielplan laden“ nur bei leerem Plan. Bei gleichzeitiger Bearbeitung wird der ältere Stand mit einer Meldung abgelehnt, nicht überschrieben.

## Daten
Maße in cm, Ursprung in einer Ecke der Grundfläche, Höhe über deren Oberkante; negative Höhen liegen darunter. Damit passt der spätere Scan ohne Umbau.

```ts
Scenery  { rev, board: { w, d }, levels: Level[], terrain: Terrain[], tracks: Track[], objects: SceneryObject[], lights: Light[] }
Level    { id, name, z }                       // z = Höhe der Ebene
Terrain  { id, levelId, points: [x, y][], z, height }
Track    { id, levelId, points: [x, y][], closed }
SceneryObject { id, levelId, kind: "house" | "church" | "hall" | "lampGroup" | "tree" | "platform" | "street",
           name?, x, y, z, rot, w, d, floors?, roof?, color?, points?: [x, y][] }  // points: Laternen, Bäume
Light    { id, objectId, name, output?: Output, color?: "#rrggbb", floor?, part?: "left" | "right" | "all" }   // Raum oder Lampengruppe
Output   { type: "wled", deviceId, leds: [von, bis][] }  // Nummern ab 0, bis einschließlich
         | { type: "turnout", address, invert? } | { type: "ext", address, on, off }
Device   { id, name, kind: "wled", host }
LightState { on, bri (1..100), color? }
Scene    { id, name, fadeMs (0..60000), daylight?, entries: { lightId, on, bri?, color?, lively? }[] }
LightRule { id, name, enabled, trigger, conditions, sceneId }
```
`floor` und `part` legen fest, welche Fenster zum Raum gehören [F]. Neue Räume verteilt der Editor der Reihe nach von unten, zwei je Etage; ein einzelner Raum bekommt die ganze Etage. Der Administrator kann es ändern.

Dateien: `scenery.json` (Plan und Lichter), `lighting.json` (Geräte, Szenen, Regeln, Automatik an/aus), `lighting-state.json` (letzter Sollzustand, nicht in der Sicherung). Grenzen [F]: 500 Objekte, 1000 Lichter, 16 Geräte, 100 Szenen, 100 Regeln, Grundfläche bis 2000 × 2000 cm.

Gelöschte Lichter verschwinden aus Szenen. Regeln mit fehlender Szene, fehlendem Block oder fehlender Fahrstraße laufen nicht und sind markiert, wie bei den Gleisbild-Regeln.

## Ansteuerung
**Schichten:** `LightEngine` (Sollzustand, Überblendung, Szenen) → `LightDriver` je Anschlussart (`wled`, `z21`) → Gerät. Neue Gerätearten sind ein weiterer Treiber.

**WLED:** JSON-Schnittstelle über HTTP, `GET /json/info` zum Prüfen (Name, `mac`, `ver`, `leds.count`), `POST /json/state` mit `seg.i` (Farbbereiche). Laut Doku: Einschalten und Einzel-LEDs nicht in derselben Anfrage; höchstens 256 Farben je Anfrage; Anfragen nacheinander; Ausschalten des Geräts beendet die Einzelsteuerung. Deshalb bleibt das Gerät an, „aus“ heißt Schwarz, und der Server rechnet Helligkeit in die Farbe ein.
- Je Gerät höchstens eine Anfrage gleichzeitig, Zeitgrenze 2 s, nur der neueste Stand wartet. Kein Folgen von Weiterleitungen, Antwort begrenzt.
- Alle 10 s Erreichbarkeit prüfen; nach Wiederkehr oder Neustart des ESP kompletten Sollzustand senden.
- LED-Typ, Farbreihenfolge und Strombegrenzung stellt man in WLED ein; die Anleitung erklärt es.
- **Am echten ESP messen** (Doku schweigt): ob Haupt- und Segmenthelligkeit auf `seg.i` wirken, Gammakorrektur, Verhalten von `transition` bei `seg.i`, machbare Anfragerate. Überblenden: WLED-`transition`, falls es bei Einzel-LEDs wirkt; sonst Zwischenschritte vom Server mit der gemessenen Rate; reicht die nicht, DDP (UDP 4048) nur während des Übergangs und danach der Endstand per JSON.
- **Reihenfolge** [F]: Es beginnt ohne Hardware mit Plan, Editor und einem WLED-Simulator, der das dokumentierte Verhalten nachbildet. Überblendet wird zunächst mit Zwischenschritten vom Server. Gemessen wird, sobald ein ESP mit LEDs da ist, danach werden Simulator und Treiber angepasst. Stufe 1 wird erst nach diesem Test veröffentlicht.

**Z21** [F]: `setTurnout` und `setExtAccessory` der vorhandenen Station. Der Treiber kommt in Stufe 1 zuletzt.
- Lampenbefehle laufen durch dieselbe Warteschlange wie die Weichen des Gleisbilds (`SignalBox`, 250 ms Abstand), aber nachrangig: Weichen und Signale kommen immer zuerst. 100 Lampen brauchen so rund 25 s.
- Unterstützt werden Decoder, die nach dem kurzen Schaltimpuls (150 ms) ihren Zustand halten. Decoder, die nur während des Impulses leuchten, gehen nicht; die Anleitung sagt das.
- **Adressen:** Benutzt das Gleisbild eine Adresse, hat es Vorrang. Der Server lehnt sie beim Eintragen einer Lampe ab. Kommt sie später durch Bearbeiten, Wiederherstellen oder Demo ins Gleisbild, wird die Lampe nicht mehr geschaltet und als „Adresse belegt“ markiert. Die Register „Weichen“ und „Signale“ verweigern Adressen von Lampen mit Hinweis auf „Licht“.
- Ohne Verbindung bleibt der Sollzustand vorgemerkt und wird nach dem Verbinden gesendet. Kein Dimmen; Überblendung schaltet am Anfang (an) oder Ende (aus).

**Testen am Haus:** „LED suchen“ lässt im Editor eine gewählte LED-Nummer aufleuchten und stellt danach den Sollzustand wieder her [F].

## Szenen
- Eine Szene ändert nur die Lichter, die sie enthält [V]. Anlegen aus dem aktuellen Zustand („Als Szene speichern“), Auswahl der enthaltenen Objekte, danach bearbeitbar.
- Eine neue Szene bricht eine laufende Überblendung vom gerade erreichten Wert aus ab. Schalten von Hand wirkt sofort und nur auf dieses Licht.
- **Bewohnt** [N]: Räume mit `lively` starten im gespeicherten Zustand und wechseln danach zufällig zwischen an und aus, jeweils nach 1 bis 8 Minuten echter Zeit, je Raum unabhängig, mit 1 s Überblendung [F]. Es endet für den Raum, sobald er von Hand geschaltet wird oder eine andere Szene ihn enthält.
- Mitgeliefert werden keine Szenen; der Beispielplan bringt Tag, Abend und Nacht mit.
- „Alles aus“ ist eine feste Taste, kein Szeneneintrag, und beendet „bewohnt“.
- Szene „aktiv“: die zuletzt gestartete, bis ein Licht daraus von Hand geändert wird; dann „geändert“.

## Automatik
- **Auslöser** [V]: Uhrzeit (Fahrplanuhr oder echte Uhrzeit, je Regel), Block belegt oder frei mit Haltezeit, Fahrstraße eingestellt oder aufgelöst. **Bedingungen** (optional): Zeitraum, Block-Zustand. **Aktion:** Szene starten.
- Zeitregeln feuern beim Überschreiten der Uhrzeit, für Fahrplanuhr und echte Uhrzeit getrennt. Szenen dürfen Teile der Anlage betreffen, deshalb werden mehrere übersprungene Regeln alle der Reihe nach verrechnet und nur das Endergebnis wird gesendet [F]. Bei gleicher Uhrzeit gilt die Reihenfolge der Liste. Regeln mit nicht erfüllter Bedingung zählen nicht.
- **Uhr stellen** (vor oder zurück) [F]: Es gilt der Zustand, den die Zeitregeln der letzten 24 Stunden bis zur neuen Uhrzeit ergeben, also auch die letzte Regel des Vortags.
- **Nach einem Neustart** [F]: Der gespeicherte Zustand gilt samt Handänderungen. Darauf werden nur Regeln nach echter Uhrzeit angewendet, die während der Pause fällig wurden (höchstens 24 Stunden); dafür merkt sich der Server den letzten Prüfzeitpunkt. Für die Fahrplanuhr wird nichts nachgeholt, sie stand still.
- Die Bedingung „Zeitraum“ nennt ihre Uhr selbst; eine stehende Fahrplanuhr zählt mit ihrer angezeigten Zeit [F]. Zeiträume über Mitternacht sind erlaubt.
- Hand geht vor: Handänderungen bleiben, bis eine Szene dieses Licht ändert. Ein Schalter hält die ganze Automatik an; beim Wiedereinschalten wird nichts nachgeholt [F].
- Erstes Lesen der Melder nach dem Verbinden löst nichts aus; ausgefallene Melder gelten weder als belegt noch frei; höchstens eine Auslösung je Regel alle 2 s (wie Gleisbild-Regeln).
- Die Gleisbild-Regeln und Lok-Automatismen bleiben unverändert.

## Störungen
- **Nothalt und Gleisspannung aus:** ESP-Licht bleibt an, Szenen und Automatik laufen weiter [V]. Lampen am Gleisstrom können ausgehen; nach dem Wiedereinschalten sendet der Server den Sollzustand erneut.
- **Gerät weg:** betroffene Räume „nicht erreichbar“, grau im Plan; Schalten bleibt möglich und wird vorgemerkt. Ein Eintrag im Verlauf beim Ausfall und bei der Rückkehr.
- **Serverneustart:** der gespeicherte Sollzustand gilt weiter, auch „bewohnt“; verpasste Zeitregeln siehe Automatik. Beim Beenden bleibt das Licht, wie es ist.
- **WLED von außen bedient:** OpenStellwerk übernimmt das nicht und stellt seinen Stand beim nächsten Schalten, spätestens beim Prüfen alle 10 s, wieder her [F].

## Schnittstelle
Der Plan reist nicht im Live-Zustand mit, sondern nur seine Nummer `rev`; der Browser lädt ihn bei Änderung neu. Ebenso `lightRev` für Lichtzustände, Erreichbarkeit, aktive Szene und Automatik: Der Browser holt sie über `GET /api/lighting`, sobald sich die Nummer ändert. So bleibt der Live-Zustand, der bei jeder Lokbewegung verschickt wird, klein.
- Benutzer: `GET /api/scenery`, `GET /api/lighting`, `POST /api/lights/:id`, `POST /api/scenery/objects/:id/lights`, `POST /api/lighting/off`, `POST /api/scenes/:id/start`, `POST /api/lighting/automation`.
- Administrator: `PUT /api/scenery`, `PUT /api/scenes`, `PUT /api/light-rules`, Geräte anlegen, prüfen, löschen, `POST /api/light-devices/:id/identify`.

## Ausbaustufen
Jede Stufe ist für sich nutzbar und kann eine eigene Version werden.
1. **Plan und Licht von Hand:** Plan, Editor, 2D/3D, Liste, WLED- und Z21-Anschluss, Simulator, Sicherung, Hilfe.
2. **Szenen und Automatik:** Szenen, Überblendung, bewohnte Räume, Regeln.
3. **3D-Scan als Vorlage:** GLB hochladen (bis 100 MB), Maßstab über zwei angetippte Punkte und echten Abstand, ausrichten, als vereinfachtes einfarbiges Gelände in Höhenstufen anzeigen, ausblenden. Der Scan liegt als Datei im Datenordner und ist nicht Teil der Sicherung. Vorher Probescan mit dem Handy des Nutzers; bis dahin sind Einzelheiten offen.

## Fertig, wenn
- Stufe 1: ein Haus mit fünf Räumen an einem echten ESP lässt sich vom Tablet über den Plan schalten und dimmen, Reaktion unter 0,5 s. ESP aus- und einstecken stellt das Licht binnen 15 s wieder her. Ein abgeschalteter ESP ändert die Reaktion der Fahrbefehle nicht messbar.
- Stufe 2: ein Tag der Fahrplanuhr mit Tag, Abend und Nacht läuft ohne Eingriff; bewohnte Räume wechseln.
- Beispielplan mit 200 Objekten läuft auf einem üblichen Tablet beim Drehen mit mindestens 30 Bildern je Sekunde; im Ruhezustand wird nicht gezeichnet. Die Startseite lädt höchstens 10 kB mehr als vorher.

## Dem Umsetzenden überlassen
Dateiaufteilung, Aufbau der 3D-Szene, Bündelung gleicher Objekte, genaue Farben, Gestaltung der Editor-Bedienelemente, Textlaut der Meldungen im Stil der App, Testaufteilung. Tests zuerst.
