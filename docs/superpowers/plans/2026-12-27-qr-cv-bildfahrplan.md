# QR-Code, CV-Werte je Lok und Bildfahrplan: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Handy per QR-Code verbinden, CV-Werte einer Lok sichern und zurückspielen, den Fahrplan als Zeit-Weg-Bild mit möglichen Konflikten zeigen.

**Architecture:** Drei unabhängige Teile, jeder für sich auslieferbar: A (Aufgabe 1), B (2 bis 5), C (6 bis 8). A liefert eine kleine Server-Auskunft über erreichbare Adressen und einen Dialog. B legt CV-Stände in einer eigenen Datei ab und liest oder schreibt sie in einem Vorgang im Server mit Fortschritt und Abbruch. C rechnet das Bild als reine Funktion in `packages/timetable`, die Oberfläche zeichnet nur SVG.

**Tech Stack:** TypeScript, Fastify, React 18, vitest. Eine neue Abhängigkeit: `qrcode-generator` (MIT, ohne eigene Abhängigkeiten).

**Spec:** Abschnitt „Entwurf“ in dieser Datei. Anlass: Vergleich mit MobaWerk vom 27.12.2026.

## Entwurf

### A. Handy verbinden
- Knopf „Handy verbinden“ in der Kopfzeile, auf schmalen Bildschirmen (bis 600 px) ausgeblendet. Er öffnet einen Dialog mit QR-Code, Adresse als Text und „Kopieren“.
- Läuft die Seite schon unter einer Netzadresse, gilt genau diese (`location.origin`). Das stimmt auch hinter Proxy und HTTPS.
- Läuft sie unter `localhost`, fragt sie den Server nach seinen Netzadressen. Bei mehreren wählt man aus.
- Lauscht der Server nur auf dem eigenen Rechner, gibt es keinen Code, sondern den Hinweis: „OpenStellwerk ist nur auf diesem Rechner erreichbar. Für Handys muss der Server mit HOST=0.0.0.0 und einem Passwort gestartet werden.“
- Der Code enthält nur die Adresse, nie Passwort oder Sitzung. Er entsteht im Browser, kein fremder Dienst ist beteiligt.

### B. CV-Werte je Lok
- Ort: Fahren → Einstellungen, neue Karte „CV-Werte“, nur Admin.
- **Lesen:** Programmiergleis oder Hauptgleis (RailCom). Vorauswahl „Wichtige CVs“ = 1–8, 17–19, 27–29; dazu ein Feld für eigene Bereiche („33-46, 112“). Das Ergebnis wird erst mit „Speichern“ zum gesicherten Stand.
- **Vergleichen:** Tabelle gesichert / gelesen, Abweichungen hervorgehoben.
- **Zurückspielen:** nur auf dem Programmiergleis, weil dort jeder Wert bestätigt wird. Geschrieben werden nur ausgewählte Abweichungen. Vorher prüft der Server CV 8 (Hersteller): Weicht sie vom gesicherten Stand ab oder fehlt sie dort, lehnt er ab.
- **Nie geschrieben:** 7 (Version), 8 (Schreiben löst Reset aus), 15 und 16 (Decodersperre), 31 und 32 (Seitenwahl). CV 257 bis 512 werden weder gelesen noch geschrieben, weil ihr Inhalt von der Seitenwahl abhängt.
- **Adresse** (1, 17, 18, 19, 29): eigenes Kästchen „Auch die Adresse zurückspielen“, Standard aus. Nötig nach einem Reset. Reihenfolge: zuerst alles andere, dann 1, 17, 18, 19, zuletzt 29.
- Lesen auf dem Programmiergleis nimmt der Anlage die Fahrspannung. Der Server lehnt ab, solange Fahrten, Fahrstraßen oder eine Messreihe laufen oder eine Lok fährt, und schaltet danach nichts von selbst ein: „Gleisspannung bei Bedarf wieder einschalten.“
- Wird eine Lok aus der Liste entfernt, bleibt ihr CV-Stand erhalten. Er ist Teil der Datensicherung.

