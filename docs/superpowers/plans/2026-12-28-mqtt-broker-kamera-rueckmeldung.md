# MQTT-Broker und Kamera-Rückmeldung: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine Kamera-Software meldet über MQTT, welche Gleiszone belegt, frei oder unbekannt ist und welche Lok darin steht; OpenStellwerk behandelt das wie einen Besetztmelder.

**Architecture:** Aedes läuft als eingebauter Broker in einem eigenen Worker, der Server spricht mit ihm als gewöhnlicher MQTT-Client. `vision.ts` prüft die Meldungen, wertet sie zeitlich aus und legt je Zone einen Zustand in den Live-Zustand. Ab dort greifen die vorhandenen Wege: Melder am Gleisfeld → Block → Sicherung, Regeln, Fahrplan, Fahrautomat.

**Tech Stack:** TypeScript, Fastify, React 18, vitest. Neu: `aedes` ≥ 2.2.1 und `mqtt` 5 (beide MIT).

**Spec:** Konzept „Schnittstelle Kamera an OpenStellwerk“ vom 28.12.2026 (liegt beim Auftraggeber, nicht im Repository). Alles für den Bau Nötige steht hier unter „Entwurf“.

## Umfang

Enthalten: Broker, Zugänge, Zonen, Auswertung, Anbindung an Gleisbild und Automatik, Zonen-Editor, Züge im Gleisbild, Prüfprogramm ohne Kamera.
Nicht enthalten: die Erkennung selbst (Python, Modell, Tracking; eigener Plan), WLED über MQTT (bleibt bei HTTP, entschieden am 28.12.2026), Home Assistant, TLS, fahrende Züge im 3D-Plan (eigener Schritt, sobald die Erkennung läuft). Über MQTT nimmt der Server nie Fahr-, Weichen- oder Nothaltbefehle an.

## Am Code geprüft

- Fahrautomat: Fällt der Melder des Zielblocks aus, während die Fahrstraße „running“ ist, fährt die Lok bis zu `maxRunMs` (5 min) weiter. Nachgestellt, bestätigt. Betrifft auch heutige Melder.
- `Interlocking.step` setzt eine Fahrstraße in „setting“ und „set“ beim ersten `undefined` sofort auf Störung. Eine Kamera, deren Sicherheit kurz unter die Schwelle fällt, würde damit laufend Störungen auslösen (siehe Abweichung 1).
- `LayoutRuleEngine` löst beim Übergang unbekannt → belegt nichts aus. Nach einem Aussetzer der Kamera entfällt also eine Regel „Block belegt“. Das bleibt so.
- `calibration.ts` misst Zeiten zwischen zwei Blöcken. Mit 0,3 bis 1 s Bildverzögerung wären die Werte falsch.
- Worker aus TypeScript starten nur über eine JavaScript-Startdatei mit `tsx/esm/api`; geprüft unter Node 22.22 und vitest. Absturz und voller Speicher (`resourceLimits`) beenden nur den Worker.

## Entwurf

### Broker und Zugänge
- Einstellung in der Oberfläche (Verwaltung → MQTT-Zugänge): **aus** (Vorgabe), **nur dieser Rechner** (127.0.0.1), **Heimnetz** (0.0.0.0, Absender nur aus privaten Netzen). Port 1883, einstellbar 1024–65535.
- Fremder Broker: `OPENSTELLWERK_MQTT_URL`, `_USER`, `_PASSWORD`. Ist die URL gesetzt, startet kein eigener Broker, die Seite zeigt nur die Verbindung.
- Zugang = Name (`[a-z0-9_-]{1,32}`), Art und Zufallspasswort (144 Bit, einmal sichtbar, gespeichert als SHA-256 in `mqtt.json`, Modus 600). Zugänge sind **nicht** Teil der Datensicherung.
- Einzige Art ist vorerst `vision`. Rechte unter `openstellwerk/vision/<name>/`: schreiben `status`, `report`; lesen `config`, `drive`, `assign`, `error`. Weitere Arten sind eine Zeile in `ACCESS`.
- Verbotenes Thema: Meldung verwerfen, Verbindung halten, auf der Seite und höchstens einmal je Stunde im Verlauf nennen. (Aedes trennt sonst, das Gerät hinge in einer Schleife.)
- Jede Sitzung beginnt leer. `report` wird nie gespeichert (retain wird entfernt).
- Grenzen: 64 kB Nutzdaten je Meldung eines Geräts, 256 kB für den Server, 50 Verbindungen, 50 Abos, Worker-Speicher 64 MB (auch mit `NODE_OPTIONS=--max-old-space-size` des Pi-Dienstes). Eine Abmeldung (`online: false`) zählt im Broker und im Server nicht gegen die Grenze je Sekunde, nur ihre Wiederholung. Verwirft der Server selbst etwas, sind die Zonen der Quelle unbekannt. Anlegen, neues Passwort und Löschen gelten erst, wenn sie gespeichert sind. Nach Absturz Neustart nach 1, 2, 4, dann 5 s.

