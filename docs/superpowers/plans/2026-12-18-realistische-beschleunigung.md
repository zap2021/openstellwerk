# Realistische Beschleunigung Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pro Lok ein optionaler Modus, der Beschleunigen und Abbremsen auf die Zielgeschwindigkeit langsam und vorbildgetreu ausführt.

**Architecture:** Neue Klasse `RampController` (`apps/server/src/ramp.ts`) hält je Lok Ziel und gesendete Fahrstufe und führt sie im 250-ms-Takt heran. `Station.drive()` (Regler/REST) geht durch die Rampe, wenn die Lok in der Garage eine Trägheit hat; neues `Station.driveDirect()` (Fahrautomat, Kalibrierung) umgeht sie. Die Trägheit wird in der Garage gespeichert, der Regler zeigt Ziel und Ist.

**Tech Stack:** TypeScript, Fastify, vitest (`npm test`, `npm run typecheck`), React.

**Spec:** `docs/superpowers/specs/2026-12-18-realistische-beschleunigung-design.md`

## Global Constraints
- Standard aus; Trägheitsstufen exakt `"rangier"` (15 s), `"reise"` (40 s), `"gueter"` (70 s) für 0→126.
- Rate bei Fahrstufe `s`: `base * (0.5 + s/126)` Stufen/s mit `base = 126/Sekunden` (Anfahren flach, daher real ca. 1,1 × Nennzeit). Ziel 0 bremst mit doppelter Rate.
- Takt 250 ms. Fahrstufen 0..126, ganzzahlig gesendet, nur bei Änderung.
- Stopp, Notaus, Richtungswechsel, Verbindungsverlust und `driveDirect` heben die Rampe sofort auf.
- Texte der Oberfläche deutsch. Keine Änderung an Decoder-CVs.

## Review Focus
- Ziel ändert sich mitten in der Rampe (Regler ziehen): weiter von der aktuellen Stufe, kein Sprung.
- Aktuelle Geschwindigkeit der Lok unbekannt (noch kein Status): direkt senden, nicht von 0 anrampen.
- Ziel 0 bei Stufe 0 / Richtung wechseln: direkt senden.
- Senden wirft (getrennt) im Takt: Rampe endet ohne Fehler.
- Ungültige Trägheit in `garage.json`/Backup: ignoriert, Lok ohne Rampe.

---

### Task 1: RampController

**Files:**
- Create: `apps/server/src/ramp.ts`
- Test: `apps/server/src/ramp.test.ts`

**Interfaces:**
- Produces:
  - `export type Inertia = "rangier" | "reise" | "gueter"`; `export const INERTIA_SECONDS: Record<Inertia, number>`; `export const isInertia = (v: unknown): v is Inertia`
  - `export interface RampDeps { send(addr: number, speed: number, forward: boolean): void; currentSpeed(addr: number): number | undefined; inertia(addr: number): Inertia | undefined; changed?(): void }`
  - `export class RampController { constructor(deps: RampDeps, tickMs = 250); request(addr: number, target: number, forward: boolean): void; direct(addr: number, speed: number, forward: boolean): void; cancel(addr: number): void; cancelAll(): void; targets(): Record<number, number> }`

- [ ] **Step 1: Tests schreiben** (vitest, `vi.useFakeTimers()`, `send` als Spy, Rate-Konstanten aus dem Plan) mit diesen Namen und Aussagen:
  - `ohne Trägheit sendet request sofort das Ziel` (send einmal `(addr, 80, true)`, `targets()` leer)
  - `reise: von 0 auf 126 dauert etwa 40–48 s, monoton steigend, endet genau auf 126, sendet nie zweimal dieselbe Stufe nacheinander`
  - `anfahren ist anfangs flacher als später` (Stufe nach 2 s < Stufe-Zuwachs der 2 s ab Stufe 100)
  - `abbremsen auf 0 dauert etwa die halbe Zeit des Beschleunigens; Abbremsen auf 40 nutzt die normale Rate`
  - `Zielwechsel mitten in der Rampe setzt von der aktuellen Stufe fort` (nie ein Sprung > 1 Stufe pro Tick bei Rate ≤ base·1,5·0,25 aufgerundet)
  - `unbekannte aktuelle Geschwindigkeit: sendet direkt`
  - `Richtungswechsel hebt die Rampe auf und sendet direkt`
  - `Ziel 0 bei Stufe 0 sendet direkt`
  - `direct und cancel stoppen den Takt, targets() leer, danach kein send mehr`
  - `send wirft: Rampe endet ohne Ausnahme`
  - `changed wird bei Start und Ende der Rampe gerufen`
- [ ] **Step 2:** `npx vitest run apps/server/src/ramp.test.ts` → FAIL (Datei fehlt).
- [ ] **Step 3: Implementieren** in `ramp.ts`. Pro Lok `{ pos: number (Float), sent: number, target, forward, timer }`; ein `setInterval` je laufender Rampe, `unref()`. Startstufe ist `pos` der laufenden Rampe, sonst `currentSpeed(addr)`. `request` ruft `direct`, wenn `inertia(addr)` fehlt, `currentSpeed` unbekannt ist, die Richtung von der laufenden Rampe abweicht oder Ziel und Start gleich sind.
- [ ] **Step 4:** Test erneut → PASS. `npm run typecheck`.
- [ ] **Step 5: Commit** `git add apps/server/src/ramp.ts apps/server/src/ramp.test.ts && git commit -m "Rampensteuerung für realistische Beschleunigung"` (mit Attribution aus dem System-Hinweis).