### C. Bildfahrplan
- Waagerecht die Zeit, senkrecht die Blöcke; jede Zuglinie hat eine Farbe **und** eine Beschriftung. Ort: Bedienen → Fahrplan und Verwaltung → Fahrplan. In der Verwaltung öffnet ein Klick auf eine Linie die Fahrt zum Bearbeiten.
- Fahrten kennen heute nur die Abfahrt. Neu ist das freiwillige Feld „Fahrzeit (min)“, nur für dieses Bild, die Automatik richtet sich nicht danach. Ohne Angabe gelten angenommene 2 Minuten, höchstens bis zur nächsten Abfahrt des Zugs, und die Linie ist gestrichelt.
- **Mögliche Konflikte** in Rot, dazu eine Liste mit Zeit und Text: zwei Züge gleichzeitig im selben Block; oder ein Zug startet an einem Ort, an dem er laut Fahrplan nicht steht.
- Blockfolge: Vorschlag aus den Fahrten, mit „nach oben/unten“ änderbar, je Browser gemerkt.
- Zeitfenster 2, 6 oder 24 Stunden, senkrechte Linie für die Fahrplanuhr.
- Nicht enthalten: Verschieben mit der Maus, Prüfung auf gemeinsame Weichen, automatische Lösung von Konflikten.

## Global Constraints
- Alle Texte der Oberfläche deutsch, Du-Form, ohne Fachkürzel in Fehlermeldungen.
- Neue Server-Routen sind ohne Eintrag in `roles.ts` nur für Admins; `/api/access` wird für Benutzer freigegeben, alle CV-Routen nicht.
- Alte Datendateien und Sicherungen bleiben ladbar; neue Felder sind optional.
- Glasdesign und klassisches Pult, Tag und Nacht, 390 und 1280 px Breite; Textkontrast mindestens 4,5:1; kein seitliches Überlaufen der Seite.
- Tests nie mit `apps/server/data`; `npm ci` nie im Arbeitsordner. Push, Release und Rollout nur auf ausdrücklichen Wunsch.

## Review Focus
1. Falsche Lok auf dem Programmiergleis: Zurückspielen wird abgelehnt, bevor etwas geschrieben ist (Aufgabe 3).
2. Abbruch, Kurzschluss oder Verbindungsverlust mitten im Schreiben: Vorgang endet, zeigt welche CVs geschrieben sind und welche nicht (Aufgabe 3).
3. Rechner mit Docker oder mehreren Netzkarten: kein QR-Code auf eine Adresse, die das Handy nicht erreicht (Aufgabe 1).
4. Fahrt über Mitternacht oder Takt bis 23:59: Linie endet am Bildrand, keine negative Dauer (Aufgabe 6).
5. Fahrplan mit gelöschter Fahrstraße oder gelöschtem Block: Bild bleibt stehen, Fahrt fehlt und wird genannt (Aufgabe 6).

---

## Teil A: Handy verbinden

### Task 1: Adressauskunft, Dialog und Knopf

**Files:**
- Create: `apps/server/src/access.ts`, `apps/web/src/phone.tsx`
- Modify: `apps/server/src/main.ts`, `apps/server/src/roles.ts`, `apps/web/src/App.tsx`, `apps/web/src/ui-icon.tsx`, `apps/web/src/styles.css`, `apps/web/package.json`, `README.md`
- Test: `apps/server/src/access.test.ts`, `apps/server/src/users.test.ts`, `apps/web/src/phone.test.ts`

**Interfaces:**
- Produces: `accessUrls(o: { host: string; port: number; https: boolean; interfaces: ReturnType<typeof os.networkInterfaces> }): string[]`; `GET /api/access` → `{ urls: string[] }`; `phoneUrls(origin: string, fromServer: string[]): string[]`; `<PhoneButton />`

- [ ] **Step 1: Tests schreiben**