### Themen und Nachrichten
| Thema | Schreibt | retained | QoS |
| --- | --- | --- | --- |
| `status` | Kamera-Software, Last Will | ja | 1 |
| `report` | Kamera-Software | nein | 0 |
| `config` | Server | ja | 1 |
| `drive`, `assign` | Server | nein | 1 |
| `error` | Server | nein | 0 |

```jsonc
// status
{ "type": "status", "online": true, "version": 1, "software": "kamera-melder 0.1.0", "session": "k3f9x2", "cameras": ["a1b2c3d4"] }
// config
{ "type": "config", "version": 1, "revision": 7, "zones": [{ "id": "gleis1", "name": "Gleis 1", "cameraId": "a1b2c3d4", "mode": "occupancy", "polygon": [[0.12, 0.08], [0.41, 0.08], [0.41, 0.11]] }],
  "locos": [{ "address": 23, "name": "BR 218" }], "reportMs": 500, "timeoutMs": 3000, "maxAgeMs": 2000 }
// drive
{ "type": "drive", "locos": [{ "address": 23, "speed": 40, "forward": true }] }
// assign
{ "type": "assign", "address": 23, "zones": ["gleis1"] }
// report
{ "type": "report", "session": "k3f9x2", "seq": 1841, "uptimeMs": 1840500, "revision": 7,
  "cameras": [{ "id": "a1b2c3d4", "ok": true, "ageMs": 420 }],
  "zones": [{ "id": "gleis1", "state": "occupied", "confidence": 0.97, "basis": "seen", "locos": [{ "address": 23, "direction": "forward", "confidence": 0.91 }] }] }
// error
{ "type": "error", "seq": 1841, "code": "stale_revision", "message": "…" }
```
Freiwillig im `report`, für eine spätere Anzeige fahrender Züge im 3D-Plan: `"vehicles": [{ "track": 12, "cameraId": "a1b2c3d4", "address": 23, "position": [0.27, 0.09], "heading": 90, "confidence": 0.88 }]`. `track` ist die Nummer der Verfolgung, `address` fehlt bei unbekannter Lok, `position` die Mitte als Anteil des Bildes, `heading` die Richtung im Bild in Grad (0 = rechts, im Uhrzeigersinn). Der Server prüft und nutzt das Feld noch nicht; ein fehlerhaftes `vehicles` macht den Report nicht ungültig und beeinflusst nie eine Zone.

Fehlercodes: `bad_message`, `unsupported_version`, `stale_revision`, `unknown_zone`, `unknown_loco`, `late_report`, `camera_taken`; je Quelle und Code höchstens einmal je Sekunde.

### Auswertung je Zone
| Meldung | Wirkung |
| --- | --- |
| `occupied` | sofort belegt, bei jeder Sicherheit und jeder `basis` |
| `free`, Sicherheit ≥ 0,9, `basis: seen` | frei, wenn 1 s ununterbrochen so gemeldet; bis dahin bleibt der alte Zustand |
| `unknown`, `free` < 0,9 oder nicht `seen` | unbekannt, wenn 1 s ununterbrochen so gemeldet; bis dahin bleibt der alte Zustand |
| Zone fehlt im Report, Kamera `ok: false`, `ageMs` > 2000 | sofort unbekannt |
| kein Nachweis der Pünktlichkeit (siehe unten) | `occupied` sofort belegt, alles andere sofort unbekannt, nie frei |
| Last Will | alle Zonen der Quelle unbekannt; die bisherige `revision` gilt nicht mehr, frei erst nach neuem `status` und Report auf eine danach vergebene |
| 3 s kein gültiger Report, neue `session`, Verbindung zum Broker 3 s weg | alle Zonen der Quelle unbekannt |
| Zone neu oder geändert | diese Zone sofort unbekannt |
| Lokadresse mit Sicherheit ≥ 0,8 und in der Lokliste | übernommen; sonst belegt ohne Adresse |

