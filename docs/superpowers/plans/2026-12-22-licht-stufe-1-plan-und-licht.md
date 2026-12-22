# Licht und Szenen, Stufe 1 (Plan und Licht von Hand) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein eigenes Register „Licht“ mit 3D-Plan der Anlage, in dem man Häuser antippt und ihre Räume über WLED (ESP) oder Z21-Schaltdecoder schaltet und dimmt.

**Architecture:** Ein neues Paket `packages/scenery` enthält Datenmodell, Prüfung und reine Logik für Server und Browser. Im Server hält `LightEngine` den Sollzustand und gibt ihn vollständig an austauschbare `LightDriver` (WLED, Z21), die selbst abgleichen. Der Live-Zustand trägt nur zwei Nummern (`sceneryRev`, `lightRev`); der Browser lädt Plan und Lichter bei Änderung nach. Die 3D-Ansicht (three.js) wird erst beim Öffnen des Registers geladen.

**Tech Stack:** TypeScript, Fastify, React 18, Vite, vitest, neu: `three@0.188.0` und `@types/three` nur in `apps/web`.

**Spec:** `docs/superpowers/specs/2026-12-22-licht-und-szenen-design.md` (Stufe 1). Aussehen und Bedienung: `docs/superpowers/specs/2026-12-22-licht-und-szenen-entwurf/`. Das Weißmodell im Entwurf entfällt.

## Global Constraints
- Nicht in Stufe 1: Szenen, Überblendung, bewohnte Räume, Automatik, Scan. Die Szenenleiste und die Uhr des Entwurfs fehlen noch; dort steht nur „Alles aus“.
- Licht darf Fahren, Stellwerk und Nothalt weder verzögern noch blockieren. Kein `await` auf ein Lichtgerät in einem Fahr- oder Stellwerksweg.
- Der Plan zeigt „an“ nie als sicher, wenn das Gerät nicht erreichbar ist.
- Startseite (alles ohne „Licht“) lädt höchstens 10 kB (unkomprimiert, JS) mehr als vor Task 5.
- Grenzen: 500 Objekte, 1000 Lichter, 16 Geräte, Grundfläche bis 2000 × 2000 cm.
- Maße in cm, Ursprung in der hinteren linken Ecke der Grundfläche, x nach rechts, y nach vorn, z nach oben ab Oberkante. `rot` in Grad im Uhrzeigersinn von oben.
- Texte deutsch und im Stil der App, Fehlermeldungen mit `statusCode` wie in `layout-rules.ts`. Rollen: Standard Admin, Freigaben in `roles.ts`.
- Bibliotheken werden mitgeliefert; zur Laufzeit kein Internet.
- Nie `apps/server/data` benutzen, Testserver mit eigenem `DATA_DIR`. `docs/anlage-neuffen-*` nicht committen. Kein Push, Merge oder Release ohne ausdrücklichen Auftrag.
- In Testlisten steht `…` für den Testkörper; Testname und Kommentar nennen die Erwartung, die er prüfen muss.
- Abweichung vom Konzept: Der Live-Zustand trägt statt aller Lichtzustände nur `lightRev`. Er geht bei jeder Lokbewegung an alle Browser und bliebe sonst bei 1000 Lichtern nicht klein.
- Nach jedem Task: `npm test` und `npm run typecheck` ohne Fehler.

## Review Focus
- ESP nimmt die Verbindung an und antwortet nie: Fahrbefehle bleiben schnell, Räume werden „nicht erreichbar“ (Task 3 und 4).
- Regler am Raum schnell ziehen: höchstens eine Anfrage gleichzeitig, der letzte Wert kommt an (Task 3).
- LED-Bereich länger als die Kette oder ESP mit weniger LEDs ersetzt: verständliche Meldung am Raum, übrige Räume leuchten (Task 3).
- Zwei Personen bearbeiten den Plan, die zweite speichert mit altem Stand: Ablehnung, ihr Entwurf bleibt offen (Task 2 und 7).
- Browser verliert den WebGL-Kontext (Tablet war im Hintergrund): Ansicht kommt wieder oder die Liste erscheint, kein leeres Bild (Task 6).

## Dateien
| Datei | Aufgabe |
|---|---|
| `packages/scenery/src/{types,validate,rooms,index}.ts` | Modell, Prüfung, Räume → Fenster |
| `apps/server/src/scenery.ts` | Plan speichern, `rev`, Routen |
| `apps/server/src/wled-simulator.ts` | simulierter ESP für Tests und Entwicklung |
| `apps/server/src/wled.ts` | HTTP-Client und WLED-Treiber |
| `apps/server/src/lighting.ts` | `LightEngine`, `DeviceStore`, Routen |
| `apps/server/src/z21-lamps.ts` | Z21-Treiber |
| `apps/web/src/light.tsx`, `light-data.ts`, `light-panel.tsx` | Register, Datenabgleich, Raumtafel und Liste |
| `apps/web/src/light3d/{build,looks,view}.ts`, `plan-view.tsx` | 3D-Szene, nur per `React.lazy` geladen |
| `apps/web/src/scenery-edit.ts`, `scenery-editor.tsx` | Editor-Logik (rein) und Oberfläche |
| `apps/web/src/light-devices.tsx` | Geräte einrichten |
| `docs/beispiel-licht.json` | Beispielplan |