```ts
const v4 = (address: string, internal = false) => ({ address, family: "IPv4", internal, netmask: "", mac: "", cidr: null }) as never;
const interfaces = { lo: [v4("127.0.0.1", true)], eth0: [v4("192.168.1.20")], wlan0: [v4("192.168.1.21")], docker0: [v4("172.17.0.1")], "br-1f": [v4("172.18.0.1")], veth9: [v4("169.254.3.3")] };
expect(accessUrls({ host: "0.0.0.0", port: 3001, https: false, interfaces })).toEqual(["http://192.168.1.20:3001", "http://192.168.1.21:3001"]);
expect(accessUrls({ host: "127.0.0.1", port: 3001, https: false, interfaces })).toEqual([]);
expect(accessUrls({ host: "192.168.1.20", port: 443, https: true, interfaces })).toEqual(["https://192.168.1.20"]);
// phone.test.ts
expect(phoneUrls("http://192.168.1.20:3001", [])).toEqual(["http://192.168.1.20:3001"]);
expect(phoneUrls("http://localhost:3001", ["http://192.168.1.20:3001"])).toEqual(["http://192.168.1.20:3001"]);
expect(phoneUrls("http://127.0.0.1:3001", [])).toEqual([]);
// users.test.ts
expect(requiredRole("GET", "/api/access")).toBe("user");
```

- [ ] **Step 2:** `npx vitest run apps/server/src/access.test.ts apps/server/src/users.test.ts apps/web/src/phone.test.ts` → FAIL
- [ ] **Step 3: `accessUrls` und Route.** `::` zählt wie `0.0.0.0`, `localhost` und `::1` wie `127.0.0.1`. Übersprungen werden interne, `169.254.*` und Schnittstellen mit `docker`, `br-`, `veth`, `virbr`, `tun`, `tailscale` am Namensanfang. Standardports 80/443 entfallen in der Adresse.
- [ ] **Step 4: Abhängigkeit eintragen.** `npm install qrcode-generator@^2.0.4 -w @openstellwerk/web`; im Lockfile darf nur dieses Paket dazukommen (`git diff package-lock.json`).
- [ ] **Step 5: `PhoneButton`.** `<dialog className="report">` mit demselben Öffnen, Schließen und Nothalt-Feld wie `ReportButton` in `feedback.tsx`. QR als SVG aus Modulen, Fehlerstufe M, Rand 4 Module, immer schwarz auf weiß (auch bei Nacht), 240 px. Titel „Handy verbinden“, Text „Mit der Kamera des Handys scannen. Das Handy muss im selben WLAN sein.“ Neues Icon `phone`. Das Paket erst beim Öffnen laden (`import()`).
- [ ] **Step 6:** Tests erneut → PASS; `npm run typecheck` → ohne Fehler
- [ ] **Step 7: Im Browser prüfen.** QR aus einem Screenshot mit `BarcodeDetector` oder `zbarimg` zurücklesen; der Text ist genau die angezeigte Adresse, bei Tag und Nacht. Einmal mit einem echten Handy scannen (nur Sebastian).
- [ ] **Step 8:** README ergänzen, Commit „Handy per QR-Code verbinden“

---

## Teil B: CV-Werte je Lok

### Task 2: Regeln und Speicher

**Files:**
- Create: `apps/server/src/cv-profiles.ts`
- Test: `apps/server/src/cv-profiles.test.ts`

**Interfaces:**
- Produces:
  - `interface CvProfile { values: Record<number, number>; savedAt: number }`
  - `BASIC_CVS: readonly number[]` = 1–8, 17, 18, 19, 27, 28, 29; `ADDRESS_CVS` = 1, 17, 18, 19, 29; `NEVER_WRITE` = 7, 8, 15, 16, 31, 32
  - `cleanCvList(input: unknown): number[]` (sortiert, ohne Doppelte, 1..256 und 513..1024, höchstens 300; sonst Fehler mit `statusCode` 400)
  - `writePlan(saved: Record<number, number>, current: Record<number, number>, chosen: number[], withAddress: boolean): { cv: number; value: number }[]`
  - `class CvProfileStore { constructor(file?: string); get(addr): CvProfile | undefined; all(): Record<string, CvProfile>; save(addr, values): CvProfile; remove(addr): boolean; replaceAll(map): void; static parseAll(raw: unknown): Map<number, CvProfile> }`, aufgebaut wie `CalibrationStore`

- [ ] **Step 1: Tests schreiben**