- Verworfen wird ein Report bei falscher `session`, nicht steigender `seq`, falscher `revision`, gespeicherter Zustellung (retain) oder mehr als 2 s Verspätung.
- `revision`: gilt je Quelle, wird von `VisionEval` vergeben, steigt streng und wird nie wiederverwendet, auch nicht nach einem Neustart des Servers. Neu vergeben wird sie bei neuer `session`, geänderten Zonen oder Lokliste, neuem `status` nach einem Last Will, nach dem Verbinden mit dem Broker und für einen neuen Nachweis. Die Software nennt im Report die `revision` der zuletzt empfangenen `config`.
- Lässt sich die Reservierung der `revision` nicht speichern, geht keine `config` hinaus; die Zonen sind unbekannt, nächster Versuch nach 5 s.
- Nachweis der Pünktlichkeit: Kommt ein Report mit `revision` N zur Zeit T und ging N zur Zeit P hinaus, ist er höchstens T − P alt. Frei gibt es erst, wenn T − P ≤ 2 s einmal gelungen ist. Nach 3 s ohne gültigen Report oder Last Will braucht es einen neuen. Gelingt er nicht, folgt nach 5, 10, 20, dann alle 30 s eine neue `revision`, solange die Software meldet; wer schweigt, bekommt sie erst mit dem nächsten Report.
- Verspätung: `now − uptimeMs` gegen `P − uptimeMs` des Nachweises, also eher zu groß als zu klein gerechnet. Der Bezug darf je Sekunde um 0,1 ms steigen (Gangunterschied der Uhren) und sinkt auf jeden kleineren Wert von `now − uptimeMs`.
- `uptimeMs` kommt von einer stetigen Uhr, nie von der Wanduhr. Die Software trägt `revision` und `uptimeMs` beim Erstellen des Reports ein, nicht beim Absenden.
- Ein erkannt verspäteter Report wird ganz verworfen, auch mit `occupied`: Entsteht ein Rückstand über 2 s erst im Betrieb, wird die Zone unbekannt; besteht er ab Sitzungsbeginn, gilt `occupied` als belegt. Beides ist sicher.
- Die Folge für „frei“ verlangt 1 s Abstand bei Ankunft, `uptimeMs` und Bildzeit (`uptimeMs − ageMs`). Jeder verworfene Report, eine Lücke in `seq` (sie steigt je gesendetem Report um genau 1) und ein kleineres `uptimeMs` lassen sie neu beginnen. Eine schon freie Zone bleibt bei einer Lücke frei, höchstens aber 3 s nach dem letzten Bild, das zählte.
- Für „frei“ zählen nur Bilder, die jünger sind als das jüngste Bild dieser Kamera, das die Zone nicht frei zeigte, und nach einer Unterbrechung nur solche, die nach dem letzten Report davor entstanden sein müssen. Unterbrechung ist auch: der erste Report mit einer neuen `revision`, jeder Report ohne Nachweis, die Übernahme einer Kamera und für eine Zone ein Report, der sie nicht oder ohne brauchbares Bild nennt. So beruht „frei“ nach neuer Sitzung und neuem Nachweis nur auf Bildern von danach, ohne Uhren zweier Sitzungen zu vergleichen; es kostet etwa ein Bildalter (bis zum ersten „frei“ 1,5 bis 2,6 s bei Bildern bis 900 ms). Ältere werden übergangen und ändern gar nichts, auch keine laufende Frist; sie lassen die Folge nicht neu beginnen, sonst würde bei schwankendem Bildalter (300 bis 900 ms) nie etwas frei.
- Die Zeitgrenzen gelten bei jeder Abfrage des Zustands, nicht erst im Takt. Eine Zone, die unbekannt wurde, bleibt es, bis eine Zustandsmeldung damit hinausging.
- Texte der Software gehen nicht ungeprüft hinaus: `reason` nur `no_image`, `dark`, `moved`, sonst „unbekannter Grund“; `software` höchstens 60 druckbare Zeichen ohne `://`; IDs nur aus Buchstaben, Ziffern, `_` und `-`.
- Der Abstand der Reports ist 500 ms: Bei 1 s machte schon ein einzelner unsicherer Report die Zone unbekannt.
- Modus `identity`: Die Zone liefert nur Lokadressen, und nur solange der Block durch andere Melder belegt ist. Sie macht einen Block weder belegt noch frei; ein Block nur mit solchen Zonen bleibt unbekannt.
- Eine Kamera gehört einer Quelle. Meldet eine zweite sie, bekommt sie `camera_taken`, bis die erste 3 s geschwiegen hat, auch wenn deren Zugang gelöscht wurde. `assign` bekommt nur, wer die Kamera hält und gerade gültig meldet.
- Zugstandort allein aus Kamerazonen: nur bestätigte Adressen (`sure` an der Lok) und nur, wenn genau ein Block sie nennt. Bestätigt ist sie mit einem gültigen Report, der auf allen drei Uhren (Ankunft, `uptimeMs`, Bild) mindestens 2 s nach dem ersten einer ununterbrochenen Folge liegt. Regeln nutzen jede gemeldete Adresse. Ein von Hand gesetzter gilt 5 s gegen Kameras. LocoNet und CAN wie in 0.15.0, sie gehen vor.
- Fahrautomat: Er fährt nur an, wenn alle Blöcke der Fahrstraße melden. Nach Auflösung der Fahrstraße überwacht er bis zum Halt den Zielblock. Ein Folgeauftrag übernimmt die rollende Lok mit der Restzeit bis zum Halt.
- Während einer Messreihe und solange der Fahrautomat einen Auftrag hat, sind Gleisbild und Zonen gesperrt, auch beim Wiederherstellen. Betrifft eine Wiederherstellung Gleisbild, Zonen oder Regeln, ruhen die Regeln so lange; danach gilt der letzte Stand als Ausgangslage.