---

### Task 1: Paket `scenery`

**Files:** Create `packages/scenery/package.json` (wie `packages/timetable`, Name `@openstellwerk/scenery`), `src/types.ts`, `src/validate.ts`, `src/rooms.ts`, `src/index.ts`. Test: `src/validate.test.ts`, `src/rooms.test.ts`.

**Interfaces – Produces:**
```ts
type Point = [x: number, y: number];
interface Level { id: string; name: string; z: number }
interface Terrain { id: string; levelId: string; points: Point[]; z: number; height: number }
interface Track { id: string; levelId: string; points: Point[]; closed: boolean }
type ObjectKind = "house" | "church" | "hall" | "lampGroup" | "tree" | "platform" | "street";
interface SceneryObject { id: string; levelId: string; kind: ObjectKind; name?: string; x: number; y: number; z: number; rot: number; w: number; d: number; floors?: number; roof?: string; color?: string; points?: Point[] }
type Output = { type: "wled"; deviceId: string; leds: [number, number][] } | { type: "turnout"; address: number; invert?: boolean } | { type: "ext"; address: number; on: number; off: number };
interface Light { id: string; objectId: string; name: string; output?: Output; color?: string; floor?: number; part?: "left" | "right" | "all" }
interface Scenery { rev: number; board: { w: number; d: number }; levels: Level[]; terrain: Terrain[]; tracks: Track[]; objects: SceneryObject[]; lights: Light[] }
const EMPTY_SCENERY: Scenery; // rev 0, 300 × 150, Ebene { id: "oben", name: "Obere Ebene", z: 0 }
function validateScenery(input: unknown): Scenery; // wirft Error mit deutscher Meldung, liefert normalisierte Kopie
interface RoomSlot { floor: number; part: "left" | "right" | "all" }
function roomSlots(floors: number, rooms: Pick<Light, "floor" | "part">[]): RoomSlot[];
function outputKey(o: Output): string | undefined; // "turnout:41", "ext:7", WLED undefined
```
`SceneryObject.z` und `Terrain.z` sind Höhen über der Ebene, `points` (Laternen, Bäume) sind relativ zu `x, y`.

- [ ] **Step 1: Tests für die Prüfung**
```ts
const base = () => ({ ...structuredClone(EMPTY_SCENERY), objects: [{ id: "h1", levelId: "oben", kind: "house", name: "Rathaus", x: 50, y: 40, z: 0, rot: 0, w: 20, d: 13, floors: 3 }], lights: [{ id: "l1", objectId: "h1", name: "Eingang" }] });
it("nimmt einen gültigen Plan an und ändert die Eingabe nicht", () => { const b = base(); expect(validateScenery(b)).toEqual(b); });
it.each([
  ["Grundfläche", (s) => { s.board.w = 2001; }, /Grundfläche/],
  ["doppelte id", (s) => { s.objects.push({ ...s.objects[0] }); }, /doppelt/],
  ["unbekannte Ebene", (s) => { s.objects[0].levelId = "x"; }, /Rathaus.*Ebene/],
  ["Licht ohne Objekt", (s) => { s.lights[0].objectId = "weg"; }, /Eingang.*Objekt/],
  ["Licht an einem Baum", (s) => { s.objects[0].kind = "tree"; }, /Eingang/],
  ["NaN als Maß", (s) => { s.objects[0].w = NaN; }, /Rathaus.*Breite/],
  ["501 Objekte", (s) => { s.objects = Array.from({ length: 501 }, (_, i) => ({ ...s.objects[0], id: "o" + i })); s.lights = []; }, /500/],
  ["LED-Bereich rückwärts", (s) => { s.lights[0].output = { type: "wled", deviceId: "d", leds: [[5, 3]] }; }, /Eingang.*LED/],
  ["Weichenadresse 0", (s) => { s.lights[0].output = { type: "turnout", address: 0 }; }, /Eingang.*Adresse/],
])("lehnt ab: %s", (_n, change, message) => { const b: any = base(); change(b); expect(() => validateScenery(b)).toThrow(message); });
it("lehnt dieselbe LED an zwei Räumen ab", …)      // l1 [[0,4]], l2 [[4,6]], gleiches Gerät → /LED 4.*Eingang/
it("lehnt dieselbe Z21-Adresse an zwei Räumen ab", …) // beide turnout 41 → /41/
it("behält Lichter an unbekannten Geräten", …)      // deviceId ohne Gerät ist gültig, das Gerät steht nicht im Plan
```
Grenzen: Höhen −300..300, Kantenlängen 0,5..500, `floors` 1..8, höchstens 200 Punkte je Zug, Namen höchstens 60 Zeichen, LEDs 0..1199, `turnout` 1..16384, `ext` 1..2044 mit `on`/`off` 0..255, Farben `#rrggbb`. Lichter nur an `house`, `church`, `hall`, `lampGroup`.
- [ ] **Step 2: Tests für die Räume**
```ts
it("verteilt von unten, zwei je Etage", () => expect(roomSlots(2, [{}, {}, {}, {}])).toEqual([{floor:0,part:"left"},{floor:0,part:"right"},{floor:1,part:"left"},{floor:1,part:"right"}]));
it("gibt einem übrigen Raum die ganze Etage", () => expect(roomSlots(2, [{}, {}, {}])[2]).toEqual({ floor: 1, part: "all" }));
it("lässt festgelegte Räume stehen und füllt die Lücken", () => expect(roomSlots(2, [{}, { floor: 0, part: "left" }])).toEqual([{ floor: 0, part: "right" }, { floor: 0, part: "left" }]));
it("teilt bei zu vielen Räumen Fenster, statt Räume zu verlieren", () => expect(roomSlots(1, [{}, {}, {}])[2]).toEqual({ floor: 0, part: "left" }));
```
- [ ] **Step 3:** `npx vitest run packages/scenery` → FAIL (Modul fehlt).
- [ ] **Step 4:** Paket umsetzen, `"@openstellwerk/scenery": "*"` in `apps/server` und `apps/web` eintragen, `npm install`.
- [ ] **Step 5:** `npx vitest run packages/scenery` und `npm run typecheck` → PASS.
- [ ] **Step 6:** Commit „Paket scenery: Plan der Anlage und Prüfung“.