```ts
expect(cleanCvList([3, 1, 3])).toEqual([1, 3]);
expect(() => cleanCvList([300])).toThrow("CV 257 bis 512");
expect(() => cleanCvList([])).toThrow();
const saved = { 1: 3, 3: 20, 4: 15, 8: 145, 17: 192, 29: 14 };
const now =   { 1: 4, 3: 5,  4: 15, 8: 145, 17: 193, 29: 6 };
expect(writePlan(saved, now, [1, 3, 4, 8, 17, 29], false)).toEqual([{ cv: 3, value: 20 }]);
expect(writePlan(saved, now, [1, 3, 4, 8, 17, 29], true).map((w) => w.cv)).toEqual([3, 1, 17, 29]);
expect(() => CvProfileStore.parseAll({ "3": { values: { "3": 256 }, savedAt: 1 } })).toThrow();
```
Dazu: Speichern, neu laden, gleicher Stand; eine unlesbare Datei wird wie bei `CalibrationStore` als beschädigt markiert und nicht überschrieben.

- [ ] **Step 2:** `npx vitest run apps/server/src/cv-profiles.test.ts` → FAIL
- [ ] **Step 3:** Umsetzen, erneut → PASS
- [ ] **Step 4:** Commit „CV-Stände je Lok: Regeln und Speicher“

### Task 3: Lese- und Schreibvorgang mit REST

**Files:**
- Create: `apps/server/src/cv-job.ts`
- Modify: `apps/server/src/main.ts`, `apps/web/src/api.ts`
- Test: `apps/server/src/cv-job.test.ts`

**Interfaces:**
- Consumes: Aufgabe 2; `Station.readCv/writeCv/pomRead`
- Produces:
  - `interface CvJobView { address: number; kind: "read" | "write"; track: "prog" | "main"; total: number; done: number; running: boolean; values: Record<number, number>; failed: Record<number, string>; written: number[]; error?: string }`
  - `class CvJob { constructor(deps: { read(cv): Promise<number>; pomRead(addr, cv): Promise<number>; write(cv, value): Promise<number>; busy(track: "prog" | "main"): string | undefined; store: CvProfileStore; changed?(): void; log?(addr, text, ok): void }); startRead(addr, track, cvs): CvJobView; startWrite(addr, cvs, withAddress): CvJobView; stop(text?): void; view(): CvJobView | undefined }`
  - Zustand: `state.cvJob?: CvJobView`
  - `GET /api/cv-profiles/:addr`, `PUT /api/cv-profiles/:addr` `{ values }`, `DELETE /api/cv-profiles/:addr`, `POST /api/cv-profiles/:addr/read` `{ track, cvs }`, `POST /api/cv-profiles/:addr/write` `{ cvs, withAddress }`, `POST /api/cv-profiles/stop`

Verhalten: immer nur ein Vorgang (sonst 409), CVs nacheinander. Ein „keine Antwort“ beim Lesen betrifft nur diese CV und läuft weiter; nach drei hintereinander endet der Vorgang mit „Keine Antwort vom Decoder. Steht die Lok auf dem richtigen Gleis?“. Kurzschluss, Trennen und Abbruch beenden sofort. Schreiben: CV 8 lesen und vergleichen, die ausgewählten CVs lesen, `writePlan` rechnen, schreiben, die Antwort muss gleich dem Wert sein; beim ersten Fehler Schluss.

- [ ] **Step 1: Tests schreiben** mit einem nachgebildeten Decoder (`Map<number, number>`):

```ts
it("schreibt nichts, wenn der Hersteller nicht passt");            // saved CV8=145, Decoder 151 → error enthält "andere Lok", writes = []
it("lehnt ab, wenn CV 8 im gesicherten Stand fehlt");              // writes = []
it("nennt geschriebene und offene CVs, wenn CV 4 scheitert");      // written = [3], failed[4] gesetzt, CV 5 nicht versucht
it("überspringt eine CV ohne Antwort und liest weiter");           // failed = {5: …}, values enthält 6
it("bricht nach drei CVs ohne Antwort ab");
it("hört nach stop() auf: keine weitere CV wird angefragt");
it("startet nicht, solange busy einen Grund nennt");               // statusCode 409, Text aus busy
it("startet keinen zweiten Vorgang");                             // statusCode 409
```