### Abweichungen vom Konzept (freigegeben am 28.12.2026)
1. **Unsicheres wird erst nach 1 s unbekannt**, nicht sofort. Grund: Die Sicherung setzt jede gestellte Fahrstraße beim ersten „unbekannt“ auf Störung. Harte Ausfälle (kein Bild, altes Bild, Schweigen) wirken weiter sofort. Kosten: Ein „frei“ kann 1 s länger gelten.
2. **Aus / dieser Rechner / Heimnetz in der Oberfläche** statt `OPENSTELLWERK_MQTT_HOST` und `_PORT`. Auf dem Pi müsste man sonst per SSH eine Datei ändern, um die Kamera-Software vom Mac aus zu testen.
3. **Lok einmessen nicht mit Kamerablöcken:** Der Server lehnt sie mit Begründung ab.
4. **Zonen ändern nur ohne angeforderte Fahrstraße**, wie beim Gleisbild.

## Global Constraints
- Texte der Oberfläche deutsch, Du-Form. Neue Routen nur für Admins (Vorgabe in `roles.ts`, nichts eintragen).
- Alte `layout.json` und Sicherungen bleiben ladbar; ohne Broker verhält sich der Server wie 0.15.0 und lädt Aedes nicht.
- Im Zweifel unbekannt, nie frei. Kein Fehler in Broker oder Kamera hält Sicherung, Fahrbefehle oder Nothalt auf.
- `station.notify()` nur bei geändertem Zonenzustand, nicht je Report.
- Alle Ansichten in Glas und Pult, Tag und Nacht, 390 und 1280 px; Kontrast ≥ 4,5:1.
- Tests nie mit `apps/server/data`; `npm ci` nie im Arbeitsordner. Push, Release und Rollout nur auf ausdrücklichen Wunsch.

## Review Focus
1. Reports stauen sich 5 s und kommen auf einmal: keiner davon macht etwas frei (Task 5).
2. Ein Block mit R-BUS-Melder und Kamerazone, die Kamera fällt aus: Block unbekannt, nicht frei (Task 4).
3. Zone im Gleisbild verwendet, dann gelöscht: Löschen wird mit Namen der Felder abgelehnt (Task 6).
4. Broker-Worker stürzt in Schleife ab: Server bleibt bedienbar, keine Flut im Verlauf (Task 1).
5. Zwei Kameras sehen dieselbe Lok in verschiedenen Blöcken: Zugstandort springt nicht hin und her (Task 8).

---

**Reihenfolge:** Task 9 zuerst (schließt eine Lücke, die schon heute besteht), dann 1 bis 8 und 10 bis 12.

## Teil 1: Broker

### Task 1: Broker im Worker mit Rechten je Zugang
Der Kern steht (`mqtt-broker.ts`, 27 Tests): Anmeldung, leere Sitzungen, getrennte Kennungen, Grenzen, sofortiges Trennen. Hier wandert er in den Worker.

**Files:** Modify `apps/server/src/mqtt-broker.ts`, `mqtt-broker.test.ts`. Create `mqtt-worker.ts`, `mqtt-worker-boot.mjs`, `mqtt-access.ts`.