---

### Task 2: Plan speichern, Routen, Datensicherung

**Files:** Create `apps/server/src/scenery.ts`, `scenery.test.ts`. Modify `main.ts` (anlegen nach `box`), `station.ts` (`StationState.sceneryRev?: number`), `roles.ts`, `backup.ts`, `backup.test.ts`, `apps/web/src/{api.ts,backup.tsx}`.

**Interfaces**
- Consumes: Task 1.
- Produces:
```ts
class SceneryStore {
  constructor(file?: string, changed?: () => void);
  get(): Scenery;
  save(input: unknown): Scenery;        // 409 bei input.rev !== get().rev, 400 bei ungültig; rev + 1
  replaceAll(s: Scenery): void;         // Wiederherstellen: rev = bisherige + 1, ohne rev-Vergleich
  onSaved(f: (s: Scenery) => void): void;
  check: (next: Scenery, before: Scenery) => void; // Standard leer; Task 9 lehnt darüber belegte Adressen ab
}
function registerSceneryRoutes(app: FastifyInstance, store: SceneryStore): void; // GET, PUT /api/scenery
```

- [ ] **Step 1: Tests**
```ts
it("zählt rev hoch und meldet die Änderung", …)            // save({...EMPTY, board}) → rev 1, changed einmal
it("lehnt einen veralteten Stand mit 409 ab und behält den neueren", …) // zweimal mit rev 0 speichern → /inzwischen geändert/
it("hebt eine beschädigte scenery.json auf", …)              // JsonFile.damagedFiles enthält "scenery.json", get() ist leer
it("lässt Benutzer lesen, aber nicht speichern", () => { expect(requiredRole("GET", "/api/scenery")).toBe("user"); expect(requiredRole("PUT", "/api/scenery")).toBe("admin"); });
// backup.test.ts
it("sichert und ersetzt den Plan der Anlage", …)             // Teil "scenery"; nach Restore rev größer als vorher
it("ändert nichts, wenn der Plan in der Sicherung ungültig ist", …)
```
- [ ] **Step 2:** `npx vitest run apps/server/src/scenery.test.ts` → FAIL.
- [ ] **Step 3:** Umsetzen. Datei `scenery.json`. Meldung 409: „Der Plan wurde inzwischen geändert. Bitte neu laden; dein Entwurf bleibt so lange offen.“ Sicherungsteil `scenery` als weiteres `extras`, Beschriftung in `backup.tsx`: „Plan der Anlage (Licht)“. `bodyLimit` für PUT 4 MB.
- [ ] **Step 4:** Tests → PASS.
- [ ] **Step 5:** Commit „Plan der Anlage speichern und sichern“.

---

### Task 3: WLED-Simulator und WLED-Treiber

**Files:** Create `apps/server/src/wled-simulator.ts`, `wled.ts`, `wled.test.ts`. Modify `package.json` (Skript `dev:wled`: Simulator auf Port 8090 mit 60 LEDs).

