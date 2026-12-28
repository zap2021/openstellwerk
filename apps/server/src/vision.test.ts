import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mqtt from "mqtt";
import { Interlocking } from "@openstellwerk/interlocking";
import type { Layout } from "@openstellwerk/protocol";
import { AutoDriver } from "./auto-drive.js";
import { JsonFile } from "./json-file.js";
import { MqttBroker } from "./mqtt-broker.js";
import { MqttLink } from "./mqtt-link.js";
import { VisionService, type VisionDeps } from "./vision.js";
import { VisionSimulator } from "./vision-simulator.js";
import { ZoneStore, type Zone } from "./zones.js";

type Json = Record<string, any>;
const polygon: Zone["polygon"] = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.2]];
const zone = (id: string, more: Partial<Zone> = {}): Zone => ({ id, name: id, cameraId: "cam1", mode: "occupancy", polygon, ...more });
const T = (rest: string) => `openstellwerk/vision/${rest}`;

let services: VisionService[] = [];
let dir = "";
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "openstellwerk-kamera-")); });
afterEach(async () => {
  for (const s of services) s.close();
  services = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Dienst mit eigener Umgebung; `link` ist echt oder nachgestellt. */
function service(link: VisionDeps["link"], o: Partial<VisionDeps> & { zoneList?: Zone[] } = {}) {
  const zones = new ZoneStore();
  zones.replaceAll(o.zoneList ?? [zone("gleis1")]);
  const locos = [{ address: 23, name: "BR 218" }, { address: 3 }] as { address: number; name?: string }[];
  const log: string[] = [];
  let notified = 0, s: VisionService | undefined = undefined;
  // Hier geht jede Meldung sofort hinaus, sonst einen Augenblick später.
  const changed = () => { notified++; (s as VisionService | undefined)?.published(s!.view()); };
  s = new VisionService({ link, zones, locos: () => locos, layout: () => ({ cols: 1, rows: 1, tiles: [], routes: [] }), changed, log: (t, ok) => log.push(`${ok ? "+" : "-"} ${t}`), ...o });
  services.push(s);
  return { s: s as VisionService, zones, locos, log, notified: () => notified, occupied: (id = "gleis1") => s!.view().cameraZones?.find((z) => z.id === id)?.occupied };
}

/** Verbindung und Kamera-Software zum Anfassen, mit gestellter Zeit. */
function fake(o: Parameters<typeof service>[1] = {}) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance", "Date"] });
  const sent: { topic: string; m: Json; retain?: boolean }[] = [];
  let onMessage: (topic: string, payload: Buffer, retained: boolean) => void = () => {};
  let onChange: (c: boolean) => void = () => {};
  let onDropped: (topic: string) => void = () => {};
  const link = {
    connected: true,
    /** true: Gesendetes kommt nirgends an. */
    lossy: false,
    publish: (topic: string, value: object, p: { retain?: boolean } = {}) => { if (!link.lossy) sent.push({ topic, m: JSON.parse(JSON.stringify(value)), retain: p.retain }); },
    onMessage: (cb: typeof onMessage) => { onMessage = cb; },
    onChange: (cb: typeof onChange) => { onChange = cb; },
    onDropped: (cb: typeof onDropped) => { onDropped = cb; },
  };
  const x = service(link, o);
  const say = (topic: string, m: unknown, retained = false) => onMessage(T(topic), Buffer.from(typeof m === "string" ? m : JSON.stringify(m)), retained);
  const last = (what: string, name = "decke") => sent.filter((e) => e.topic === T(`${name}/${what}`)).at(-1)?.m;
  const count = (what: string, name = "decke") => sent.filter((e) => e.topic === T(`${name}/${what}`)).length;
  let seq = 0;
  const status = (name = "decke", session = "s1") => say(`${name}/status`, { type: "status", online: true, version: 1, session, cameras: ["cam1"] });
  const report = (state = "free", more: Json = {}, name = "decke") => say(`${name}/report`, {
    type: "report", session: "s1", seq: ++seq, uptimeMs: performance.now() + 5000, revision: last("config", name)?.revision ?? 0,
    cameras: [{ id: "cam1", ok: true, ageMs: 100 }], zones: [{ id: "gleis1", state, confidence: 0.99, basis: "seen" }], ...more,
  });
  /** Reports alle 500 ms. */
  const run = (ms: number, state?: string) => { for (let t = 0; t < ms; t += 500) { report(state); vi.advanceTimersByTime(500); } };
  const online = (c: boolean) => { link.connected = c; onChange(c); };
  const drop = (topic: string) => onDropped(T(topic));
  return { ...x, link, sent, say, last, count, status, report, run, online, drop };
}

describe("Dienst mit nachgestellter Verbindung", () => {
  it("sendet auf den Status die config gespeichert und macht Reports zu Meldern", () => {
    const x = fake();
    expect(x.s.view()).toEqual({ cameraZones: [{ id: "gleis1", mode: "occupancy", locos: [] }] });
    x.status();
    expect(x.sent[0]).toEqual({ topic: T("decke/config"), retain: true, m: {
      type: "config", version: 1, revision: expect.any(Number), zones: [zone("gleis1")], locos: [{ address: 23, name: "BR 218" }, { address: 3 }], reportMs: 500, timeoutMs: 3000, maxAgeMs: 2000,
    } });
    x.report("occupied", { zones: [{ id: "gleis1", state: "occupied", locos: [{ address: 23, confidence: 0.9 }] }] });
    expect(x.s.view().cameraZones).toEqual([{ id: "gleis1", mode: "occupancy", occupied: true, locos: [{ address: 23, direction: "unknown" }] }]);
    x.run(2000, "free");
    expect(x.occupied()).toBe(false);
  });

  it("sendet eine neue revision nur, wenn sich Zonen oder Lokliste ändern", () => {
    const x = fake();
    x.status();
    const first = x.last("config")!.revision;
    x.run(5000);
    expect(x.count("config")).toBe(1);
    x.zones.save({ id: "gleis1", name: "Gleis eins" });
    expect(x.last("config")).toMatchObject({ zones: [{ name: "Gleis eins" }] });
    const second = x.last("config")!.revision;
    expect(second).toBeGreaterThan(first);
    expect(x.occupied()).toBe(false); // der Name ändert den Zustand nicht
    x.zones.save({ id: "gleis1", polygon: [[0, 0], [1, 0], [1, 1]] });
    expect(x.occupied()).toBeUndefined(); // sofort, nicht erst im nächsten Takt
    x.locos.push({ address: 77 });
    vi.advanceTimersByTime(1250);
    expect(x.last("config")!.locos).toContainEqual({ address: 77 });
    expect(x.count("config")).toBe(4);
  });

  it("sammelt Änderungen der Lokliste eine Sekunde lang, eine geänderte Zone wartet nicht", () => {
    const x = fake();
    x.status();
    for (let n = 0; n < 40; n++) { x.locos.push({ address: 100 + n }); vi.advanceTimersByTime(250); } // Lok-Suche, 10 s
    vi.advanceTimersByTime(1250);
    expect(x.count("config")).toBeGreaterThan(5);
    expect(x.count("config")).toBeLessThanOrEqual(1 + 10);
    expect(x.last("config")!.locos).toHaveLength(42);
    const before = x.count("config");
    x.locos.push({ address: 500 });
    vi.advanceTimersByTime(250);
    x.zones.save({ id: "gleis1", name: "neu" });
    expect(x.count("config")).toBe(before + 1);
    expect(x.last("config")!.locos).toContainEqual({ address: 500 });
    vi.advanceTimersByTime(3000);
    expect(x.count("config")).toBe(before + 1);
  });

  it("wird unbekannt und heilt von selbst, wenn eine config verloren geht", () => {
    const x = fake();
    x.status();
    x.run(2000);
    expect(x.occupied()).toBe(false);
    x.link.lossy = true;
    x.zones.save({ id: "gleis1", name: "neu" });
    x.link.lossy = false;
    const { revision } = x.last("config")!; // die Software kennt nur die alte
    x.run(3500);
    expect(x.occupied()).toBeUndefined();
    x.run(6000);
    expect(x.last("config")!.revision).toBeGreaterThan(revision + 1);
    expect(x.last("config")!.zones[0].name).toBe("neu");
    expect(x.occupied()).toBe(false);
  });

  it("vergibt keine revision zweimal, auch wenn der Server neu startet und die Uhr zurückspringt", () => {
    const file = path.join(dir, "vision.json");
    const a = fake({ file });
    a.status();
    const { revision } = a.last("config")!;
    expect(JSON.parse(readFileSync(file, "utf8")).revision).toBeGreaterThan(revision); // steht schon da, wenn die config hinausgeht
    vi.setSystemTime(1000);
    const b = fake({ file });
    vi.setSystemTime(1000);
    b.status();
    expect(b.last("config")!.revision).toBeGreaterThan(revision);
  });

  it("sendet die config nach jedem Verbinden neu, ohne Verbindung nichts", () => {
    const x = fake();
    x.status();
    x.online(false);
    x.zones.save({ id: "gleis1", name: "neu" });
    vi.advanceTimersByTime(1000);
    expect(x.count("config")).toBe(1);
    x.online(true);
    expect(x.count("config")).toBe(2);
    expect(x.last("config")!.zones[0].name).toBe("neu");
    x.status(); // der gespeicherte Status kommt noch einmal
    expect(x.count("config")).toBe(2);
  });

  it("sendet nach der config alle Loks, danach nur Änderungen, höchstens fünfmal je Sekunde mit dem letzten Stand", () => {
    const x = fake();
    const loco = (address: number, speed: number, more = {}) => x.s.onLoco({ address, speed, forward: true, emergencyStop: false, ...more });
    loco(23, 40);
    loco(3, 0);
    x.status();
    vi.advanceTimersByTime(250);
    expect(x.last("drive")).toEqual({ type: "drive", locos: [{ address: 23, speed: 40, forward: true }, { address: 3, speed: 0, forward: true }] });
    loco(3, 0); // nur eine Funktion geschaltet
    vi.advanceTimersByTime(1000);
    expect(x.count("drive")).toBe(1);
    for (let n = 1; n <= 100; n++) { loco(23, n); vi.advanceTimersByTime(10); }
    vi.advanceTimersByTime(250);
    expect(x.count("drive")).toBeLessThanOrEqual(1 + 5);
    expect(x.last("drive")).toEqual({ type: "drive", locos: [{ address: 23, speed: 100, forward: true }] });
    loco(23, 100, { emergencyStop: true });
    vi.advanceTimersByTime(250);
    expect(x.last("drive")!.locos).toEqual([{ address: 23, speed: 0, forward: true }]);
    x.locos.push({ address: 9 }); // neue config
    vi.advanceTimersByTime(1500);
    expect(x.last("drive")!.locos).toHaveLength(2);
  });

  it("vergisst die Fahrstufen, wenn die Zentrale weg ist, und lässt die Zonen stehen", () => {
    const x = fake();
    x.s.onLoco({ address: 23, speed: 40, forward: true, emergencyStop: false });
    x.status();
    x.run(2000);
    x.s.forgetLocos();
    const before = x.count("drive");
    x.online(false); x.online(true);
    x.run(1000);
    expect(x.count("drive")).toBe(before);
    expect(x.occupied()).toBe(false);
  });

  it("meldet nur geänderte Zustände: 100 gleiche Reports lösen nichts aus", () => {
    const x = fake();
    x.status();
    x.run(3000);
    const before = x.notified();
    x.run(50_000);
    expect(x.notified()).toBe(before);
    x.report("occupied");
    expect(x.notified()).toBe(before + 1);
  });

  it("zählt Zahlen in Meldungen der Quelle nicht als Änderung", () => {
    const x = fake();
    x.status();
    x.run(3000);
    x.report("free", { session: "fremd" });
    vi.advanceTimersByTime(250);
    const old = () => { x.say("decke/report", { type: "report", session: "s1", seq: 1, uptimeMs: 1, revision: 1, cameras: [], zones: [] }); vi.advanceTimersByTime(250); };
    old();
    const before = x.notified();
    for (let n = 0; n < 4; n++) { x.report(); old(); }
    expect(x.s.view().visionSources![0]!.problem).toMatch(/kam nach Meldung \d+/);
    expect(x.notified()).toBe(before);
  });

  it("antwortet auf Fehler unter error", () => {
    const x = fake();
    x.status();
    x.say("decke/report", "{kaputt");
    expect(x.last("error")).toMatchObject({ type: "error", code: "bad_message" });
    x.report("free", { zones: [{ id: "gibtsnicht", state: "free" }] });
    expect(x.last("error")).toMatchObject({ code: "unknown_zone", seq: 1 });
  });

  it("macht nach 3 s ohne Verbindung alles unbekannt und nennt Ausfall und Rückkehr je einmal", () => {
    const x = fake();
    x.status();
    x.run(3000);
    x.online(false);
    vi.advanceTimersByTime(2000);
    expect(x.occupied()).toBe(false);
    vi.advanceTimersByTime(1500);
    expect(x.occupied()).toBeUndefined();
    expect(x.log).toEqual(["- Kamera-Software „decke“ meldet nichts mehr, ihre Zonen sind unbekannt"]);
    vi.advanceTimersByTime(60_000);
    x.online(true);
    x.status();
    expect(x.log).toHaveLength(1); // der gespeicherte Status allein ist keine Rückkehr
    x.run(1000);
    expect(x.log).toHaveLength(2);
    expect(x.log[1]).toMatch(/^\+ Kamera-Software „decke“ meldet wieder, Ausfall \d+ s$/);
  });

  it("nennt kurze Aussetzer nicht und bei Flattern höchstens einen Eintrag je Minute", () => {
    const x = fake();
    x.status();
    x.run(2000);
    x.say("decke/status", { type: "status", online: false }); // letzter Wille
    expect(x.occupied()).toBeUndefined();
    vi.advanceTimersByTime(1000);
    x.status();
    x.run(2000);
    expect(x.log).toEqual([]);
    for (let n = 0; n < 30; n++) { vi.advanceTimersByTime(5000); x.run(5000); } // fünf Minuten
    expect(x.log.length).toBeGreaterThan(2);
    expect(x.log.length).toBeLessThanOrEqual(6);
  });

  it("kennt Quellen gelöschter Zugänge nicht mehr, ein neuer gleichen Namens bekommt seine config", () => {
    let names = ["decke"];
    const x = fake({ accounts: () => names });
    x.status("fremd");
    expect(x.sent).toEqual([]);
    x.status();
    x.run(2000);
    expect(x.s.view().visionSources).toHaveLength(1);
    names = [];
    x.say("decke/status", ""); // der Broker räumt auf
    vi.advanceTimersByTime(250);
    expect(x.occupied()).toBeUndefined();
    expect(x.s.view().visionSources).toBeUndefined();
    x.locos.push({ address: 5 });
    vi.advanceTimersByTime(5000);
    expect(x.count("config")).toBe(1);
    expect(x.log).toEqual([]);
    names = ["decke"];
    vi.advanceTimersByTime(250);
    x.status();
    expect(x.count("config")).toBe(2);
  });

  it("vergisst bei einem fremden Broker eine Quelle, deren Status gelöscht wurde", () => {
    const x = fake();
    x.status();
    x.run(2000);
    x.say("decke/status", "");
    expect(x.occupied()).toBeUndefined();
    expect(x.s.view().visionSources).toBeUndefined();
    vi.advanceTimersByTime(5000);
    expect(x.log).toEqual([]);
    x.status();
    x.run(2000);
    expect(x.count("config")).toBe(2);
    expect(x.occupied()).toBe(false);
  });

  it("rechnet die Zeit des letzten Reports in Uhrzeit um", () => {
    const x = fake();
    x.status();
    x.report();
    const at = Date.now();
    vi.advanceTimersByTime(2000);
    expect(x.s.view().visionSources![0]!.lastReportAt).toBe(at);
  });

  it("fügt ohne Zonen und Quellen nichts hinzu", () => {
    expect(fake({ zoneList: [], accounts: () => [] }).s.view()).toEqual({});
  });

  it("fängt eigene Fehler, meldet sie einmal und hält die Zonen dabei unbekannt", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = false;
    const x = fake({ accounts: () => { if (broken) throw new Error("kaputt"); return ["decke"]; } });
    x.status();
    x.run(2000);
    expect(x.occupied()).toBe(false);
    broken = true;
    x.run(1000);
    expect(x.occupied()).toBeUndefined();
    expect(x.s.view().cameraZones).toEqual([{ id: "gleis1", mode: "occupancy", locos: [] }]);
    expect(x.log.filter((l) => l.includes("Fehler"))).toEqual(["- Fehler in der Auswertung, die Zonen sind so lange unbekannt (kaputt)"]);
    broken = false;
    x.run(7000); // nach einem Fehler braucht es einen neuen Nachweis der Pünktlichkeit
    expect(x.occupied()).toBe(false);
  });

  it("meldet eine zweite Störung wieder: sofort mit anderem Text, sonst nach einer Stunde", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fault = "";
    const x = fake({ accounts: () => { if (fault) throw new Error(fault); return ["decke"]; } });
    const during = (text: string) => { fault = text; vi.advanceTimersByTime(1000); fault = ""; vi.advanceTimersByTime(1000); return x.log.length; };
    expect(during("Meldung 1")).toBe(1);
    expect(during("Meldung 2")).toBe(1); // nur die Zahl ist anders
    expect(during("anders")).toBe(2);
    expect(during("Meldung 3")).toBe(2);
    vi.advanceTimersByTime(3_600_000);
    expect(during("Meldung 4")).toBe(3);
  });

  it("wirft auch bei einer Zuordnung nie und sendet nach dem Schließen nichts mehr", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let layout = (): Layout => { throw new Error("kaputt"); };
    const x = fake({ layout: () => layout() });
    x.status(); x.report();
    x.s.assign(23, "b1");
    expect(x.log).toHaveLength(1);
    layout = () => ({ cols: 1, rows: 1, routes: [], tiles: [{ id: "a", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "gleis1" } }], blocks: [{ id: "b1", name: "B", tileIds: ["a"] }] });
    x.s.close();
    x.s.assign(23, "b1");
    expect(x.count("assign")).toBe(0);
  });

  const oneBlock = { cols: 1, rows: 1, routes: [], tiles: [{ id: "a", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "gleis1" } }], blocks: [{ id: "b1", name: "B", tileIds: ["a"] }] } as Layout;

  it("lässt 3 s Schweigen bei jeder Abfrage gelten, nicht erst im nächsten Takt", () => {
    const x = fake({ layout: () => oneBlock });
    x.status();
    x.run(2000);
    vi.advanceTimersByTime(10);
    x.report(); // 10 ms nach einem Takt
    vi.advanceTimersByTime(2999);
    expect(x.occupied()).toBe(false);
    const before = x.notified();
    vi.advanceTimersByTime(1);
    expect(x.s.view()).toMatchObject({ cameraZones: [{ id: "gleis1", locos: [] }], visionSources: [{ online: false }] });
    expect(x.occupied()).toBeUndefined();
    expect(x.notified()).toBe(before); // eine Abfrage meldet nichts
    // Die Sicherung lehnt damit ab, was sie 50 ms vorher noch erlaubt hätte.
    const live = { turnouts: {}, extAccessories: {}, rmbus: [], loconetDetectors: [], canDetectors: [], ...x.s.view() };
    expect(new Interlocking({ ...oneBlock, routes: [{ id: "r", name: "R", to: "b1", steps: [] }] }).request("r", live, 0)).toMatchObject({ ok: false });
    vi.advanceTimersByTime(250);
    expect(x.notified()).toBeGreaterThan(before);
  });

  it("lässt nichts frei, wenn die Verbindung eine Meldung der Quelle verwarf", () => {
    for (const what of ["report", "status"]) {
      const x = fake({ changed: () => {} });
      const publish = () => { x.s.published(x.s.view()); return x.occupied(); };
      x.status();
      x.run(2000);
      expect(x.occupied()).toBe(false);
      x.drop(`tor/${what}`);
      x.drop("decke/config/x");
      expect(x.occupied()).toBe(false);
      x.drop(`decke/${what}`);
      expect(x.occupied()).toBeUndefined();
      x.report("free");
      expect(publish()).toBeUndefined();
      expect(publish()).toBeUndefined();
      x.run(7000);
      expect(publish()).toBe(false);
    }
  });

  it("zeigt eine kurz unbekannte Zone so lange unbekannt, bis eine Zustandsmeldung damit hinausging", () => {
    let wanted = 0;
    const x = fake({ changed: () => { wanted++; } });
    const publish = () => { const v = x.s.view(); x.s.published(v); return v.cameraZones![0]!.occupied; };
    x.status();
    x.report("occupied");
    expect(publish()).toBe(true);
    wanted = 0;
    // Drei Reports aus einem Lesevorgang: Die Zone fehlt und ist gleich wieder da.
    x.report("occupied", { zones: [] });
    x.report("occupied");
    x.report("occupied");
    expect(x.occupied()).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(x.occupied()).toBeUndefined();
    expect(wanted).toBeGreaterThan(0);
    x.s.published({ cameraZones: [{ id: "gleis1", mode: "occupancy", occupied: true, locos: [] }] }); // ein älterer Stand zählt nicht
    expect(x.occupied()).toBeUndefined();
    wanted = 0;
    expect(publish()).toBeUndefined();
    expect(x.occupied()).toBe(true);
    expect(wanted).toBe(1); // auch die Rückkehr wird gemeldet
    expect(publish()).toBe(true);
    x.report("occupied");
    expect(wanted).toBe(1);
  });

  it("hält die Lok des Fahrautomaten auch dann an, wenn der Ausfall mit dem nächsten Report schon vorbei ist", () => {
    const tile = (id: string, x: number) => ({ id, x, y: 0, kind: "straight", rot: 0, feedback: { bus: "camera", zone: id } });
    const layout = { cols: 2, rows: 1, tiles: [tile("gleis1", 0), tile("gleis2", 1)], blocks: ["gleis1", "gleis2"].map((id) => ({ id, name: id, tileIds: [id] })), routes: [{ id: "r", name: "R", from: "gleis1", to: "gleis2", steps: [] }] } as unknown as Layout;
    const il = new Interlocking(layout), speeds: number[] = [];
    const driver = new AutoDriver({ layout: () => layout, routeStatus: (id) => il.states().find((r) => r.routeId === id)?.status, routeBlocks: (id) => il.routeBlocks(id), drive: (_a, v) => { speeds.push(v); } });
    const x = fake({ changed: () => {}, zoneList: [zone("gleis1"), zone("gleis2")] });
    const live = () => ({ connected: true, turnouts: {}, extAccessories: {}, rmbus: [], loconetDetectors: [], canDetectors: [], ...x.s.view() });
    const publish = () => { const s = live(); il.step(live(), 0); driver.onState(s); x.s.published(s); };
    const say = (a: string, b?: string) => x.report("", { zones: [{ id: "gleis1", state: a }, ...(b ? [{ id: "gleis2", state: b, confidence: 1, basis: "seen" }] : [])] });
    x.status();
    for (let n = 0; n < 5; n++) { say("occupied", "free"); vi.advanceTimersByTime(500); publish(); }
    expect(il.request("r", live(), 0)).toMatchObject({ ok: true });
    driver.assign({ trainId: "t", address: 23, routeId: "r", forward: true, speed: 60, stopDelayMs: 1000 });
    for (let n = 0; n < 3; n++) publish();
    expect(speeds).toEqual([60]);
    say("occupied"); // die Zielzone fehlt …
    say("occupied", "occupied"); // … und ist im selben Lesevorgang wieder da
    publish();
    expect(speeds).toEqual([60, 0]);
    publish();
    expect(x.occupied("gleis2")).toBe(true);
  });

  it("merkt sich auch einen Ausfall, den erst die nächste Meldung aufdeckt", () => {
    const x = fake({ changed: () => {} });
    x.status();
    x.report("occupied");
    x.s.published(x.s.view());
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 3500); // der Takt hinkt hinterher
    x.report("occupied");
    expect(x.occupied()).toBeUndefined();
    x.s.published(x.s.view());
    expect(x.occupied()).toBe(true);
  });

  /** Volle Platte; wie im Original bleibt danach kein Zeitgeber zurück. */
  const refuse = (f: JsonFile<unknown>): never => { clearTimeout((f as unknown as { timer: NodeJS.Timeout }).timer); throw new Error("voll"); };

  it("sendet keine config, solange sich ihre revision nicht speichern lässt, und versucht es alle 5 s", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const file = path.join(dir, "vision.json");
    writeFileSync(file, '{"revision":2000000000000}');
    const real = JsonFile.prototype.flush;
    let full = true, tries = 0;
    vi.spyOn(JsonFile.prototype, "flush").mockImplementation(function (this: JsonFile<unknown>) { tries++; if (full) return refuse(this); real.call(this); });
    for (let n = 0; n < 2; n++) {
      const a = fake({ file });
      a.status();
      a.report("occupied", { revision: 2000000000001 });
      vi.advanceTimersByTime(4000);
      expect([a.count("config"), a.occupied()]).toEqual([0, undefined]);
      expect(tries).toBe(1);
      tries = 0;
      a.s.close();
    }
    const x = fake({ file });
    x.status();
    vi.advanceTimersByTime(20_500);
    expect(tries).toBe(5);
    full = false;
    vi.advanceTimersByTime(5000);
    expect(tries).toBe(6);
    expect(x.last("config")!.revision).toBeGreaterThan(2000000000000);
    expect(JSON.parse(readFileSync(file, "utf8")).revision).toBeGreaterThan(x.last("config")!.revision);
    x.run(2000);
    expect(x.occupied()).toBe(false);
    for (let n = 0; n < 50; n++) { x.zones.save({ id: "gleis1", name: `n${n}` }); }
    expect(tries).toBe(6); // geschrieben wird selten
  });

  it("macht die Zonen unbekannt, wenn sich mitten im Betrieb keine revision mehr speichern lässt", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const x = fake({ file: path.join(dir, "vision.json") });
    x.status();
    x.run(2000);
    expect(x.occupied()).toBe(false);
    vi.spyOn(JsonFile.prototype, "flush").mockImplementation(function (this: JsonFile<unknown>) { refuse(this); });
    for (let n = 0; n < 1100; n++) x.zones.save({ id: "gleis1", name: `n${n}` });
    expect(x.count("config")).toBeLessThan(1100);
    expect(x.occupied()).toBeUndefined();
  });

  it("setzt beim Nothalt die Fahrstufen für drive sofort auf 0", () => {
    const x = fake();
    for (const address of [23, 3]) x.s.onLoco({ address, speed: 40, forward: false, emergencyStop: false });
    x.status();
    vi.advanceTimersByTime(250);
    x.s.halt(23);
    vi.advanceTimersByTime(250);
    expect(x.last("drive")!.locos).toEqual([{ address: 23, speed: 0, forward: false }]);
    x.s.halt();
    x.status(); // wer sich jetzt anmeldet, bekommt keine alte Fahrstufe
    vi.advanceTimersByTime(250);
    expect(x.last("drive")!.locos).toEqual([{ address: 23, speed: 0, forward: false }, { address: 3, speed: 0, forward: false }]);
    const before = x.count("drive");
    x.s.halt();
    vi.advanceTimersByTime(250);
    expect(x.count("drive")).toBe(before);
  });

  it("schickt eine Zuordnung nicht an eine Quelle, der eine andere die Kamera abgenommen hat", () => {
    const x = fake({ layout: () => oneBlock });
    x.status("a"); x.report("free", {}, "a");
    vi.advanceTimersByTime(3500);
    x.status("b"); x.report("free", { seq: 1 }, "b");
    x.status("a"); // wieder da, aber ohne Report
    x.s.assign(23, "b1");
    expect([x.count("assign", "a"), x.count("assign", "b")]).toEqual([0, 1]);
  });

  it("schickt eine Zuordnung mit allen Zonen des Blocks an die Quelle, die sie hält", () => {
    const tile = (id: string, z?: string) => ({ id, x: 0, y: 0, kind: "straight", rot: 0, ...(z ? { feedback: { bus: "camera", zone: z } } : {}) });
    const layout = { cols: 1, rows: 1, routes: [], tiles: [tile("a", "gleis1"), tile("b", "gleis2"), tile("c", "gleis1"), tile("d", "fern"), tile("e", "gleis3")], blocks: [{ id: "b1", name: "B", tileIds: ["a", "b", "c", "d"] }, { id: "b2", name: "C", tileIds: ["e"] }] } as unknown as Layout;
    const x = fake({ layout: () => layout, zoneList: [zone("gleis1"), zone("gleis2"), zone("gleis3"), zone("fern", { cameraId: "cam2" })] });
    x.status(); x.report();
    x.status("tor"); x.report("free", { cameras: [{ id: "cam2", ok: true, ageMs: 0 }, { id: "cam1", ok: true, ageMs: 0 }] }, "tor"); // cam1 gehört „decke“
    x.s.assign(23, "b1");
    expect(x.last("assign")).toEqual({ type: "assign", address: 23, zones: ["gleis1", "gleis2"] });
    expect(x.last("assign", "tor")).toEqual({ type: "assign", address: 23, zones: ["fern"] });
    x.s.assign(23, "gibtsnicht");
    expect(x.count("assign")).toBe(1);
  });

  it("meldet einen Fehler beim Zuordnen, die Zonen gelten weiter", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const x = fake({ layout: () => { throw new Error("kaputt"); } });
    x.status();
    x.run(2000);
    expect(x.occupied()).toBe(false);
    expect(() => x.s.assign(23, "b1")).not.toThrow();
    expect(x.occupied()).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(x.log.filter((l) => l.includes("kaputt"))).toEqual([expect.stringContaining("Lok 23 nicht zugeordnet")]);
    x.s.assign(24, "b1");
    expect(error).toHaveBeenCalledTimes(1); // derselbe Fehler nicht noch einmal
  });
});

