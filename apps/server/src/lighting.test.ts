import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SCENERY, type Light, type Output, type Scenery } from "@openstellwerk/scenery";
import { JsonFile } from "./json-file.js";
import { DeviceStore, LightEngine, mixRgb, registerLightingRoutes } from "./lighting.js";
import { registerAuth } from "./auth.js";
import { requiredRole } from "./roles.js";
import { UserStore } from "./users.js";
import { SceneryStore } from "./scenery.js";
import { WledSimulator } from "./wled-simulator.js";
import { WledDriver, type LightDriver, type LightTarget } from "./wled.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "lighting-")); cleanup.push(() => rmSync(d, { recursive: true, force: true })); return d; };
const tick = () => new Promise((r) => setImmediate(r));
async function until(ok: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`Bedingung nicht erfüllt: ${ok}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const statusOf = (f: () => unknown) => { try { f(); } catch (e) { return (e as { statusCode?: number }).statusCode; } return undefined; };

const wled = (from: number, to: number, deviceId = "d1"): Output => ({ type: "wled", deviceId, leds: [[from, to]] });
/** Rathaus mit Saal, Büro und Keller (ohne Anschluss), Werkstatt mit Halle. */
const LIGHTS: Light[] = [
  { id: "saal", objectId: "h1", name: "Saal", output: wled(0, 1) },
  { id: "buero", objectId: "h1", name: "Büro", output: wled(2, 2), color: "#ff0000" },
  { id: "keller", objectId: "h1", name: "Keller" },
  { id: "halle", objectId: "h2", name: "Halle", output: wled(3, 3) },
];
const plan = (lights = LIGHTS, rev = 0): Scenery => ({
  ...structuredClone(EMPTY_SCENERY), rev, lights,
  objects: ["h1", "h2"].map((id, n) => ({ id, levelId: "oben", kind: "house", x: 50 * n, y: 40, z: 0, rot: 0, w: 20, d: 13 })),
});

function setup(o: { stateFile?: string; lights?: Light[] } = {}) {
  const scenery = new SceneryStore();
  scenery.save(plan(o.lights));
  const applied: LightTarget[][] = [];
  const driver: LightDriver = { apply: vi.fn((t: LightTarget[]) => { applied.push(t); }), status: () => ({ status: "ok" }), close: vi.fn() };
  const changed = vi.fn();
  const engine = new LightEngine({ scenery, drivers: { wled: driver }, views: () => [], stateFile: o.stateFile, changed });
  cleanup.push(() => engine.close());
  const on = () => Object.entries(engine.view().lights).filter(([, l]) => l.on).map(([id]) => id);
  return { scenery, driver, applied, changed, engine, on };
}

describe("LightEngine", () => {
  it("schaltet nur das genannte Licht", () => {
    const { engine, on } = setup();
    expect(engine.view().lights.saal).toEqual({ on: false, bri: 80, status: "ok" });
    engine.set(["saal"], { on: true });
    expect(on()).toEqual(["saal"]);
    engine.set(["saal"], { bri: 30, color: "#00ff00" });
    expect(engine.view().lights.saal).toEqual({ on: true, bri: 30, color: "#00ff00", status: "ok" });
    expect(engine.view().lights.buero).toEqual({ on: false, bri: 80, status: "ok" });
  });

  it("gibt den Treibern immer den ganzen Sollzustand", () => {
    const { engine, applied } = setup();
    engine.set(["buero"], { on: true, bri: 100 });
    engine.set(["halle"], { on: true, bri: 100 });
    expect(applied).toHaveLength(2);
    expect(applied[1]).toEqual([
      { lightId: "saal", output: wled(0, 1), on: false, rgb: [0, 0, 0] },
      { lightId: "buero", output: wled(2, 2), on: true, rgb: [255, 0, 0] }, // Farbe aus dem Plan
      { lightId: "halle", output: wled(3, 3), on: true, rgb: [255, 196, 107] }, // Standardfarbe
    ]);
  });

  it("schaltet ein Haus und alles aus", () => {
    const { engine, on } = setup();
    engine.setObject("h1", true);
    expect(on()).toEqual(["saal", "buero", "keller"]);
    engine.set(["halle"], { on: true });
    engine.setObject("h1", false);
    expect(on()).toEqual(["halle"]);
    engine.allOff();
    expect(on()).toEqual([]);
    expect(statusOf(() => engine.setObject("gibtsnicht", true))).toBe(404);
    expect(statusOf(() => engine.setObject("h1", "ja" as never))).toBe(400);
  });

  it("ändert bei mehreren Lichtern alles oder nichts", () => {
    const { engine, on, applied } = setup();
    expect(statusOf(() => engine.set(["saal", "gibtsnicht"], { on: true }))).toBe(404);
    expect(statusOf(() => engine.set(["saal"], { on: true, bri: 0 }))).toBe(400);
    expect(on()).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("kennzeichnet Räume ohne Anschluss als none und schaltet sie trotzdem", () => {
    const { engine, applied } = setup();
    engine.set(["keller"], { on: true });
    expect(engine.view().lights.keller).toEqual({ on: true, bri: 80, status: "none" });
    expect(applied.at(-1)!.map((t) => t.lightId)).not.toContain("keller");
  });

  it("zeigt Lichter ohne Treiber als nicht erreichbar", () => {
    const { engine, applied } = setup({ lights: [{ id: "l", objectId: "h1", name: "Saal", output: { type: "turnout", address: 5 } }, { id: "m", objectId: "h1", name: "Büro", output: { type: "ext", address: 5, on: 1, off: 0 } }] });
    engine.set(["l"], { on: true });
    expect(engine.view().lights).toEqual({
      l: { on: true, bri: 80, status: "offline" },
      m: { on: false, bri: 80, status: "offline" },
    });
    expect(applied.at(-1)).toEqual([]);
  });

  it("kennzeichnet Räume an gelöschten Geräten", () => {
    const { scenery } = setup();
    const devices = new DeviceStore();
    const driver = new WledDriver({ devices: () => devices.list(), changed: () => {} });
    const engine = new LightEngine({ scenery, drivers: { wled: driver }, views: () => driver.views() });
    cleanup.push(() => engine.close());
    engine.set(["saal"], { on: true });
    expect(engine.view().lights.saal).toEqual({ on: true, bri: 80, status: "error", message: "Gerät fehlt" });
  });

  it("merkt sich den Zustand über einen Neustart und gibt ihn aus", () => {
    const stateFile = path.join(tmp(), "lighting-state.json");
    const a = setup({ stateFile });
    a.engine.set(["buero"], { on: true, bri: 100 });
    a.engine.set(["saal"], { on: true });
    a.engine.set(["saal"], { on: false }); // wieder Vorgabe: steht nicht in der Datei
    a.engine.close();
    expect(JSON.parse(readFileSync(stateFile, "utf8"))).toEqual({ lights: { buero: { on: true, bri: 100 } } });
    const b = setup({ stateFile });
    expect(b.on()).toEqual(["buero"]);
    b.engine.apply();
    expect(b.applied[0]!.find((t) => t.lightId === "buero")).toMatchObject({ on: true, rgb: [255, 0, 0] });
  });

  it.each([['{"lights":{"saal":{"on":tr'], ['{"lights":{"saal":{"on":true,"bri":900}}}'], ["[]"], ["null"]])("startet mit der Vorgabe, wenn die Zustandsdatei unbrauchbar ist: %s", (text) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => log.mockRestore());
    const stateFile = path.join(tmp(), "lighting-state.json");
    writeFileSync(stateFile, text);
    const { engine, on } = setup({ stateFile });
    expect(on()).toEqual([]);
    expect(JsonFile.damagedFiles.has("lighting-state.json")).toBe(true);
    engine.set(["saal"], { on: true });
    expect(on()).toEqual(["saal"]);
  });

  it("vergisst Zustände gelöschter Lichter", () => {
    const stateFile = path.join(tmp(), "lighting-state.json");
    const { engine, scenery, applied, on } = setup({ stateFile });
    engine.set(["saal", "halle"], { on: true });
    const before = engine.rev;
    scenery.save(plan(LIGHTS.filter((l) => l.id !== "saal"), 1));
    expect(engine.rev).toBeGreaterThan(before);
    expect(applied.at(-1)!.map((t) => t.lightId)).toEqual(["buero", "halle"]); // die Planänderung erreicht die Treiber
    scenery.save(plan(LIGHTS, 2));
    expect(on()).toEqual(["halle"]);
    engine.close();
    expect(Object.keys(JSON.parse(readFileSync(stateFile, "utf8")).lights)).toEqual(["halle"]);
  });

  it("lässt beim Schließen das Licht, wie es ist", () => {
    const stateFile = path.join(tmp(), "lighting-state.json");
    const { engine, driver, applied, on } = setup({ stateFile });
    engine.set(["saal"], { on: true });
    expect(existsSync(stateFile)).toBe(false); // wartet noch
    engine.close();
    expect(applied).toHaveLength(1);
    expect(on()).toEqual(["saal"]);
    expect(driver.close).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(stateFile, "utf8")).lights.saal.on).toBe(true);
  });

  it("zählt rev bei jeder Änderung und meldet je Durchlauf einmal", async () => {
    const { engine, changed } = setup();
    const start = engine.rev;
    expect(Math.abs(start - Date.now())).toBeLessThan(5000); // nach einem Neustart eine andere Nummer
    engine.set(["saal"], { on: true });
    engine.statusChanged();
    engine.statusChanged();
    expect(engine.rev).toBe(start + 3);
    expect(engine.view().rev).toBe(start + 3);
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    engine.set(["saal"], { on: true }); // ändert nichts
    expect(engine.rev).toBe(start + 3);
    engine.statusChanged();
    await tick();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("mischt Farbe und Helligkeit", () => {
    expect(mixRgb("#ffc46b", 100)).toEqual([255, 196, 107]);
    expect(mixRgb("#010000", 1)).toEqual([1, 0, 0]);
    expect(mixRgb("#C86400", 50)).toEqual([100, 50, 0]);
  });

  it.each([[{ bri: 0 }], [{ bri: 101 }], [{ bri: "5" }], [{ bri: 5.5 }], [{ on: "ja" }], [{ color: "rot" }], [{}], [null], [[]]])("lehnt %j ab", (patch) => {
    const { engine, on } = setup();
    expect(statusOf(() => engine.set(["saal"], patch as never))).toBe(400);
    expect(on()).toEqual([]);
    expect(engine.view().lights.saal).toEqual({ on: false, bri: 80, status: "ok" });
  });
});

describe("DeviceStore", () => {
  it("speichert, ändert und löscht Geräte und meldet es", () => {
    const file = path.join(tmp(), "lighting.json");
    const s = new DeviceStore(file);
    const saved = vi.fn();
    s.onSaved(saved);
    const d = s.save({ name: " Stadt ", host: " WLED-Stadt.local " });
    expect(d).toEqual({ id: expect.stringMatching(/^[\w-]+$/), name: "Stadt", kind: "wled", host: "wled-stadt.local" });
    expect(s.save({ id: d.id, name: "Dorf" })).toEqual({ ...d, name: "Dorf" });
    JsonFile.flushPending();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ devices: [{ ...d, name: "Dorf" }] });
    expect(new DeviceStore(file).list()).toEqual([{ ...d, name: "Dorf" }]);
    s.remove(d.id);
    expect(s.list()).toEqual([]);
    expect(saved).toHaveBeenCalledTimes(3);
    expect(statusOf(() => s.remove(d.id))).toBe(404);
    expect(statusOf(() => s.save({ id: d.id, name: "x" }))).toBe(404);
  });

  it.each([[{ host: "a" }], [{ name: "x" }], [{ name: " ", host: "a" }], [{ name: "x".repeat(61), host: "a" }], [{ name: "x", host: "a/b" }], [{ name: "x", host: "u:p@a" }], [{ name: "x", host: "a", kind: "mqtt" }]])("lehnt %j ab", (d) => {
    const s = new DeviceStore();
    expect(statusOf(() => s.save(d as never))).toBe(400);
    expect(s.list()).toEqual([]);
  });

  it("lehnt das 17. Gerät und eine doppelte Adresse ab", () => {
    const s = new DeviceStore();
    for (let n = 1; n <= 16; n++) s.save({ name: `ESP ${n}`, host: `10.0.0.${n}` });
    expect(() => s.save({ name: "ESP 17", host: "10.0.0.17" })).toThrow(/16 Geräte/);
    const second = s.list()[1]!;
    expect(() => s.save({ id: second.id, host: "10.0.0.1:80" })).toThrow(/„ESP 1“/); // Port 80 ist die Vorgabe
    expect(s.list()[1]).toEqual(second);
    expect(s.save({ id: second.id, host: "10.0.0.2:81" }).host).toBe("10.0.0.2:81");
    s.remove(second.id);
    expect(() => s.save({ name: "Noch einer", host: "10.0.0.1" })).toThrow(/„ESP 1“/);
    expect(s.list()).toHaveLength(15);
  });

  it.each([
    ["kaputt", '{"devices":[{'],
    ["Adresse mit Pfad", JSON.stringify({ devices: [{ id: "a", name: "A", kind: "wled", host: "10.0.0.1/x" }] })],
    ["ohne Liste", "{}"],
  ])("startet leer und kennzeichnet lighting.json als beschädigt: %s", (_, text) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup.push(() => log.mockRestore());
    JsonFile.damagedFiles.delete("lighting.json");
    const file = path.join(tmp(), "lighting.json");
    writeFileSync(file, text);
    expect(new DeviceStore(file).list()).toEqual([]);
    expect(JsonFile.damagedFiles.has("lighting.json")).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("ersetzt alles aus einer Sicherung oder nichts", () => {
    const s = new DeviceStore();
    s.save({ name: "Alt", host: "alt" });
    const a = { id: "a", name: "A", kind: "wled", host: "10.0.0.1" };
    for (const devices of [[a, { ...a, id: "b" }], [a, { ...a, host: "10.0.0.2" }], [{ ...a, host: "http://a" }], [{ ...a, id: "" }], Array.from({ length: 17 }, (_, n) => ({ ...a, id: `d${n}`, host: `h${n}` }))]) {
      expect(statusOf(() => s.replaceAll({ devices }))).toBe(400);
    }
    expect(s.list().map((d) => d.name)).toEqual(["Alt"]);
    s.replaceAll({ devices: [a] });
    expect(s.list()).toEqual([a]);
  });
});

describe("Routen", () => {
  async function server() {
    const sim = new WledSimulator({ leds: 5 });
    const host = `127.0.0.1:${await sim.listen()}`;
    cleanup.push(() => sim.close());
    const { scenery } = setup();
    const devices = new DeviceStore();
    const driver: WledDriver = new WledDriver({ devices: () => devices.list(), changed: () => engine.statusChanged(), pollMs: 50 });
    const engine = new LightEngine({ scenery, drivers: { wled: driver }, views: () => driver.views() });
    devices.onSaved(() => { driver.refresh(); engine.apply(); });
    const app = Fastify();
    registerLightingRoutes(app, engine, devices, driver);
    cleanup.push(() => { engine.close(); return app.close(); });
    const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
      const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, json: res.json(), text: res.body };
    };
    return { sim, host, engine, devices, call, wled: driver };
  }

  it("schalten Räume, Häuser und alles aus", async () => {
    const { call, engine } = await server();
    expect(await call("POST", "/api/lights/saal", { on: true, bri: 40 })).toMatchObject({ status: 200, json: { ok: true } });
    expect((await call("GET", "/api/lighting")).json.lights.saal).toMatchObject({ on: true, bri: 40 });
    expect(await call("POST", "/api/scenery/objects/h2/lights", { on: true })).toMatchObject({ status: 200, json: { ok: true } });
    expect(engine.view().lights.halle!.on).toBe(true);
    expect(await call("POST", "/api/lighting/off")).toMatchObject({ status: 200, json: { ok: true } });
    expect(Object.values(engine.view().lights).some((l) => l.on)).toBe(false);
    expect(await call("POST", "/api/lights", { ids: ["saal", "halle"], on: true })).toMatchObject({ status: 200, json: { ok: true } }); // „Rückgängig“
    expect(Object.entries(engine.view().lights).filter(([, l]) => l.on).map(([id]) => id)).toEqual(["saal", "halle"]);
    expect((await call("POST", "/api/lights", { ids: ["saal", "nix"], on: false })).status).toBe(404);
    expect(engine.view().lights.saal!.on).toBe(true);
    expect((await call("POST", "/api/lights", { on: true })).status).toBe(400);
    expect((await call("POST", "/api/lights/nix", { on: true })).status).toBe(404);
    expect((await call("POST", "/api/lights/saal")).status).toBe(400);
    expect((await call("POST", "/api/scenery/objects/h1/lights")).status).toBe(400);
  });

  it("verwalten Geräte; ein neues Gerät bekommt den Sollzustand", async () => {
    const { call, sim, host, devices, engine } = await server();
    devices.replaceAll({ devices: [{ id: "d1", name: "Stadt", kind: "wled", host: "127.0.0.1:1" }] });
    engine.set(["buero"], { on: true, bri: 100 });
    expect((await call("PUT", "/api/light-devices/d1", { host })).json).toEqual({ id: "d1", name: "Stadt", kind: "wled", host });
    await until(() => sim.leds[2] === "ff0000");
    await until(() => engine.view().lights.buero!.status === "ok");
    expect((await call("GET", "/api/light-devices")).json).toEqual(devices.list());
    const made = await call("POST", "/api/light-devices", { id: "d1", name: "Dorf", host: "10.0.0.9" });
    expect(made.json).toMatchObject({ name: "Dorf", host: "10.0.0.9" });
    expect(made.json.id).not.toBe("d1");
    expect((await call("DELETE", `/api/light-devices/${made.json.id}`)).json).toEqual({ ok: true });
    expect((await call("DELETE", "/api/light-devices/nix")).status).toBe(404);
    expect((await call("POST", "/api/light-devices")).status).toBe(400);
    const before = engine.rev;
    await call("DELETE", "/api/light-devices/d1");
    expect(engine.rev).toBeGreaterThan(before);
    expect(engine.view().lights.buero).toMatchObject({ on: true, status: "error", message: "Gerät fehlt" });
  });

  it("prüfen ein Gerät und lassen eine LED aufleuchten", async () => {
    const { call, sim, host } = await server();
    expect(await call("POST", "/api/light-devices/test", { host })).toMatchObject({ status: 200, json: { name: "WLED", version: "0.15.0", ledCount: 5 } });
    expect((await call("POST", "/api/light-devices/test")).status).toBe(400);
    const { id } = (await call("POST", "/api/light-devices", { name: "Stadt", host })).json;
    expect(await call("POST", `/api/light-devices/${id}/identify`, { led: 4 })).toMatchObject({ status: 200, json: { ok: true } });
    expect(sim.leds[4]).toBe("ffffff");
    expect((await call("POST", `/api/light-devices/${id}/identify`)).status).toBe(400);
    expect((await call("POST", "/api/light-devices/nix/identify", { led: 1 })).status).toBe(404);
  });

  it("meldet beim Prüfen: fremder Webserver und fehlende Gegenstelle", async () => {
    const { call } = await server();
    // fremder Webserver: antwortet, aber kein WLED
    const web = createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end("<html>Router</html>"); });
    await new Promise<void>((ok) => web.listen(0, "127.0.0.1", ok));
    cleanup.push(() => new Promise<void>((ok) => { web.closeAllConnections(); web.close(() => ok()); }));
    const foreign = await call("POST", "/api/light-devices/test", { host: `127.0.0.1:${(web.address() as AddressInfo).port}` });
    expect(foreign).toMatchObject({ status: 400, json: { message: "Dort antwortet kein WLED" } });
    // Gegenstelle nimmt an und schweigt: nach höchstens 2,5 s die Meldung
    const mute = createServer(() => undefined);
    await new Promise<void>((ok) => mute.listen(0, "127.0.0.1", ok));
    cleanup.push(() => new Promise<void>((ok) => { mute.closeAllConnections(); mute.close(() => ok()); }));
    const t0 = Date.now();
    const gone = await call("POST", "/api/light-devices/test", { host: `127.0.0.1:${(mute.address() as AddressInfo).port}` });
    expect(gone.status).toBe(400);
    expect(gone.json.message).toContain("nicht erreichbar");
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it("zeigt Benutzern keine Geräteadresse und lässt sie keine Geräte ändern", async () => {
    const { call, host, engine } = await server();
    await call("POST", "/api/light-devices", { name: "Stadt", host });
    await until(() => engine.view().devices[0]?.online === true);
    const view = await call("GET", "/api/lighting");
    expect(view.json.devices).toEqual([{ id: expect.any(String), name: "Stadt", online: true, ledCount: 5, version: "0.15.0" }]);
    expect(view.text).not.toContain("127.0.0.1");
    for (const [m, u] of [["GET", "/api/lighting"], ["POST", "/api/lights/saal"], ["POST", "/api/lights"], ["POST", "/api/scenery/objects/h1/lights"], ["POST", "/api/lighting/off"]] as const) expect(requiredRole(m, u), u).toBe("user");
    for (const [m, u] of [["GET", "/api/light-devices"], ["POST", "/api/light-devices"], ["PUT", "/api/light-devices/d1"], ["DELETE", "/api/light-devices/d1"], ["POST", "/api/light-devices/test"], ["POST", "/api/light-devices/d1/identify"]] as const) expect(requiredRole(m, u), u).toBe("admin");
  });

  it("weist angemeldete Benutzer bei der Geräteverwaltung ab, Licht schalten dürfen sie", async () => {
    const { engine, devices, wled: driver } = await server();
    devices.save({ name: "Stadt", host: "127.0.0.1:1" });
    const before = structuredClone(devices.list()), id = before[0]!.id;
    const users = new UserStore();
    users.create({ name: "chef", password: "chef-geheim", role: "admin" });
    users.create({ name: "gast", password: "gast-geheim", role: "user" });
    const app = Fastify();
    await app.register(websocket);
    registerAuth(app, { users });
    registerLightingRoutes(app, engine, devices, driver);
    cleanup.push(() => app.close());
    const session = async (name: string) => String((await app.inject({ method: "POST", url: "/api/login", payload: { name, password: `${name}-geheim` } })).headers["set-cookie"]).split(";")[0]!;
    const gast = await session("gast"), chef = await session("chef");
    const ask = async (cookie: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => (await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })).statusCode;
    const admin = [["GET", "/api/light-devices"], ["POST", "/api/light-devices", { name: "X", host: "10.0.0.8" }], ["PUT", `/api/light-devices/${id}`, { host: "10.0.0.8" }], ["DELETE", `/api/light-devices/${id}`], ["POST", "/api/light-devices/test", { host: "10.0.0.8" }], ["POST", `/api/light-devices/${id}/identify`, { led: 0 }]] as const;
    for (const [m, u, body] of admin) expect(await ask(gast, m, u, body), `${m} ${u}`).toBe(403);
    expect(devices.list()).toEqual(before);
    expect(await ask(gast, "POST", "/api/lights/saal", { on: true })).toBe(200);
    expect(await ask(chef, "GET", "/api/light-devices")).toBe(200);
  });
});