**Interfaces — Produces:**
- `mqtt-access.ts`: `type AccessKind = "vision"`; `ACCESS: Record<AccessKind, { write: string[]; read: string[] }>`; `mayWrite(kind, name, topic): boolean`; `maySubscribe(kind, name, filter): boolean` (nur die genauen Themen und `openstellwerk/vision/<name>/#`; Verteilung prüft `authorizeForward` gegen `read`).
- `MqttBroker`: `configure({ mode?: "off" | "local" | "lan"; port? })`, `add(name, kind)`, `renew(name)`, `remove(name)`, `view()`, `ready`, `close()`; neu `endpoint(): { port: number; username: string; password: string } | undefined` (interner Zugang, je Start neu gewürfelt, darf alles unter `openstellwerk/`) und `onUp(cb)`.
- Worker-Nachrichten: hin `{ type: "accounts", list }`, `{ type: "kick", name }`; zurück `{ type: "listening" }`, `{ type: "failed", code }`, `{ type: "seen", … }` (gebündelt, höchstens alle 500 ms).

- [ ] **Step 1:** Tests: `mayWrite("vision","decke","openstellwerk/vision/decke/report")` ist wahr; `…/config`, `openstellwerk/vision/tunnel/report`, `decke/report`, `$SYS/x` sind falsch. Ein Gerät, das `…/config` schreibt, bleibt verbunden, die gespeicherte `config` des Servers bleibt unverändert. `report` mit retain kommt bei später Verbundenen nicht an. `mode: "local"` bindet 127.0.0.1.
- [ ] **Step 2:** Test: Worker beenden (`terminate` über eine Testnaht `crashForTest()`): `view().running` wird falsch, nach 1 s wieder wahr, Zugänge gelten weiter; bei fünf Abstürzen hintereinander genau ein Eintrag im Verlauf.
- [ ] **Step 3:** `npx vitest run apps/server/src/mqtt-broker.test.ts`, Expected: FAIL in den neuen Tests.
- [ ] **Step 4:** Umsetzen. `mqtt-worker-boot.mjs`: `import { register } from "tsx/esm/api"; register(); await import("./mqtt-worker.ts");`. Start mit `resourceLimits: { maxOldGenerationSizeMb: 64 }`.
- [ ] **Step 5:** Tests erneut, Expected: PASS. Commit „MQTT-Broker im eigenen Worker“.

### Task 2: Client, Einbau in den Server, Mindestversion
**Files:** Create `apps/server/src/mqtt-link.ts`, `mqtt-link.test.ts`. Modify `main.ts` (Aufbau, `shutdown`), `apps/server/package.json` (`mqtt` wird Abhängigkeit), `package.json` (`engines.node` = `>=22.19.0`), `deploy/install-raspberry-pi.sh` Zeile 49.

**Interfaces — Produces:** `class MqttLink { connected: boolean; publish(topic, value: object, o?: { retain?: boolean; qos?: 0 | 1 }): void; onMessage(cb: (topic: string, payload: Buffer, retained: boolean) => void): void; onChange(cb: (connected: boolean) => void): void; close(): Promise<void> }`, gebaut aus `{ endpoint } | { url, username, password }`.

- [ ] **Step 1:** Tests: verbindet sich mit dem eigenen Broker, abonniert `openstellwerk/vision/+/status` und `/report`; Broker weg und wieder da → `onChange(false)`, `onChange(true)` ohne Neustart; `publish` ohne Verbindung verwirft still; ungültige URL → Meldung, kein Absturz. `server-process.test.ts`: Server startet ohne `mqtt.json` und ohne offenen Port 1883.
- [ ] **Step 2:** FAIL ansehen, umsetzen, PASS.
- [ ] **Step 3:** Skript prüft Haupt- und Nebenversion: 22.18.0 wird abgelehnt (eigenes Node wird geladen), 22.19.0 und 24.0.0 werden übernommen. Mit drei gestellten `node`-Ersatzprogrammen prüfen.
- [ ] **Step 4:** Commit „MQTT-Client und Mindestversion Node 22.19“.

### Task 3: Seite „MQTT-Zugänge“
**Files:** Create `apps/web/src/mqtt.tsx`. Modify `admin.tsx` (Seite `mqtt` in „Verbindung“, in `always`), `admin.test.ts`, `README.md`.

- [ ] **Step 1:** Test: `adminPages` enthält `mqtt` immer, auch ohne Zentrale.
- [ ] **Step 2:** Seite: Schalter aus / dieser Rechner / Heimnetz, Port, Fehlertext; Adresse zum Eintragen am Gerät; Liste mit verbunden seit, letzte Meldung, verworfenes Thema; „Neuer Zugang“ zeigt das Passwort einmal mit „Kopieren“ und dem Satz „Danach lässt es sich nicht mehr anzeigen.“; neues Passwort und Löschen mit Rückfrage. Abfrage alle 3 s, nur solange die Seite offen ist. Hinweis bei Heimnetz: unverschlüsselt, Passwort nirgends sonst verwenden, Port nie ins Internet.
- [ ] **Step 3:** Browserprüfung laut Global Constraints. Commit „Verwaltung der MQTT-Zugänge“.