- [ ] **Step 2:** `npx vitest run apps/server/src/cv-job.test.ts` → FAIL
- [ ] **Step 3: `CvJob` umsetzen und in `main.ts` verdrahten.** `busy("prog")` nutzt die Gründe, die heute das Update sperren (`main.ts`, `blocked` der Update-Verwaltung: Fahrstraßen, Zielfahrt, Fahrplanfahrt, Messreihe, fahrende Lok; als Funktion herausziehen und an beiden Stellen verwenden), dazu „Keine Verbindung zur Zentrale“. `busy("main")`: nur Verbindung und eingeschaltete Gleisspannung. Das Update sperrt umgekehrt, solange ein CV-Vorgang läuft. Beim Verbindungsverlust `stop("Verbindung getrennt")`. Einzelbefehle auf `/api/cv/:cv` und `/api/pom/…` antworten während eines Vorgangs mit 409.
- [ ] **Step 4:** Tests → PASS. Zusätzlich ein Durchlauf gegen den Simulator: lesen, speichern, `sim.cvs` ändern, zurückspielen, Werte stimmen wieder.
- [ ] **Step 5:** Commit „CV-Werte einer Lok lesen und zurückspielen“

### Task 4: Datensicherung

**Files:**
- Modify: `apps/server/src/backup.ts`, `apps/server/src/main.ts`, `apps/web/src/backup.tsx`
- Test: `apps/server/src/backup.test.ts`

**Interfaces:**
- Consumes: `CvProfileStore.all/parseAll/replaceAll`
- Produces: Sicherungsteil `cvProfiles`, Beschriftung „Gesicherte CV-Werte der Loks“

- [ ] **Step 1: Tests:** Sichern und Wiederherstellen ergibt denselben Stand; eine alte Datei ohne `cvProfiles` lässt vorhandene Stände unberührt; ein ungültiger Wert lehnt die ganze Datei ab und ändert nichts.
- [ ] **Step 2:** FAIL bestätigen, umsetzen wie `calibration`, PASS. Der Kommentar in `backup.ts`, CVs seien nicht enthalten, wird angepasst.
- [ ] **Step 3:** Commit „Datensicherung mit CV-Werten“

### Task 5: Karte „CV-Werte“

**Files:**
- Create: `apps/web/src/cv-values.tsx`
- Modify: `apps/web/src/drive.tsx` (in `LocoSettings`), `apps/web/src/styles.css`, `README.md`
- Test: `apps/web/src/cv-values.test.ts`

**Interfaces:**
- Consumes: Routen und `state.cvJob` aus Aufgabe 3
- Produces: `parseCvRanges(text: string): number[] | undefined`; `cvRows(saved, read): { cv: number; name?: string; saved?: number; read?: number; differs: boolean }[]`; `<CvValues addr state run />`

- [ ] **Step 1: Tests schreiben**

```ts
expect(parseCvRanges("33-36, 112")).toEqual([33, 34, 35, 36, 112]);
expect(parseCvRanges("40-33")).toBeUndefined();
expect(parseCvRanges("250-260")).toBeUndefined();
expect(cvRows({ 3: 20, 4: 15 }, { 3: 5, 5: 200 })).toMatchObject([{ cv: 3, differs: true }, { cv: 4, saved: 15, differs: false }, { cv: 5, read: 200, differs: false }]);
```