**Interfaces – Produces:**
```ts
class WledSimulator { constructor(o?: { leds?: number; name?: string }); listen(port?: number): Promise<number>; close(): Promise<void>; restart(): void;
  leds: string[];             // "rrggbb" je LED, wie sie leuchtet
  on: boolean; bri: number; requests: number; maxParallel: number;
  hang: boolean; }            // true: nimmt an, antwortet nie
type LightStatus = "none" | "ok" | "offline" | "conflict" | "error";
interface LightTarget { lightId: string; output: Output; on: boolean; rgb: [number, number, number] } // Helligkeit eingerechnet, aus = 0,0,0
interface LightDriver { apply(targets: LightTarget[]): void; status(t: LightTarget): { status: LightStatus; message?: string }; close(): void }
interface Device { id: string; name: string; kind: "wled"; host: string }
interface DeviceView { id: string; name: string; online: boolean; message?: string; ledCount?: number; version?: string }
class WledDriver implements LightDriver { constructor(o: { devices: () => Device[]; changed: () => void; log?: (text: string, ok: boolean) => void; pollMs?: number /* 10000 */; timeoutMs?: number /* 2000 */ });
  views(): DeviceView[]; probe(host: string): Promise<{ name: string; version: string; ledCount: number; mac: string }>; identify(deviceId: string, led: number): Promise<void>; refresh(): void }
function parseHost(v: unknown): string; // Name oder IPv4, optional :Port; sonst 400
```
`apply` bekommt immer alle Ziele des Treibers; der Treiber sendet nur Unterschiede.

Der Simulator bildet die Doku nach: `GET /json/info`, `GET /json/state`, `POST /json/state` mit `on`, `bri`, `transition`, `seg` (`id`, `start`, `stop`, `on`, `bri`, `fx`, `col`, `frz`, `i`). `seg.i` friert ein; Einschalten und `seg.i` in einer Anfrage zeigt nichts; Ausschalten oder geänderte Segment-Eigenschaft beendet die Einzelsteuerung (dann gilt `col[0]`); mehr als 256 Farben je Anfrage → 400; `restart()` setzt auf an, `bri` 128, Orange.

- [ ] **Step 1: Tests** (`until` wartet auf eine Bedingung, `pollMs: 50`)
```ts
it("färbt genau die LEDs des Raums, Ende eingeschlossen", …)       // leds [[1,3]] rot → sim.leds[0..4] = 000000, ff0000 ×3, 000000
it("schaltet erst ein und setzt danach Farben", …)                 // sim.on=false → am Ende leuchten die LEDs, sim.bri === 255
it("löscht LEDs, deren Raum es nicht mehr gibt", …)
it("stellt fremd geänderte LEDs beim Prüfen wieder her", …)
it("sendet nach restart() den ganzen Stand neu", …)
it("teilt mehr als 256 Farbbereiche auf mehrere Anfragen auf", …)  // 300 LEDs, abwechselnde Farben
it("hat bei 100 schnellen Änderungen nie zwei Anfragen offen und endet beim letzten Wert", …) // sim.maxParallel === 1, sim.requests < 50
it("meldet offline nach zwei Fehlversuchen und online nach Wiederkehr, je ein Verlaufseintrag", …)
it("bricht bei einem hängenden Gerät nach timeoutMs ab", …)        // sim.hang, timeoutMs 100
it("meldet LED-Nummern über der Kettenlänge am Raum, die übrigen leuchten", …) // status "error", /nur 10 LEDs/
it("folgt keiner Weiterleitung und liest höchstens 64 kB", …)
it("identify zeigt eine LED weiß und stellt danach den Stand wieder her", …)
it.each(["http://x", "a/b", "a b", "", "x:0", "x:70000", "user@x"])("parseHost lehnt %s ab", …)
```
- [ ] **Step 2:** `npx vitest run apps/server/src/wled.test.ts` → FAIL.
- [ ] **Step 3:** Umsetzen. `fetch` mit `redirect: "manual"` und `AbortSignal.timeout`. Je Gerät eine Schleife: Info und Zustand lesen, bei Bedarf einrichten, dann senden; Änderungen währenddessen setzen nur ein Merkmal „noch einmal“. Einrichten nur, wenn `on`, `bri` 255, genau ein Segment 0..ledCount oder `frz` nicht stimmen: erst `{on:true,bri:255,transition:0,seg:[{id:0,start:0,stop:n,on:true,bri:255,fx:0,col:[[0,0,0]]}, weitere mit stop:0]}`, dann eine eigene Anfrage mit `seg:{id:0,i:[von, bisAusschließlich, "RRGGBB", …]}`. Beim Prüfen alle 10 s den ganzen Stand senden. `identify`: 3 s weiß.
- [ ] **Step 4:** Tests → PASS, dreimal hintereinander.
- [ ] **Step 5:** Commit „WLED ansteuern, mit Simulator“.

---

### Task 4: LightEngine, Geräte, Routen

**Files:** Create `apps/server/src/lighting.ts`, `lighting.test.ts`. Modify `main.ts` (Verdrahtung, `shutdown()` ruft `lighting.close()`), `station.ts` (`StationState.lightRev?: number`), `history.ts` (Art `licht`), `roles.ts`, `backup.ts`, `server-process.test.ts`, `apps/web/src/{api.ts,command.ts,backup.tsx,system.tsx}`.

