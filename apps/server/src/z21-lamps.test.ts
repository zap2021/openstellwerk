import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import { cmd, type Layout } from "@openstellwerk/protocol";
import { EMPTY_SCENERY, validateScenery, type Light, type Output, type Scenery } from "@openstellwerk/scenery";
import { SignalBox } from "./layout.js";
import { LightEngine } from "./lighting.js";
import { SceneryStore } from "./scenery.js";
import { Station } from "./station.js";
import { assertNotLamp, checkLampAddresses, lampAt, Z21LampDriver } from "./z21-lamps.js";

const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Bedingung nicht erfüllt: ${ok}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const pause = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const failure = (f: () => unknown) => { try { f(); } catch (e) { return { status: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; } return undefined; };

const turnout = (address: number, invert?: boolean): Output => ({ type: "turnout", address, ...(invert === undefined ? {} : { invert }) });
const halle: Light = { id: "halle", objectId: "h1", name: "Halle", output: turnout(41) };
const buero: Light = { id: "buero", objectId: "h1", name: "Büro", output: { type: "ext", address: 7, on: 30, off: 4 } };
const plan = (lights: Light[] = [halle, buero], rev = 0): Scenery => ({
  ...structuredClone(EMPTY_SCENERY), rev, lights,
  objects: [{ id: "h1", levelId: "oben", kind: "hall", name: "Werkstatt", x: 50, y: 40, z: 0, rot: 0, w: 24, d: 14 }, { id: "h2", levelId: "oben", kind: "house", x: 90, y: 40, z: 0, rot: 0, w: 12, d: 10 }],
});
const diagram = (address?: number): Layout => ({ cols: 10, rows: 5, routes: [], tiles: address === undefined ? [] : [{ id: "w1", x: 0, y: 0, kind: "turnoutLeft", rot: 0, address }] });

/** Zentrale, Stellwerk und Licht wie im Server. `sent` sammelt „Adresse=Wert“. */
async function setup(lights?: Light[], layoutFile?: string) {
  const sim = new Z21Simulator(), station = new Station();
  await sim.listen(0, "127.0.0.1");
  const { port } = sim.socket.address() as AddressInfo;
  const box = new SignalBox(station, layoutFile, 5);
  const scenery = new SceneryStore();
  scenery.check = (next, before) => checkLampAddresses(next, before, box.addresses());
  scenery.save(plan(lights));
  const told = vi.fn();
  const driver: Z21LampDriver = new Z21LampDriver(box, station, () => { told(); engine.statusChanged(); });
  const engine: LightEngine = new LightEngine({ scenery, drivers: { turnout: driver, ext: driver }, views: () => [] });
  engine.apply();
  const sent: string[] = [];
  const setTurnout = station.setTurnout.bind(station), setExt = station.setExtAccessory.bind(station);
  station.setTurnout = (a, o) => { sent.push(`turnout:${a}=${o}`); setTurnout(a, o); };
  station.setExtAccessory = (a, v) => { sent.push(`ext:${a}=${v}`); setExt(a, v); };
  onTestFinished(() => { engine.close(); station.client.disconnect(); sim.close(); });
  /** Was seit dem letzten Aufruf gesendet wurde, wenn nichts mehr kommt. */
  const settled = async () => { await pause(); return sent.splice(0); };
  const status = (id: string) => { const { status, message } = engine.view().lights[id]!; return { status, message }; };
  return { sim, station, box, scenery, driver, engine, told, sent, settled, status, connect: () => station.connect("127.0.0.1", port) };
}

describe("Z21LampDriver", () => {
  it("setzt invert und die ext-Werte on/off um", async () => {
    const { engine, settled, connect } = await setup([halle, { ...halle, id: "tor", name: "Tor", output: turnout(42, true) }, buero]);
    await connect();
    expect(await settled()).toEqual(["turnout:41=0", "turnout:42=1", "ext:7=4"]);
    engine.set(["halle", "tor", "buero"], { on: true });
    expect(await settled()).toEqual(["turnout:41=1", "turnout:42=0", "ext:7=30"]);
  });

  it("sendet unveränderte Lampen nicht noch einmal", async () => {
    const { engine, settled, connect } = await setup();
    await connect();
    await settled();
    engine.set(["halle"], { on: true });
    expect(await settled()).toEqual(["turnout:41=1"]);
    engine.set(["halle"], { on: true, bri: 20 }); // Helligkeit kennt der Decoder nicht
    engine.apply();
    expect(await settled()).toEqual([]);
  });

  it("sendet alles neu nach connected, resync und nach dem Einschalten der Gleisspannung", async () => {
    const { engine, station, settled, connect } = await setup();
    const all = ["turnout:41=1", "ext:7=4"];
    engine.set(["halle"], { on: true });
    await connect();
    expect(await settled()).toEqual(all);
    await connect(); // auch eine andere Zentrale oder die Demo
    expect(await settled()).toEqual(all);
    station.emit("resync");
    expect(await settled()).toEqual(all);
    station.setPower(true); // der Simulator beginnt ohne Gleisspannung
    await until(() => station.snapshot().power === "on");
    expect(await settled()).toEqual(all);
    station.setPower(true);
    expect(await settled()).toEqual([]);
    station.emergencyStop();
    await until(() => station.snapshot().power === "emergencyStop");
    expect(await settled()).toEqual([]);
    station.setPower(true);
    await until(() => station.snapshot().power === "on");
    expect(await settled()).toEqual(all);
  });

  it("meldet offline ohne Verbindung und holt den Stand nach", async () => {
    const { sim, engine, station, settled, status, told, connect } = await setup();
    sim.power = "on";
    expect(status("halle")).toEqual({ status: "offline", message: "Keine Verbindung zur Zentrale" });
    await connect();
    expect(status("halle")).toEqual({ status: "ok" });
    expect(told).toHaveBeenCalledTimes(1);
    await settled();
    station.client.disconnect();
    expect(status("halle").status).toBe("offline");
    expect(told).toHaveBeenCalledTimes(2);
    engine.set(["halle"], { on: true });
    expect(await settled()).toEqual([]);
    await connect();
    expect(status("halle").status).toBe("ok");
    expect(await settled()).toEqual(["turnout:41=1", "ext:7=4"]);
  });

  it("gilt ohne Gleisspannung nicht als an und sagt warum, bei Nothalt schon", async () => {
    const { sim, engine, station, box, settled, status, told, connect } = await setup();
    engine.set(["halle"], { on: true });
    sim.power = "on";
    await connect();
    await until(() => station.snapshot().power === "on");
    await settled();
    told.mockClear();
    const { rev } = engine;
    station.setPower(false);
    await until(() => station.snapshot().power === "off");
    expect(status("halle")).toEqual({ status: "offline", message: "Gleisspannung aus" });
    expect(told).toHaveBeenCalledTimes(1); // offene Browser laden neu
    expect(engine.rev).toBeGreaterThan(rev);
    box.save(diagram(41));
    expect(status("halle").status).toBe("conflict"); // der Grund, den nur der Bediener beheben kann, geht vor
    box.save(diagram());
    await settled();
    station.setPower(true);
    await until(() => station.snapshot().power === "on");
    expect(status("halle")).toEqual({ status: "ok" });
    expect(await settled()).toEqual(["turnout:41=1", "ext:7=4"]);
    station.emergencyStop();
    await until(() => station.snapshot().power === "emergencyStop");
    expect(status("halle")).toEqual({ status: "ok" }); // Loks stehen, die Spannung bleibt am Gleis
  });

  it.each([["shortCircuit", "Kurzschluss, keine Gleisspannung"], ["programming", "Programmiermodus, keine Gleisspannung"]] as const)("nennt den Grund bei %s", async (power, message) => {
    const { sim, station, status, connect } = await setup();
    sim.power = "on";
    await connect();
    await until(() => station.snapshot().power === "on");
    station.client.emit("message", { type: "trackPower", state: power });
    expect(status("halle")).toEqual({ status: "offline", message });
  });

  it("gilt als ok, solange die Zentrale ihre Gleisspannung noch nicht gemeldet hat", async () => {
    const { station, status, connect } = await setup();
    await connect();
    (station as unknown as { power?: string }).power = undefined;
    station.notify();
    expect(status("halle")).toEqual({ status: "ok" });
  });

  it("schaltet eine Lampe nicht, deren Adresse das Gleisbild benutzt", async () => {
    const { sim, engine, box, settled, status, told, connect } = await setup();
    sim.power = "on";
    box.save(diagram(41));
    expect(status("halle")).toEqual({ status: "conflict", message: "Adresse belegt" });
    expect(status("buero").status).toBe("offline"); // ext:7 hat mit Weiche 7 nichts zu tun
    await connect();
    engine.set(["halle"], { on: true });
    expect(await settled()).toEqual(["ext:7=4"]);
    told.mockClear();
    box.save(diagram(43)); // Adresse wieder frei: die Lampe bekommt ihren Stand
    expect(told).toHaveBeenCalledTimes(1);
    expect(status("halle")).toEqual({ status: "ok" });
    expect(await settled()).toEqual(["turnout:41=1"]);
    box.save(diagram(41));
    expect(status("halle").status).toBe("conflict");
    engine.set(["halle"], { on: false });
    expect(await settled()).toEqual([]);
  });

  it("sendet nichts mehr für Lampen, die aus dem Plan genommen sind, auch nichts Wartendes", async () => {
    const lights = Array.from({ length: 10 }, (_, n): Light => ({ id: `l${n}`, objectId: "h1", name: `L${n}`, output: turnout(100 + n) }));
    const { scenery, settled, connect } = await setup(lights);
    await connect();
    scenery.save(plan(lights.slice(0, 2), 1));
    expect((await settled()).filter((s) => !/turnout:10[01]=/.test(s))).toEqual([]);
    scenery.save(plan(lights.slice(0, 3), 2));
    expect(await settled()).toEqual(["turnout:102=0"]);
  });

  it("sendet beim Schließen nichts", async () => {
    const { engine, station, settled, connect } = await setup();
    engine.set(["halle"], { on: true });
    await connect();
    await settled();
    engine.set(["halle"], { on: false });
    await settled();
    engine.set(["buero"], { on: true });
    await settled();
    engine.close();
    station.emit("resync");
    engine.apply();
    expect(await settled()).toEqual([]);
  });
});

describe("Adressen", () => {
  it("nennt Haus und Raum zu einer Adresse", () => {
    const s = plan([halle, buero, { id: "x", objectId: "h2", name: "Küche", output: turnout(9) }, { id: "y", objectId: "h2", name: "Bad" }]);
    expect([lampAt(s, "turnout:41"), lampAt(s, "ext:7"), lampAt(s, "ext:41"), lampAt(s, "turnout:9")]).toEqual(["Werkstatt: Halle", "Werkstatt: Büro", undefined, "Haus: Küche"]);
  });

  it("lehnt eine neu eingetragene belegte Adresse mit 400 ab, eine schon vorhandene nicht", async () => {
    const { box, scenery } = await setup([halle]);
    box.save(diagram(50));
    const taken = failure(() => scenery.save(plan([halle, { ...buero, output: turnout(50) }], 1)));
    expect(taken).toEqual({ status: 400, message: "Adresse 50 für die Lampe „Werkstatt: Büro“ benutzt schon das Gleisbild. Bitte eine freie Adresse eintragen." });
    expect(failure(() => scenery.save(plan([{ ...halle, output: turnout(50) }], 1)))?.status).toBe(400);
    expect(scenery.get().lights).toEqual([halle]);
    box.save(diagram(41)); // das Gleisbild kam nach der Lampe
    expect(scenery.save(plan([{ ...halle, name: "Große Halle" }], 1)).rev).toBe(2);
    // dieselbe Adresse an einem anderen Licht ist neu eingetragen
    expect(failure(() => scenery.save(plan([{ ...halle, id: "neu" }], 2)))?.status).toBe(400);
  });

  it("verweigert Direktbefehle auf Lampenadressen mit 409", () => {
    const f = failure(() => assertNotLamp(plan(), new Set(), "turnout", 41));
    expect(f).toEqual({ status: 409, message: "Adresse 41 gehört zur Lampe „Werkstatt: Halle“. Bitte unter „Licht“ schalten." });
    expect(failure(() => assertNotLamp(plan(), new Set(), "ext", 7))?.message).toMatch(/Werkstatt: Büro.*Licht/);
    expect(failure(() => assertNotLamp(plan(), new Set(), "ext", 41))).toBeUndefined();
  });

  it("lässt Direktbefehle zu, wenn das Gleisbild dieselbe Adresse benutzt", () => {
    expect(failure(() => assertNotLamp(plan(), new Set(["turnout:41"]), "turnout", 41))).toBeUndefined();
  });
});

describe("Schutz fremder Adressen", () => {
  it("keine zulässige Lampe erzeugt das Telegramm für den Nothalt aller Zubehördecoder", () => {
    const lights = (address: number) => plan([{ ...buero, output: { type: "ext", address, on: 1, off: 0 } }]);
    expect(cmd.setExtAccessory(2044, 0)).toEqual(cmd.extAccessoryEStop());
    expect(() => validateScenery(lights(2044))).toThrow(/2043/);
    expect(validateScenery(lights(2043)).lights).toHaveLength(1);
    expect(cmd.setExtAccessory(2043, 0)).not.toEqual(cmd.extAccessoryEStop());
  });

  it("schaltet beim Wiederherstellen nichts, was nur zwischen altem und neuem Stand frei scheint", async () => {
    const { box, scenery, driver, engine, settled, status, connect } = await setup([halle]);
    box.save(diagram(41));
    engine.set(["halle"], { on: true });
    await connect();
    expect(status("halle").status).toBe("conflict");
    await settled();
    driver.hold(() => { box.save(diagram()); scenery.replaceAll(plan([{ ...halle, output: turnout(55) }])); });
    expect(await settled()).toEqual(["turnout:55=1"]);
  });

  it("schaltet bei beschädigtem Gleisbild keine Lampe, bis wieder eines gespeichert ist", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lampen-")), file = path.join(dir, "layout.json");
    writeFileSync(file, '{"cols":10,"tiles":[{"id":"w1"');
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const { engine, box, settled, status, connect } = await setup([halle], file);
    engine.set(["halle"], { on: true });
    await connect();
    expect(await settled()).toEqual([]);
    expect(status("halle")).toMatchObject({ status: "offline", message: expect.stringMatching(/Gleisbild beschädigt/) });
    box.queueLamp({ type: "turnout", address: 41, output: 1 });
    expect(await settled()).toEqual([]);
    box.save(diagram(12));
    expect(await settled()).toEqual(["turnout:41=1"]);
    expect(status("halle").message).toBe("Gleisspannung aus"); // gesperrt ist sie nicht mehr
  });
});