- [ ] **Step 2:** FAIL bestätigen, umsetzen. Namen für bekannte CVs: 1 Adresse, 2 Anfahrspannung, 3 Anfahrverzögerung, 4 Bremsverzögerung, 5 Höchstgeschwindigkeit, 6 Mittelgeschwindigkeit, 7 Version, 8 Hersteller, 17/18 lange Adresse, 19 Mehrfachtraktion, 27 Bremsarten, 28 RailCom, 29 Grundeinstellung.
- [ ] **Step 3: Rückfrage vor dem Schreiben** über `sure()`: „3 CV-Werte in den Decoder auf dem Programmiergleis schreiben? Dort darf nur Lok 24 stehen.“ Mit Adresse zusätzlich: „Auch die Adresse wird geändert.“ Während des Vorgangs Fortschritt und „Abbrechen“.
- [ ] **Step 4:** PASS, Typprüfung, Rundgang im Browser gegen den Simulator (Lesen, Speichern, Abweichung, Zurückspielen, Abbruch) in beiden Designs.
- [ ] **Step 5:** README, Commit „CV-Werte in den Lok-Einstellungen“
- [ ] **Step 6: Am echten Gerät, nur mit Sebastian:** eine unkritische Lok lesen, speichern, nur CV 3 von Hand ändern, zurückspielen. Vorher gilt die Funktion in der README als „noch nicht an echter Hardware erprobt“.

---

## Teil C: Bildfahrplan

### Task 6: Fahrzeit und Berechnung

**Files:**
- Create: `packages/timetable/src/graph.ts`
- Modify: `packages/timetable/src/types.ts` (`Trip.runtime?: number`), `validate.ts` (1..240), `index.ts`
- Test: `packages/timetable/src/graph.test.ts`, `validate.test.ts`

**Interfaces:**
- Produces:
  - `interface GraphRoute { id: string; from?: string; to?: string }`
  - `interface Leg { tripId: string; trainId: string; from: string; to: string; start: number; end: number; assumed: boolean }` (Minuten ab 0 Uhr)
  - `interface Stay { trainId: string; blockId: string; start: number; end: number }`
  - `interface GraphConflict { kind: "block" | "jump"; blockId: string; trainIds: string[]; start: number; end: number }`
  - `trainGraph(trips: Trip[], routes: GraphRoute[], blockIds: string[]): { legs: Leg[]; stays: Stay[]; conflicts: GraphConflict[]; skipped: string[] }`
  - `blockOrder(trips: Trip[], routes: GraphRoute[], blockIds: string[]): string[]`
  - `ASSUMED_RUNTIME = 2`

Regeln: Abfahrten je Zug über `departures()` aufklappen und nach Zeit sortieren. Ende einer Fahrt = Abfahrt + `runtime`, sonst + 2, höchstens bis zur nächsten Abfahrt des Zugs und bis 1440. Ein Zug steht vom Ende bis zu seiner nächsten Abfahrt im Zielblock, nach der letzten bis 1440, vor der ersten ab 0 im Startblock. `block`: Aufenthalte zweier Züge im selben Block überschneiden sich länger als 0 Minuten. `jump`: Startblock ungleich vorigem Zielblock. Fahrten ohne gültigen Zug, ohne Start- oder Zielblock landen in `skipped`. `blockOrder`: Blöcke in der Reihenfolge, in der die Fahrten sie je Zug durchlaufen (früheste Abfahrt zuerst), übrige danach.

- [ ] **Step 1: Tests schreiben**

```ts
const routes = [{ id: "r1", from: "a", to: "b" }, { id: "r2", from: "b", to: "a" }];
const trip = (o: Partial<Trip>): Trip => ({ id: "t", trainId: "z1", routeId: "r1", departure: 480, dwell: 0, ...o });
it("nutzt die Fahrzeit");                      // runtime 5 → end 485, assumed false
it("nimmt ohne Fahrzeit 2 Minuten an");        // end 482, assumed true
it("begrenzt auf die nächste Abfahrt");        // runtime 10, nächste Abfahrt 484 → end 484
it("endet spätestens um Mitternacht");         // departure 1439, runtime 5 → end 1440
it("meldet zwei Züge im selben Block");        // z1 kommt 485 in b an, z2 steht bis 490 in b → block, 485..490
it("meldet keine Berührung als Konflikt");     // Ankunft 485, Abfahrt des anderen 485 → []
it("meldet einen Sprung");                     // r1 zweimal hintereinander → jump in a
it("überspringt eine gelöschte Fahrstraße");   // skipped = ["t"], kein Fehler
it("klappt den Takt auf");                     // every 60 bis 600 → 3 Fahrten
expect(blockOrder([trip({})], routes, ["c", "b", "a"])).toEqual(["a", "b", "c"]);
```
Dazu mit `docs/beispiel-rundkurs.json` und seinem Fahrplan: `skipped` ist leer und die Berechnung wirft nicht.