**Interfaces**
- Consumes: `SceneryStore` (Task 2), Treiber und Typen (Task 3).
- Produces:
```ts
interface LightState { on: boolean; bri: number; color?: string }            // bri 1..100, Vorgabe { on: false, bri: 80 }
interface LightView extends LightState { status: LightStatus; message?: string }
interface LightingView { rev: number; lights: Record<string, LightView>; devices: DeviceView[] } // ohne Adresse der Geräte
class DeviceStore { constructor(file?: string); list(): Device[]; save(d: Partial<Device>): Device; remove(id: string): void; replaceAll(raw: unknown): void; static parse(raw: unknown): Device[] }
class LightEngine {
  constructor(o: { scenery: SceneryStore; drivers: Partial<Record<Output["type"], LightDriver>>; views: () => DeviceView[]; stateFile?: string; changed?: () => void });
  set(ids: string[], patch: Partial<LightState>): void;   // 404 bei unbekannter id, 400 bei ungültigem Wert
  setObject(objectId: string, on: boolean): void;
  allOff(): void;
  apply(): void;                                          // Sollzustand an alle Treiber
  view(): LightingView; readonly rev: number; close(): void;
}
function mixRgb(color: string, bri: number): [number, number, number]; // linear; Kanal > 0 bleibt mindestens 1
```
Routen: Benutzer `GET /api/lighting`, `POST /api/lights/:id`, `POST /api/scenery/objects/:id/lights` `{on}`, `POST /api/lighting/off`. Admin `GET|POST /api/light-devices`, `PUT|DELETE /api/light-devices/:id`, `POST /api/light-devices/test` `{host}`, `POST /api/light-devices/:id/identify` `{led}`.

- [ ] **Step 1: Tests**
```ts
it("schaltet nur das genannte Licht", …)
it("gibt den Treibern immer den ganzen Sollzustand", …)
it("kennzeichnet Räume ohne Anschluss als none und schaltet sie trotzdem", …)
it("kennzeichnet Räume an gelöschten Geräten", …)               // status "error", „Gerät fehlt“
it("merkt sich den Zustand über einen Neustart und gibt ihn aus", …) // zweite Engine, gleiche stateFile → erster apply() enthält an
it("vergisst Zustände gelöschter Lichter", …)
it("lässt beim Schließen das Licht, wie es ist", …)              // close() ruft kein apply mit aus
it("mischt Farbe und Helligkeit", () => { expect(mixRgb("#ffc46b", 100)).toEqual([255,196,107]); expect(mixRgb("#010000", 1)).toEqual([1,0,0]); });
it.each([[{ bri: 0 }], [{ bri: 101 }], [{ bri: "5" }], [{ on: "ja" }], [{ color: "rot" }]])("lehnt %j ab", …)
it("zeigt Benutzern keine Geräteadresse und lässt sie keine Geräte ändern", …)
it("lehnt das 17. Gerät und eine doppelte Adresse ab", …)
// server-process.test.ts: ganzer Server, WledSimulator mit hang = true, ein Raum daran
it("fährt bei hängendem ESP so schnell wie ohne", …)             // 20 POST drive je < 200 ms, während POST /api/lights läuft
it("schaltet Licht ohne verbundene Zentrale", …)
```
- [ ] **Step 2:** Tests → FAIL.
- [ ] **Step 3:** Umsetzen. `lighting.json` = `{ devices }`, `lighting-state.json` mit `delayMs: 2000`, nicht in der Sicherung; Sicherungsteil `lighting`, Beschriftung „Lichtgeräte“. Standardfarbe `#ffc46b`. `set` antwortet sofort, ohne auf Geräte zu warten. `rev` steigt bei jeder Zustands- oder Statusänderung; Meldung über `later()`. Die Benutzerrouten in `isCommand` (`command.ts`) aufnehmen. Verlauf: „ESP „Stadt“ nicht erreichbar“, „ESP „Stadt“ wieder erreichbar“.
- [ ] **Step 4:** Tests und `npm test` → PASS.
- [ ] **Step 5:** Commit „Licht schalten: Sollzustand, Geräte, Schnittstelle“.

---

### Task 5: Register „Licht“ mit Liste und Raumtafel (ohne 3D)

**Files:** Create `apps/web/src/light.tsx`, `light-data.ts`, `light-panel.tsx`, `light-data.test.ts`. Modify `App.tsx`, `route.ts`, `route.test.ts`, `ui-icon.tsx` (Symbol `light`), `styles.css`.

**Interfaces**
- Consumes: `/api/scenery`, `/api/lighting`, `state.sceneryRev`, `state.lightRev`.
- Produces:
```ts
class Newest<T> { constructor(load: () => Promise<T>, got: (v: T) => void); want(rev: number | undefined): void } // lädt nie doppelt, holt nach, wenn rev inzwischen weiter ist
function useLighting(state?: StationState): { scenery?: Scenery; lighting?: LightingView; error?: string };
interface Place { object: SceneryObject; lights: { light: Light; view: LightView }[]; on: number; problem?: string }
function places(s: Scenery, l: LightingView): Place[];  // nur Objekte mit Lichtern, nach Name
function LightPanel(p: { place: Place; run: Run; close: () => void }): JSX.Element;
function LightList(p: { places: Place[]; select: (objectId: string) => void }): JSX.Element;
function LightTab(p: { state?: StationState; run: Run; toAdmin?: (page: string) => void }): JSX.Element;
```