## Teil 2: Kamera als Melder

### Task 4: Meldertyp „camera“ im Gleisbild
**Files:** Modify `packages/z21-protocol/src/layout.ts`, `layout.test.ts`.

**Interfaces — Produces:**
- `FeedbackRef |= { bus: "camera"; zone: string }`
- `interface CameraZoneState { id: string; mode: "occupancy" | "identity"; occupied?: boolean; locos: { address: number; direction: "forward" | "backward" | "unknown" }[] }`
- `LayoutLiveState.cameraZones?: CameraZoneState[]`
- `blockHasCamera(layout, block): boolean`

- [ ] **Step 1:** Tests: `blockOccupied` für Zone belegt → `true`; frei → `false`; `occupied` fehlt, Zone fehlt oder `cameraZones` fehlt → `undefined`; R-BUS frei + Kamera unbekannt → `undefined`; R-BUS belegt + Kamera unbekannt → `true`; R-BUS frei + `identity` belegt → `false`; nur `identity` → `undefined`. `validateLayout` nimmt `zone: "gleis1"` an, lehnt `"a b"` und 25 Zeichen ab.
- [ ] **Step 2:** FAIL, umsetzen, PASS. Commit „Kamerazone als Melder im Gleisbild“.

### Task 5: Auswertung als reine Zustandsmaschine
**Files:** Create `apps/server/src/vision-eval.ts`, `vision-eval.test.ts`. Ohne MQTT, ohne Uhr: Zeit kommt als Parameter.

**Interfaces — Produces:** `class VisionEval { constructor(revision: number, limits?); setConfig(zones: Zone[], locos: Set<number>): void; renew(): void; takeConfigs(now: number): { source: string; revision: number }[]; status(source: string, raw: unknown, now: number): VisionError[]; report(source: string, raw: unknown, retained: boolean, now: number): VisionError[]; gone(source: string): void; tick(now: number): void; zones(): CameraZoneState[]; sources(now): SourceView[] }`, `interface VisionError { code: …; seq?: number; message: string }`.

- [ ] **Step 1:** Je Zeile der Tabelle „Auswertung je Zone“ ein Test mit den genauen Grenzen (0,9 / 0,8 / 1000 ms / 2000 ms / 3000 ms, jeweils knapp darunter und darüber). Dazu: belegt–frei–belegt im Wechsel von 300 ms bleibt belegt; `seq` gleich oder kleiner → verworfen; alte `revision` → `stale_revision`, Zustand unverändert; gespeicherter Report → keine Wirkung; fünf gestaute Reports mit `free` nach 5 s Pause → bleibt unbekannt und `late_report`; 12 h Betrieb mit Uhr +50 ppm → kein `late_report`; Report mit unsinnigem `vehicles` (Text, 10 000 Einträge) wirkt genauso wie ohne; zweite Quelle für dieselbe Kamera → `camera_taken`, nach 3 s Schweigen der ersten übernimmt sie.
- [ ] **Step 2:** Test mit unbrauchbaren Eingaben (`null`, Zahl, `NaN`-Text, 10 000 Zonen, `address: 0`, `confidence: 2`): `bad_message`, nie eine Ausnahme, nie ein Zustand „frei“.
- [ ] **Step 3:** FAIL, umsetzen, PASS. Commit „Auswertung der Kamerameldungen“.

### Task 6: Zonen speichern
**Files:** Create `apps/server/src/zones.ts`, `zones.test.ts`. Modify `backup.ts`, `backup.test.ts`, `apps/web/src/backup.tsx`.

**Interfaces — Produces:** `interface Zone { id: string; name: string; cameraId: string; mode: "occupancy" | "identity"; polygon: [number, number][] }`; `ZoneStore { list(); revision; save(z); remove(id); replaceAll(raw); static parse(raw); onSaved(cb) }`, Datei `zones.json`; Routen `GET/POST /api/zones`, `PUT/DELETE /api/zones/:id`; Sicherungsteil `zones`.

- [ ] **Step 1:** Tests: 3 bis 20 Punkte, je 0 bis 1; sich selbst kreuzendes Vieleck abgelehnt; höchstens 100 Zonen; ID `[A-Za-z0-9_-]{1,24}`; unbekannte Kamera abgelehnt; Löschen einer im Gleisbild verwendeten Zone → 409 mit Feldnamen; Ändern bei angeforderter Fahrstraße → 409; `revision` steigt bei jeder Änderung und nach Neustart weiter. Kamera löschen, an der Zonen hängen → 409.
- [ ] **Step 2:** Sicherung: Zonen kommen zurück; Zone mit fehlender Kamera wird vor jeder Änderung abgelehnt.
- [ ] **Step 3:** FAIL, umsetzen, PASS. Commit „Kamerazonen speichern und sichern“.