### Task 2: Trägheit in der Garage

**Files:**
- Modify: `apps/server/src/garage.ts` (GarageLoco, Konstruktor-Laden, `upsert`, `parseGarage`), `apps/server/src/main.ts` (PUT `/api/garage/:addr`), `apps/web/src/api.ts` (GarageLoco)
- Test: `apps/server/src/garage.test.ts`

**Interfaces:**
- Consumes: `Inertia`, `isInertia` aus Task 1.
- Produces: `GarageLoco.inertia?: Inertia`; `upsert(address, { inertia?: Inertia | null })` (`null` löscht); PUT-Body `inertia?: string | null`, ungültiger Wert → 400 über die vorhandene Validierung (`bad request`-Muster aus `validate.ts`/`int`).

- [ ] **Step 1:** Tests in `garage.test.ts`: `speichert und lädt inertia`, `null löscht inertia`, `ungültiger Wert in der Datei wird ignoriert`, `parseGarage verwirft ungültige inertia`.
- [ ] **Step 2:** Tests laufen → FAIL.
- [ ] **Step 3:** Feld ergänzen, im Konstruktor und in `parseGarage` mit `isInertia` filtern, in `upsert` übernehmen; Route und Web-Typ ergänzen.
- [ ] **Step 4:** `npx vitest run apps/server/src/garage.test.ts` → PASS, `npm run typecheck`.
- [ ] **Step 5: Commit** der geänderten Dateien.

### Task 3: Einbau in Station und Server

**Files:**
- Modify: `apps/server/src/station.ts` (`drive`, `driveDirect`, `stopLoco`, `emergencyStop`, `close`-Handler, `snapshot`, `StationState.ramps`), `apps/server/src/main.ts` (Zeilen 231 und 237 auf `driveDirect`), `apps/server/src/garage`-Aufrufer `setGarageEntry` (Rampe der Lok abbrechen, wenn `inertia` geändert)
- Test: `apps/server/src/station.test.ts`

**Interfaces:**
- Consumes: `RampController` (Task 1), `GarageLoco.inertia` (Task 2).
- Produces: `Station.drive(addr, speed, forward)` (über Rampe), `Station.driveDirect(addr, speed, forward)` (cancel + direkt), `StationState.ramps?: Record<number, number>` (Ziel je Adresse, nur laufende Rampen).

- [ ] **Step 1:** Tests mit dem vorhandenen Simulator: `drive ohne Trägheit sendet sofort`, `drive mit Trägheit „rangier“ erreicht das Ziel nicht sofort, snapshot().ramps[addr] ist das Ziel`, `stopLoco und emergencyStop räumen ramps`, `driveDirect hebt eine laufende Rampe auf`, `Verbindung schließen räumt ramps`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `RampController` im Konstruktor mit `send` = bisheriger `client.send(setLocoDrive)`, `currentSpeed` = `this.locos.get(addr)?.speed`, `inertia` = `this.garage.get(addr)?.inertia`, `changed` = `() => this.notify()`. `stopLoco`/`emergencyStop`/`close` rufen `cancel`/`cancelAll`.
- [ ] **Step 4:** `npm test` komplett → PASS, `npm run typecheck`.
- [ ] **Step 5: Commit.**

### Task 4: Oberfläche

**Files:**
- Modify: `apps/web/src/drive.tsx` (`Throttle`, `LocoSettings`), `apps/web/src/api.ts` (`StationState.ramps`), `apps/web/src/styles.css` falls nötig

**Interfaces:**
- Consumes: `GarageLoco.inertia`, `StationState.ramps` (Tasks 2–3), `PUT /api/garage/:addr { inertia }`.

- [ ] **Step 1:** In `LocoSettings` ein Auswahlfeld „Beschleunigung“: „Sofort (Standard)“, „Rangierlok (ca. 15 s)“, „Reisezug (ca. 40 s)“, „Schwerer Güterzug (ca. 70 s)“; speichert per `put(`/api/garage/${addr}`, { inertia: value || null })`.
- [ ] **Step 2:** In `Throttle`: Regler-Wert `local ?? state.ramps?.[addr] ?? loco?.speed`; unter der großen Zahl (Ist) die Zeile „Ziel N“, solange `state.ramps?.[addr] !== undefined`. Stopp-Taste unverändert (`drive(0, forward)` → Server bremst doppelt so schnell; „Notaus“ unverändert).
- [ ] **Step 3:** `npm run typecheck && npm test`.
- [ ] **Step 4: Sichtprüfung** wie in der Notiz zum Browser-Test (Playwright im Scratchpad, `DATA_DIR` im Scratchpad, Port 3011, Demo): Trägheit „Rangierlok“ setzen, Regler auf 100 ziehen, Ist steigt langsam, Ziel 100 sichtbar; Stopp bremst; Richtungswechsel wirkt sofort. Nie `apps/server/data` benutzen.
- [ ] **Step 5: Commit.**

### Task 5: Doku

**Files:** Modify: `README.md` (ein Absatz im Abschnitt zum Fahren; vorher die passende Stelle suchen).

- [ ] **Step 1:** Absatz „Realistische Beschleunigung“ (pro Lok, drei Stufen, Stopp/Notaus/Richtungswechsel sofort, Fahrautomat unverändert).
- [ ] **Step 2:** `npm test` grün; Commit.