- [ ] **Step 1: Tests:** `Newest` (drei `want` während des Ladens → genau ein weiteres Laden), `places` (Zählung, `problem` bei `offline`, `error`, `conflict`), Route `#/bedienen/light`, `operatePages()` dafür exportieren: ohne Zentrale `["light"]`, Booster `["light"]`, Decoder `["signals","light"]`, sonst „Licht“ am Ende.
- [ ] **Step 2:** `npx vitest run apps/web/src` → FAIL.
- [ ] **Step 3:** Umsetzen. Ohne Zentrale und ohne ausdrückliche Wahl von „Licht“ bleibt der heutige Hinweis stehen, darüber das Register „Licht“. Tafel wie im Entwurf: Name, „x von y an“, „Alles einschalten/ausschalten“, je Raum an/aus und Regler (nur ohne Z21-Anschluss) über `Trailing` mit 100 ms. Statustexte: „nicht angeschlossen“, „nicht erreichbar“, „Adresse belegt“, sonst die Meldung. Ein nicht erreichbarer Raum zeigt „soll an“ statt „an“. Leerer Plan: Hinweis, für Admins Taste „Plan anlegen“.
- [ ] **Step 4:** Tests → PASS. Im Browser mit Testserver und `dev:wled` prüfen: 1180 × 820 und 390 × 780, ohne Zentrale, nur mit Tastatur.
- [ ] **Step 5:** Commit „Register Licht mit Liste und Räumen“.

---

### Task 6: 3D-Ansicht

**Files:** Create `apps/web/src/light3d/build.ts`, `looks.ts`, `view.ts`, `plan-view.tsx`, `build.test.ts`. Modify `apps/web/package.json`, `light.tsx`, `styles.css`.

**Interfaces**
- Consumes: Task 1 (`roomSlots`), Task 5 (`Place`).
- Produces:
```ts
interface Built { root: Group; levels: Map<string, Group>; objects: Map<string, Object3D>; panes: Map<string /* lightId */, Mesh[]>; dispose(): void }
function buildScenery(s: Scenery): Built;               // reine three-Objekte, läuft ohne WebGL
type Look = "mini" | "pult";
class PlanScene { constructor(host: HTMLElement, o: { pick: (objectId?: string) => void; lost: () => void });
  setScenery(s: Scenery): void; setLights(l: LightingView): void; setLook(l: Look): void; setMode(m: "3d" | "top"): void;
  setLevelVisible(id: string, on: boolean): void; select(objectId?: string): void; setDaylight(v: number /* 0 dunkel .. 1 hell */): void;
  groundAt(clientX: number, clientY: number, levelId: string): Point | undefined; objectAt(clientX: number, clientY: number): string | undefined;
  setDragging(on: boolean): void; dispose(): void }
```
`PlanView` (React, Standard-Export) ist der einzige Einstieg und wird mit `React.lazy` geladen.

- [ ] **Step 1: Tests:** für ein Haus mit 5 Räumen und 3 Etagen hat jeder Raum mindestens ein Fenster und kein Fenster gehört zwei Räumen; `rot: 90` dreht im Uhrzeigersinn; Objekt bei `x, y` liegt über der Grundfläche an derselben Stelle; Laternengruppe mit 7 Punkten ergibt 7 Leuchten eines Lichts; unsichtbare Ebene ist nicht antippbar; `dispose()` gibt alle Geometrien frei (Ereignis `dispose` zählen).
- [ ] **Step 2:** `npx vitest run apps/web/src/light3d` → FAIL.
- [ ] **Step 3:** Umsetzen nach dem Entwurf (`entwurf.js`): Farben `mini` und `pult`, Kamera, Antippen mit 7 px Toleranz, „Von oben“ bei hochkantem Bild um 90° gedreht, Zeichnen nur bei Änderung. Bäume und Laternenmasten als `InstancedMesh`, Schattenkarte nur bei Änderung des Plans neu. Tageslicht: laufende Fahrplanuhr (5:30–7:30 heller, 17:30–20:30 dunkler), sonst hell. Nicht erreichbare Räume grau mit Warnzeichen am Haus. Darstellung und Ansicht je Browser merken; Handy (unter 620 px) startet „Von oben“.
- [ ] **Step 4:** Ohne WebGL sowie bei verlorenem Kontext, der nach 3 s nicht zurück ist, erscheint die Liste mit Hinweis. Im Browser mit `WEBGL_lose_context` und mit abgeschaltetem WebGL prüfen.
- [ ] **Step 5:** `npm run build`; Haupt-JS mit dem Stand vor Task 5 vergleichen: höchstens 10 kB größer, `three` in eigener Datei.
- [ ] **Step 6:** Tests → PASS. Bildschirmfotos für Tag, dunkel, von oben, Handy ansehen. Commit „3D-Plan der Anlage“.

---

### Task 7: Editor