### Task 7: Dienst und Prüfprogramm
**Files:** Create `apps/server/src/vision.ts`, `vision.test.ts`, `vision-simulator.ts`. Modify `main.ts`, `package.json` (`dev:vision`), `apps/web/src/api.ts`.

**Interfaces — Consumes:** `MqttLink` (Task 2), `VisionEval` (5), `ZoneStore` (6). **Produces:** `VisionService { view(): { cameraZones: CameraZoneState[]; visionSources: SourceView[] }; assign(address: number, blockId: string): void; close() }`, eingehängt über `station.addExtra`.

- [ ] **Step 1:** Tests mit echtem Broker: `config` ist nach dem Verbinden gespeichert da und wird bei geänderten Zonen oder Lokliste mit neuer `revision` erneut gesendet, auch nach Neustart des Brokers; `drive` enthält nach jeder `config` alle Loks, danach nur Änderungen, höchstens fünf Sendungen je Sekunde mit dem letzten Stand; Report → `notify` nur bei geändertem Zustand (100 gleiche Reports → 0 Aufrufe); Trennen der Z21 lässt Zonen stehen; Broker weg → nach 3 s alles unbekannt; Ausfall und Rückkehr je ein Eintrag im Verlauf (Art `kamera`).
- [ ] **Step 2:** `vision-simulator.ts` als Klasse für Tests und als Programm: `npm run dev:vision -- --user decke --password … [--zone gleis1=occupied:23]`, Tasten zum Umschalten, `--hang`, `--late 5000`.
- [ ] **Step 3:** FAIL, umsetzen, PASS. Commit „Kameramelder über MQTT“.

### Task 8: Lokadressen, Zugstandort, Zuordnung, Einmessen
**Files:** Modify `layout-rules.ts` (`locosInBlock`), `timetable.ts` (`detect`), `trains.ts` (Rückruf nach `setLocation`), `calibration.ts`, `main.ts` und deren Tests.

- [ ] **Step 1:** Tests: `locosInBlock` nennt die Lok einer belegten Zone; `identity` nur, wenn `blockOccupied` wahr ist. `detect`: Lok fährt über eine Zonengrenze, während beide Zonen belegt sind → Standort wechselt genau einmal; meldet die Kamera dieselbe Lok zugleich in zwei Blöcken → Standort bleibt. Standort von Hand → `assign` mit allen Zonen des Blocks, bei „kein Standort“ oder Block ohne Zone nichts; erkannte und mitgeführte Standorte lösen kein `assign` aus. Einmessen mit Kamerablock → 400 „… eine Kamera meldet dafür zu ungenau“.
- [ ] **Step 2:** FAIL, umsetzen, PASS. Commit „Loks aus Kamerazonen in Regeln und Fahrplan“.

### Task 9: Fahrautomat hält bei unbekanntem Block
**Files:** Modify `packages/interlocking/src/interlocking.ts` (`routeBlocks(routeId): string[]`), `layout.ts`, `auto-drive.ts`, `auto-drive.test.ts`, `README.md`.

- [ ] **Step 1:** Tests: Zielblock wird während „driving“ unbekannt → Fahrstufe 0, `gaveUp` mit „Block „B“ meldet nichts mehr“; ebenso ein Zwischenblock und während „braking“; Startblock ohne Melder ändert nichts; von Hand gefahrene Lok unberührt; Zielfahrt fährt danach nicht von selbst weiter.
- [ ] **Step 2:** FAIL, umsetzen, PASS. Commit „Fahrautomat hält an, wenn ein Block nichts mehr meldet“.

Diese Aufgabe hilft auch ohne Kamera und lässt sich einzeln ausliefern.

## Teil 3: Oberfläche und Abschluss

### Task 10: Züge im Gleisbild
Zeigt im belegten Block, welcher Zug dort steht. Geht auch ohne Kamera, soweit der Standort bekannt ist. Reine Anzeige.

**Files:** Create `apps/web/src/train-marks.ts`, `train-marks.test.ts`. Modify `apps/web/src/layout.tsx`, `styles.css`, `README.md`.