/* ---------- mit echtem Broker ---------- */
describe("Dienst mit echtem Broker", () => {
  const open: { close(): unknown }[] = [];
  afterEach(async () => { for (const c of open.splice(0).reverse()) await c.close(); });
  const keep = <C extends { close(): unknown }>(c: C) => { open.push(c); return c; };
  const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
  const wait = <R>(f: () => R) => vi.waitFor(f, { timeout: 10_000, interval: 20 });

  async function setup(o: Parameters<typeof service>[1] = {}) {
    const broker = keep(new MqttBroker({ addresses: () => [], restartMs: [50] }));
    await broker.configure({ mode: "local", port: await freePort() });
    const link = keep(new MqttLink(broker, { retryMs: [50] }));
    const x = service(link, { accounts: () => broker.names(), ...o });
    const { password } = broker.add("decke", "vision");
    const login = { url: `mqtt://127.0.0.1:${broker.view().port}`, username: "decke", password };
    const camera = (more: Partial<ConstructorParameters<typeof VisionSimulator>[0]> = {}) => keep(new VisionSimulator({ ...login, reconnectMs: 50, ...more }));
    await wait(() => expect(link.connected).toBe(true));
    return { ...x, broker, link, camera, login: () => login };
  }

  it("macht aus der Kamera-Software einen Melder: frei, belegt mit Lok, letzter Wille", async () => {
    const x = await setup();
    x.s.onLoco({ address: 23, speed: 40, forward: true, emergencyStop: false });
    const cam = x.camera();
    await wait(() => expect(x.occupied()).toBe(false));
    expect(cam.config).toMatchObject({ zones: [{ id: "gleis1" }], reportMs: 500 });
    await wait(() => expect(cam.drives[0]).toEqual([{ address: 23, speed: 40, forward: true }]));
    cam.set("gleis1", "occupied", 23);
    await wait(() => expect(x.s.view().cameraZones).toEqual([{ id: "gleis1", mode: "occupancy", occupied: true, locos: [{ address: 23, direction: "forward" }] }]));
    expect(x.s.view().visionSources).toMatchObject([{ name: "decke", online: true, cameras: [{ id: "cam1", ok: true }] }]);
    cam.kill();
    await wait(() => expect(x.occupied()).toBeUndefined());
    expect(x.s.view().visionSources).toMatchObject([{ online: false }]);
  }, 20_000);

  it("findet nach einem Neustart des Brokers von selbst zurück, mit neuer revision", async () => {
    const x = await setup();
    const cam = x.camera();
    await wait(() => expect(x.occupied()).toBe(false));
    const { revision } = cam.config!;
    x.broker.crashForTest();
    await wait(() => expect(cam.config!.revision).toBeGreaterThan(revision));
    await wait(() => expect(x.link.connected).toBe(true));
    await wait(() => expect(x.occupied()).toBe(false));
  }, 30_000);

  it("macht zu spät ankommende und ausbleibende Reports nie zu „frei“", async () => {
    const x = await setup();
    const cam = x.camera();
    cam.lateMs = 2500;
    await wait(() => expect(x.s.view().visionSources?.[0]?.problem).toBeTruthy());
    await new Promise((r) => setTimeout(r, 2500));
    expect(x.occupied()).toBeUndefined();
    cam.lateMs = 0;
    await wait(() => expect(x.occupied()).toBe(false));
    cam.hang = true;
    await wait(() => expect(x.occupied()).toBeUndefined());
  }, 40_000);

  it("macht nichts frei, wenn der Broker dazwischen einen zu großen Report verwarf", async () => {
    const x = await setup();
    const { username, password, url } = x.login();
    const c = await mqtt.connectAsync(url, { username, password, reconnectPeriod: 0 });
    keep({ close: () => c.endAsync(true) });
    let revision = 0, seq = 0;
    c.on("message", (_t, m) => { revision = JSON.parse(String(m)).revision; });
    await c.subscribeAsync(T("decke/config"));
    await c.publishAsync(T("decke/status"), JSON.stringify({ type: "status", online: true, version: 1, session: "s" }), { qos: 1 });
    await wait(() => expect(revision).toBeGreaterThan(0));
    const start = performance.now();
    const report = async (at: number, state: string, more = {}) => {
      await new Promise((r) => setTimeout(r, start + at - performance.now()));
      await c.publishAsync(T("decke/report"), JSON.stringify({ type: "report", session: "s", seq: ++seq, uptimeMs: performance.now(), revision, cameras: [{ id: "cam1", ok: true, ageMs: 0 }], zones: [{ id: "gleis1", state, confidence: 1, basis: "seen" }], ...more }), { qos: 1 });
    };
    await report(0, "free");
    await report(500, "occupied", { vehicles: "x".repeat(70_000) });
    await report(1050, "free");
    await wait(() => expect(x.s.view().visionSources![0]!.lastReportAt).toBeGreaterThan(Date.now() - 300));
    expect(x.broker.view().devices[0]!.refused).toMatchObject({ tooBig: true });
    expect(x.occupied()).toBeUndefined();
    await report(1600, "free");
    await report(2650, "free");
    await wait(() => expect(x.occupied()).toBe(false));
  }, 20_000);

  it("bringt 100 Zonen mit 20 Punkten und 1000 Loks in einer config unter", async () => {
    const points = Array.from({ length: 20 }, (_, i): [number, number] => [0.5 + 0.4567 * Math.cos(i * Math.PI / 10), 0.5 + 0.4567 * Math.sin(i * Math.PI / 10)]);
    const zoneList = Array.from({ length: 100 }, (_, i) => zone(`zone${String(i).padStart(20, "0")}`, { name: "Ü".repeat(40), polygon: points }));
    const many = Array.from({ length: 1000 }, (_, i) => ({ address: 9999 - i, name: "ß".repeat(40) }));
    const x = await setup({ zoneList, locos: () => many });
    const cam = x.camera();
    await wait(() => expect(cam.config?.zones).toHaveLength(100));
    expect(cam.config!.zones[0]!.polygon).toHaveLength(20);
    expect(cam.config!.locos[0]).toEqual(many[0]);
    await wait(() => expect(x.occupied(zoneList[99]!.id)).toBe(false));
  }, 20_000);
});