**Files:** Create `apps/web/src/scenery-edit.ts`, `scenery-edit.test.ts`, `scenery-editor.tsx`, `docs/beispiel-licht.json`. Modify `admin.tsx` (Gruppe „Licht“ mit Seite `scenery` „Plan bearbeiten“, auch ohne Zentrale), `styles.css`, `apps/server/src/scenery.ts` (`GET /api/scenery/example`, Admin).

**Interfaces**
- Consumes: Task 1, `PlanScene` (Task 6), `/api/light-devices`.
- Produces (alle liefern einen neuen Plan):
```ts
function addObject(s: Scenery, kind: ObjectKind, at: Point, levelId: string): { scenery: Scenery; id: string };
function patchObject(s: Scenery, id: string, p: Partial<SceneryObject>): Scenery;
function moveObject(s: Scenery, id: string, to: Point): Scenery;   // Raster 1 cm, bleibt auf der Grundfläche, z = surfaceAt
function rotateObject(s: Scenery, id: string, by: number): Scenery; // Schritte 15°
function copyObject(s: Scenery, id: string): { scenery: Scenery; id: string }; // Räume mit, Anschlüsse nicht
function removeObject(s: Scenery, id: string): Scenery;            // samt Lichtern
function surfaceAt(s: Scenery, levelId: string, p: Point): number; // höchstes Gelände unter dem Punkt, Höhe über der Ebene, ohne Gelände 0
function setRooms(s: Scenery, objectId: string, rooms: Light[]): Scenery;
class History<T> { constructor(v: T); value: T; push(v: T): void; undo(): void; redo(): void; canUndo: boolean; canRedo: boolean } // 50 Schritte
```

- [ ] **Step 1: Tests** für jede Funktion: Raster und Rand, Haus wandert aufs Gelände und zurück, Drehen über 360° ergibt 0..359, Kopie ohne Anschluss mit neuen ids, Löschen nimmt Lichter mit, `History` begrenzt auf 50 und verwirft Wiederholen nach neuer Änderung. Außerdem: `docs/beispiel-licht.json` besteht `validateScenery`, hat 200 Objekte oder mehr und keine Anschlüsse.
- [ ] **Step 2:** `npx vitest run apps/web/src/scenery-edit.test.ts` → FAIL.
- [ ] **Step 3:** Logik umsetzen, Tests → PASS.
- [ ] **Step 4:** Beispielplan: Anordnung des Entwurfs, Bäume als Einzelobjekte ergänzt.
- [ ] **Step 5:** Oberfläche: Palette links, Plan in der Mitte, Eigenschaften rechts. Ziehen verschiebt nur das gewählte Objekt, sonst dreht sich die Ansicht (`setDragging`). Gelände und Gleise punktweise in „Von oben“ setzen, Doppeltipp oder „Fertig“ beendet. Grundfläche und Ebenen (anlegen, Höhe, löschen nur wenn leer). Räume: Name, Etage/Seite, Farbe, Anschluss (Gerät und LED-Bereiche als „1-3, 7“; Anzeige und Eingabe ab 0 wie in WLED). Z21-Anschlüsse kommen in Task 9. Unter 900 px Breite: Hinweis „Zum Bearbeiten bitte Tablet quer oder Rechner benutzen“.
- [ ] **Step 6:** Speichern mit `useUnsaved` und `PUT /api/scenery`; bei 409 bleibt der Entwurf offen, Auswahl „Neuen Stand laden“ oder „Weiter bearbeiten“. „Beispielplan laden“ nur bei leerem Plan. Tasten: Pfeile 1 cm, R, Entf, Strg+Z, Strg+Umschalt+Z.
- [ ] **Step 7:** Im Browser prüfen, auch mit Touch-Emulation und zwei Fenstern gleichzeitig. Commit „Plan bearbeiten“.

---

### Task 8: Geräte einrichten

**Files:** Create `apps/web/src/light-devices.tsx`. Modify `admin.tsx` (Seite `lightDevices` „Lichtgeräte“), `scenery-editor.tsx` („LED suchen“), `lighting.test.ts`.

**Interfaces – Consumes:** Routen aus Task 4.

- [ ] **Step 1: Test:** `POST /api/light-devices/test` mit Simulator liefert Name, Version und LED-Zahl; mit fremdem Webserver 400 „Dort antwortet kein WLED“; ohne Gegenstelle 400 „nicht erreichbar“ nach höchstens 2,5 s.
- [ ] **Step 2:** `npx vitest run apps/server/src/lighting.test.ts` → FAIL, dann umsetzen → PASS.
- [ ] **Step 3:** Seite: Liste mit Name, Adresse, erreichbar, LED-Zahl, Version; Anlegen mit Prüfen; Löschen nennt die Zahl der betroffenen Räume. „LED suchen“ im Editor neben den LED-Bereichen: eine Nummer eingeben oder mit + und − durchgehen.
- [ ] **Step 4:** Im Browser mit `dev:wled` prüfen. Commit „Lichtgeräte einrichten“.

---

### Task 9: Lampen an der Z21

**Files:** Create `apps/server/src/z21-lamps.ts`, `z21-lamps.test.ts`. Modify `layout.ts`, `layout.test.ts`, `main.ts` (Direktbefehle `/api/turnout/:addr`, `/api/accessory/:addr`), `scenery-editor.tsx`.