**Interfaces — Produces:** `interface TrainMark { trainId: string; name: string; blockId: string; x: number; y: number; uncertain: boolean; heading?: "forward" | "backward" }`; `trainMarks(layout: Layout, live: LayoutLiveState & { timetable?: { trains: Train[] }; locos: LocoInfo[] }): TrainMark[]`. `x`, `y` in Rasterfeldern: das mittlere Gleisfeld des Blocks in der Reihenfolge von `tileIds`.

- [ ] **Step 1:** Tests: Zug mit Standort → eine Marke in der Mitte seines Blocks; `uncertain` wird durchgereicht; Block fehlt oder hat keine Felder → keine Marke; zwei Züge im selben Block → zwei Marken, die sich nicht überdecken; Zug ohne Standort → keine; Block sicher frei (`blockOccupied === false`) → Marke gilt als unsicher; Richtung nur, wenn die Lok bekannt ist und fährt.
- [ ] **Step 2:** Anzeige als Schild mit Zugnummer oder Name (höchstens 12 Zeichen, voller Name als Titel) in Bedienen → Gleisbild, „Fahren + Stellwerk“ und auf der Anzeige `/#/anzeige`, nicht im Editor. Unsicher: gestrichelter Rand und „?“. Das Schild nimmt keine Klicks an, darunterliegende Weichen bleiben bedienbar. Wechsel des Blocks gleitet 300 ms, bei `prefers-reduced-motion` ohne Bewegung.
- [ ] **Step 3:** Browserprüfung laut Global Constraints mit beiden Beispielen des Demo-Modus. Commit „Züge im Gleisbild“.

### Task 11: Zonen-Editor und Meldertyp
**Files:** Create `apps/web/src/zones.tsx`, `zone-shape.ts`, `zone-shape.test.ts`. Modify `admin.tsx` (Seite „Kamerazonen“ in „Anlage“), `layout.tsx` (Meldertyp „Kamera“ mit Auswahl der Zone), `monitors.tsx` (Zustand der Quellen und Zonen).

**Interfaces — Produces:** `toRelative(point, rect)`, `hitPoint(points, p, radius)`, `crosses(polygon)`.

- [ ] **Step 1:** Tests für die drei Funktionen, auch bei Bild mit Rand (object-fit) und Punkten außerhalb (auf 0 bis 1 begrenzt).
- [ ] **Step 2:** Editor: Standbild über `/api/camera/:id/feed` einmal holen und einfrieren, „Neues Bild“; Punkte tippen, ziehen, löschen, auch per Tastatur; Zonen farbig nach belegt / frei / unbekannt **und** beschriftet; Modus mit einem Satz Erklärung. Kamera vom Typ „Webseite“: Hinweis statt Editor. Warnung beim Verlassen mit offenen Änderungen (`unsaved.ts`).
- [ ] **Step 3:** Gleisbild: Zone schon an einem anderen Feld → Hinweis, erlaubt. Zone fehlt → „Zone gibt es nicht mehr“.
- [ ] **Step 4:** Browserprüfung laut Global Constraints, dazu Bedienung per Finger auf 390 px. Commit „Zonen-Editor“.

### Task 12: Gesamtprüfung und Anleitung
**Files:** Create `docs/KAMERA-MQTT.md` (Protokoll für die Kamera-Software, Beispiel-ACL für Mosquitto), `apps/server/src/vision-e2e.test.ts`. Modify `README.md`.

- [ ] **Step 1:** Ablauf mit Z21-Simulator und Prüfprogramm: Zone belegt → Fahrstraße abgelehnt; frei → gestellt; Fahrautomat fährt, Kamera verstummt → Lok hält binnen 4 s; Broker-Worker stürzt ab → Nothalt und Fahrbefehle gehen weiter, Zonen unbekannt, danach wieder da; Neustart mit gespeichertem altem Report auf fremdem Broker → unbekannt.
- [ ] **Step 2:** Lasttest auf dem Pi (nach Freigabe): 100 Zonen, 10 Reports je Sekunde, 1 h. Erwartung: Speicher wächst nicht, Fahrbefehle bleiben unter 50 ms.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run build`. Commit „Anleitung Kamera-Rückmeldung“. Danach ein unabhängiger Review des ganzen Zweigs.

## Was offen bleibt
Am echten Aufbau zu klären, für den Bau nicht nötig: Ersetzt die Kamera die geplanten Besetztmelder oder ergänzt sie sie (beides geht je Block); Tunnel mit Kamera, Melder oder nur Logik; echte Verzögerung der Kamera; alle Schwellen. Bis zur Erprobung bleibt die Funktion als Beta gekennzeichnet, ohne automatischen Fahrbetrieb nur mit Kamera.