- [ ] **Step 2:** `npx vitest run packages/timetable` → FAIL
- [ ] **Step 3:** Umsetzen → PASS; vorhandene Dateien ohne `runtime` laden unverändert
- [ ] **Step 4:** Commit „Bildfahrplan: Berechnung und Fahrzeit“

### Task 7: Darstellung

**Files:**
- Create: `apps/web/src/train-graph.tsx`
- Modify: `apps/web/src/styles.css`, `apps/web/src/glass.css`
- Test: `apps/web/src/train-graph.test.ts`

**Interfaces:**
- Consumes: Aufgabe 6, `useModelTime`
- Produces: `<TrainGraph trips trains layout clock serverNow onPick?={(tripId: string) => void} />`; `timeWindow(now: number, hours: 2 | 6 | 24): [number, number]`; `storedOrder(blockIds: string[], suggested: string[]): string[]` (Schlüssel `openstellwerk.trainGraphOrder`)

- [ ] **Step 1: Tests:** `timeWindow(480, 2)` → `[450, 570]` (ein Viertel vor jetzt), `timeWindow(5, 2)` → `[0, 120]`, `timeWindow(1435, 2)` → `[1320, 1440]`; `storedOrder` ergänzt neue Blöcke hinten und lässt gelöschte weg; gerendert enthält das SVG je Fahrt eine Linie und den Namen des Zugs.
- [ ] **Step 2:** FAIL bestätigen, umsetzen. Höhe 44 px je Block, Blocknamen bleiben beim seitlichen Scrollen links stehen, nur das Bild scrollt. Sechs Zugfarben, die auf Tag- und Nachtfeld mindestens 3:1 haben; Rot ist für Konflikte reserviert, Gelb für die Uhr. Klickfläche der Linien mindestens 24 px, mit Tab erreichbar, Enter wählt aus.
- [ ] **Step 3:** Konflikte unter dem Bild als Liste, z. B. „08:05 bis 08:10: RE 1 und S 2 gleichzeitig in Gleis 1“ und „08:30: RE 1 startet in Gleis 2, steht aber in Zufahrt“. Ohne Konflikte: „Keine Konflikte gefunden. Fahrzeiten ohne Angabe sind geschätzt.“
- [ ] **Step 4:** PASS, Commit „Bildfahrplan: Darstellung“

### Task 8: Einbau

**Files:**
- Modify: `apps/web/src/timetable.tsx`, `README.md`
- Test: `apps/web/src/timetable.test.ts`

- [ ] **Step 1: Test:** Eine Fahrt mit Fahrzeit 5 übersteht Laden ins Formular und Speichern; ein leeres Feld sendet kein `runtime`.
- [ ] **Step 2:** Feld „Fahrzeit (min)“ mit Hinweis „Nur für den Bildfahrplan. Die Automatik richtet sich nicht danach.“ `TrainGraph` in `TimetableOperate` unter den Abfahrten und in `TimetableAdmin` über die volle Breite, dort mit `onPick` → Fahrt im Formular.
- [ ] **Step 3:** PASS; Rundgang im Demo-Modus mit beiden Beispielen, beide Designs, Tag und Nacht, 390 und 1280 px. Mit 1000 Abfahrten im 24-Stunden-Fenster bleibt die Seite bedienbar (Neuzeichnen unter 100 ms; die Uhrlinie bewegt sich ohne Neuberechnung des Bilds).
- [ ] **Step 4:** README, `npm test`, `npm run typecheck`, `npm run build`; Commit „Bildfahrplan in Bedienen und Verwaltung“

---

## Abschluss je Teil
Gesamte Tests, Typprüfung und Build; Rundgang im Browser; ein unabhängiger Review des Teils, bei B mit Schwerpunkt auf „schreibt nie auf die falsche Lok“. Push und Release erst auf Sebastians Wort. Hilfeseite und Projektseite werden mit dem Release ergänzt.