**Interfaces**
- Consumes: `LightDriver` (Task 3), `SceneryStore.check` (Task 2), `outputKey` (Task 1).
- Produces:
```ts
// SignalBox
queueLamp(c: LayoutCommand): void;      // nachrangig; neuester Befehl je Adresse; verfällt ohne Verbindung
addresses(): Set<string>;               // "turnout:5", "ext:7" des Gleisbilds, alle Stellungen beider Adressen
class Z21LampDriver implements LightDriver { constructor(box: SignalBox, station: Station) }
function lampAt(s: Scenery, key: string): string | undefined; // „Werkstatt: Halle“
```

- [ ] **Step 1: Tests**
```ts
it("lässt Weichen und Signale vor wartenden Lampen durch", …)      // 5 Lampen, dann setTile → Weiche ist zweiter Befehl
it("hält 250 ms Abstand auch zwischen Lampe und Weiche", …)
it("sendet je Lampe nur den neuesten Wert", …)
it("lässt eine Fahrstraße nicht scheitern, wenn Lampen warten und die Verbindung abbricht", …)
it("sendet unveränderte Lampen nicht noch einmal", …)
it("sendet alles neu nach connected, resync und nach dem Einschalten der Gleisspannung", …)
it("meldet offline ohne Verbindung und holt den Stand nach", …)
it("schaltet eine Lampe nicht, deren Adresse das Gleisbild benutzt", …) // status "conflict"
it("lehnt eine neu eingetragene belegte Adresse mit 400 ab, eine schon vorhandene nicht", …)
it("verweigert Direktbefehle auf Lampenadressen mit 409", …)        // /Werkstatt: Halle.*Licht/
it("lässt Direktbefehle zu, wenn das Gleisbild dieselbe Adresse benutzt", …)
it("setzt invert und die ext-Werte on/off um", …)
```
- [ ] **Step 2:** `npx vitest run apps/server/src/z21-lamps.test.ts apps/server/src/layout.test.ts` → FAIL.
- [ ] **Step 3:** Umsetzen. `drain()` nimmt eine Lampe nur, wenn `pending` leer ist. Editor: Anschlussart „Z21-Schaltdecoder“ und „Z21 DCCext“, Speichern erst mit Haken „An dieser Adresse hängt nur diese Lampe, keine Weiche und kein Signal“; Hinweis, dass der Decoder den Zustand nach kurzem Impuls halten muss.
- [ ] **Step 4:** `npm test` → PASS, besonders `interlocking.test.ts` und `halt.test.ts` unverändert. Commit „Lampen an Z21-Schaltdecodern“.

---

### Task 10: Anleitung und Gesamtprüfung

**Files:** Modify `README.md` (Abschnitt „Licht“ samt `scenery.json`, `lighting.json`, `lighting-state.json`, REST), `site/hilfe.html`, `deploy/` nur falls die Installation es braucht.

- [ ] **Step 1:** README und Hilfe: Einkaufsliste (ESP32, WS2812B, 5-V-Netzteil mit Reserve, gemeinsame Masse), WLED aufspielen, LED-Typ, Farbreihenfolge und Stromgrenze in WLED, feste IP, „beim Einschalten dunkel“, Gerät eintragen, LED suchen, Decoder-Arten an der Z21, nur Kleinspannung.
- [ ] **Step 2:** Alle Grenzfälle unter „Review Focus“ von Hand im Browser gegen `dev:wled` durchspielen, Ergebnis notieren.
- [ ] **Step 3:** Mit dem Beispielplan beim Drehen Bilder je Sekunde messen (Rechner mit 4-fach gedrosselter CPU: mindestens 30). Im Ruhezustand 5 s lang kein Zeichnen.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build` → ohne Fehler. Commit „Anleitung Licht“.

---

### Task 11: Prüfung am echten ESP (braucht Hardware, vor dem Release)

**Files:** Create `docs/wled-messung.md`. Modify `wled.ts`, `wled-simulator.ts` nach Befund.

- [ ] **Step 1:** Mit ESP32 und mindestens 20 LEDs messen und mit WLED-Version festhalten: wirken `bri` und Segment-`bri` auf `seg.i`; Gammakorrektur; wirkt `transition` auf `seg.i`; Anfragen je Sekunde; Verhalten nach Stromausfall; stimmt „Ende ausschließlich“ bei Bereichen.
- [ ] **Step 2:** Abweichungen zuerst im Simulator nachbilden (Test schlägt fehl), dann den Treiber anpassen.
- [ ] **Step 3:** Abnahme: Haus mit fünf Räumen vom Tablet schalten und dimmen, Reaktion unter 0,5 s; ESP aus- und einstecken, Licht binnen 15 s wieder richtig; Beispielplan auf dem Tablet mindestens 30 Bilder je Sekunde.
- [ ] **Step 4:** Commit „WLED am echten Gerät geprüft“. Release nur auf ausdrücklichen Auftrag.
