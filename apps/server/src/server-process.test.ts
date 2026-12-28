import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import { Station } from "./station.js";
import { EMPTY_SCENERY } from "@openstellwerk/scenery";
import { WledSimulator } from "./wled-simulator.js";
import { VisionSimulator } from "./vision-simulator.js";

/* Der ganze Server als eigener Prozess an einer simulierten Zentrale: was nur im Zusammenspiel stimmt. */
const dir = mkdtempSync(path.join(tmpdir(), "openstellwerk-prozess-"));
const sim = new Z21Simulator();
const other = new Station();
const esp = new WledSimulator({ leds: 5 });
const SIM_PORT = 21591;
let child: ChildProcess;
let base = "";
let log = "";
const listens = (port: number) => new Promise<boolean>((r) => { const s = connect(port, "127.0.0.1", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
let mqttBefore = false;

const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
const until = async (cond: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`Zeit abgelaufen\n${log}`);
};
const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + url, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => undefined) as Record<string, any> };
};
const real = async (a: number) => (await other.getLoco(a))?.speed;
async function boot(data: string, env: Record<string, string> = {}) {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENSTELLWERK|Z21|TLS)_/.test(k)));
  child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), env: { ...clean, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: data, GARAGE_FILE: path.join(data, "garage.json"), UPDATE_CHECK: "0", OPENSTELLWERK_UPDATE_CHECK: "0", LOG_LEVEL: "warn", ...env } });
  child.stdout!.on("data", (d) => { log += d; }); child.stderr!.on("data", (d) => { log += d; });
}
const exited = () => new Promise<number | null>((r) => { if (child.exitCode !== null) r(child.exitCode); else child.once("exit", (c) => r(c)); });

beforeAll(async () => {
  await sim.listen(SIM_PORT, "127.0.0.1");
  await other.connect("127.0.0.1", SIM_PORT);
  const data = path.join(dir, "a");
  mkdirSync(path.join(data, "loco-images"), { recursive: true });
  writeFileSync(path.join(data, "garage.json"), '[{"address":3,"name":"Wert');
  writeFileSync(path.join(data, "loco-images", "3.jpg"), "bild");
  writeFileSync(path.join(data, "scenery.json"), '{"rev":7,"board":');
  mqttBefore = await listens(1883);
  await boot(data);
  await until(async () => (await call("GET", "/api/version").catch(() => undefined))?.status === 200, 40_000);
  await call("POST", "/api/connect", { host: "127.0.0.1", port: SIM_PORT });
  await call("POST", "/api/power", { on: true });
  await until(() => other.snapshot().power === "on");
}, 60_000);
afterAll(async () => { child.kill("SIGKILL"); other.client.disconnect(); sim.close(); await esp.close(); await exited(); rmSync(dir, { recursive: true, force: true }); });

it("behält Lokbilder und Original, wenn garage.json beschädigt ist, und sagt es im Verlauf", async () => {
  expect(readdirSync(path.join(dir, "a", "loco-images"))).toEqual(["3.jpg"]);
  expect(JSON.stringify((await call("GET", "/api/history")).json)).toContain("garage.json war beschädigt");
});

it("startet ohne mqtt.json und ohne offenen MQTT-Port", async () => {
  expect((await call("GET", "/api/mqtt")).json).toEqual({ mode: "off", port: 1883, running: false, addresses: [], devices: [] });
  expect(await listens(1883)).toBe(mqttBefore); // auf diesem Rechner kann ein anderer Broker laufen
  expect(readdirSync(path.join(dir, "a"))).not.toContain("mqtt.json");
});

it("meldet auch Dateien im Verlauf, die erst später gelesen werden", async () => {
  expect(JSON.stringify((await call("GET", "/api/history")).json)).toContain("scenery.json war beschädigt");
  expect(readFileSync(path.join(dir, "a", "scenery.json"), "utf8")).toBe('{"rev":7,"board":');
});

it("sichert CV-Werte und spielt sie zurück, aber nicht, solange eine Lok fährt", async () => {
  const idle = async () => { await until(async () => (await call("GET", "/api/state")).json.cvJob?.running === false); return (await call("GET", "/api/state")).json.cvJob; };
  for (const [cv, v] of [[1, 24], [3, 20], [4, 15], [8, 145], [29, 6]] as const) sim.cvs.set(cv, v);
  expect((await call("POST", "/api/cv-profiles/24/read", { track: "prog", cvs: [1, 3, 4, 8, 29] })).status).toBe(200);
  const read = await idle();
  expect(read.values).toEqual({ 1: 24, 3: 20, 4: 15, 8: 145, 29: 6 });
  expect((await call("PUT", "/api/cv-profiles/24", { values: read.values, savedAt: 0 })).status).toBe(200);
  // ein zweites Gerät, das den gesicherten Stand noch nicht kennt, überschreibt ihn nicht
  expect((await call("PUT", "/api/cv-profiles/24", { values: { 3: 99 }, savedAt: 0 })).status).toBe(409);
  expect((await call("PUT", "/api/cv-profiles/24", { values: { 3: 99 } })).status).toBe(409);
  // Reset des Decoders
  sim.cvs.set(1, 3); sim.cvs.set(3, 2); sim.cvs.set(4, 2);
  await call("POST", "/api/cv-profiles/24/write", { cvs: [1, 3, 4], withAddress: false });
  expect((await idle()).written).toEqual([]); // Adresse 3 ohne Häkchen
  expect(sim.cvs.get(3)).toBe(2);
  await call("POST", "/api/cv-profiles/24/write", { cvs: [1, 3, 4], withAddress: true });
  expect((await idle()).written).toEqual([3, 4, 1, 19, 29]);
  expect(sim.cvs.get(1)).toBe(24);

  await call("POST", "/api/power", { on: true });
  await until(() => other.snapshot().power === "on");
  await call("POST", "/api/loco/24/drive", { speed: 20, forward: true });
  await until(async () => (await call("GET", "/api/state")).json.locos.some((l: { address: number; speed: number }) => l.address === 24 && l.speed === 20));
  const refused = await call("POST", "/api/cv-profiles/24/read", { track: "prog", cvs: [3] });
  expect(refused.status).toBe(409);
  expect(refused.json.message).toContain("fährt noch eine Lok");
  await call("POST", "/api/loco/24/stop", { forward: true });
  await until(async () => (await real(24)) === 0);
});

it("warnt bei einem Dutzend offener Browser nicht vor einem Speicherleck", async () => {
  const sockets = Array.from({ length: 12 }, () => new WebSocket(`${base.replace("http", "ws")}/ws`));
  await Promise.all(sockets.map((ws) => new Promise((r) => ws.once("message", r))));
  await new Promise((r) => setTimeout(r, 200)); // Node schreibt die Warnung etwas später
  for (const ws of sockets) ws.close();
  expect(log).not.toContain("MaxListenersExceededWarning");
});

it("verwirft verspätete Fahrbefehle, führt einen verspäteten Halt aus und lässt sich nicht überholen", async () => {
  const beat = await new Promise<{ epoch: string; at: number }>((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
    ws.on("message", (d: Buffer) => { const m = JSON.parse(String(d)); if (m.kind === "beat") { ws.close(); resolve(m); } });
  });
  const cmd = (seq: number, age = 0) => ({ "x-command": `test.${seq}.${beat.epoch}.${Math.max(0, beat.at - age)}` });
  expect((await call("POST", "/api/loco/8/drive", { speed: 30, forward: true }, cmd(1))).json).toEqual({ ok: true });
  await until(async () => (await real(8)) === 30);
  const late = await call("POST", "/api/loco/8/drive", { speed: 90, forward: true }, { "x-command": "test.2.alter-lauf.5" });
  expect(late).toMatchObject({ status: 409, json: { message: expect.stringMatching(/zu spät/) } });
  expect((await call("POST", "/api/loco/8/drive", { speed: 0, forward: true }, { "x-command": "test.4.alter-lauf.5" })).status).toBe(200);
  expect((await call("POST", "/api/loco/8/drive", { speed: 40, forward: true }, cmd(3))).json).toEqual({ ok: true, overtaken: true });
  await until(async () => (await real(8)) === 0);
});

it("behält die Verbindung, wenn eine neue Adresse nicht antwortet", async () => {
  const res = await call("POST", "/api/connect", { host: "127.0.0.1", port: 9 });
  expect(res.status).toBe(504);
  expect((await call("GET", "/api/state")).json).toMatchObject({ connected: true, power: "on" });
});

it("schickt Rohdaten nur an Seiten, die sie ansehen", async () => {
  const kinds: string[] = [];
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws?client=test1`);
  ws.on("message", (d: Buffer) => kinds.push(JSON.parse(String(d)).kind));
  await until(() => kinds.includes("state"));
  await call("POST", "/api/loco/8/function/1", { action: "on" });
  await new Promise((r) => setTimeout(r, 200));
  expect(kinds.filter((k) => k.startsWith("wire"))).toEqual([]);
  ws.send(JSON.stringify({ wire: true }));
  await until(() => kinds.includes("wires"));
  await call("POST", "/api/loco/8/function/1", { action: "off" });
  await until(() => kinds.includes("wire"));
  ws.close();
});

const room = async () => (await call("GET", "/api/lighting")).json.lights.l1 as { on: boolean; status: string; message?: string };
it("fährt bei hängendem ESP so schnell wie ohne", async () => {
  const device = (await call("POST", "/api/light-devices", { name: "Stadt", host: `127.0.0.1:${await esp.listen()}` })).json;
  const { rev } = (await call("GET", "/api/scenery")).json; // nach der beschädigten Datei nicht 0
  expect((await call("PUT", "/api/scenery", {
    ...EMPTY_SCENERY, rev,
    objects: [{ id: "h1", levelId: "oben", kind: "house", x: 50, y: 40, z: 0, rot: 0, w: 20, d: 13 }],
    lights: [{ id: "l1", objectId: "h1", name: "Saal", color: "#ff0000", output: { type: "wled", deviceId: device.id, leds: [[1, 2]] } }],
  })).status).toBe(200);
  const before = (await call("GET", "/api/state")).json;
  expect(before.sceneryRev).toBe(rev + 1);
  expect((await call("POST", "/api/lights/l1", { on: true, bri: 100 })).json).toEqual({ ok: true });
  await until(() => esp.leds.join() === "000000,ff0000,ff0000,000000,000000");
  await until(async () => (await room()).status === "ok");
  const { lightRev } = (await call("GET", "/api/state")).json;
  expect(lightRev).toBeGreaterThan(before.lightRev);

  let driving = true;
  const slowest = { light: 0, drive: 0 };
  const timed = async (kind: keyof typeof slowest, url: string, body: unknown) => {
    const start = performance.now();
    expect((await call("POST", url, body)).status).toBe(200);
    slowest[kind] = Math.max(slowest[kind], performance.now() - start);
  };
  const drive = async () => { for (let n = 1; n <= 20; n++) await timed("drive", "/api/loco/8/drive", { speed: n, forward: true }); };
  await drive();
  const healthy = slowest.drive;
  slowest.drive = 0;

  esp.hang = true;
  const asked = esp.requests;
  await call("POST", "/api/lights/l1", { bri: 50 });
  await until(() => esp.requests > asked); // ab jetzt hängt wirklich eine Anfrage am ESP
  const switching = (async () => { for (let n = 1; driving; n++) await timed("light", "/api/lights/l1", { bri: (n % 100) + 1 }); })();
  try {
    await drive();
    await until(async () => (await real(8)) === 20);
    const start = performance.now();
    expect((await call("POST", "/api/estop")).status).toBe(200);
    await until(() => other.snapshot().power === "emergencyStop");
    expect(performance.now() - start).toBeLessThan(500);
  } finally { driving = false; }
  await switching;
  await call("POST", "/api/power", { on: true });
  await until(() => other.snapshot().power === "on");
  // Vereinbart sind 200 ms; auf einem ausgelasteten Rechner zählt der Vergleich mit dem gesunden ESP.
  expect(slowest.drive).toBeLessThan(Math.max(200, 3 * healthy));
  expect(slowest.light).toBeLessThan(1000);
  await until(async () => (await room()).status === "offline");
  expect(await room()).toMatchObject({ on: true, message: "nicht erreichbar" });
  await until(async () => (await call("GET", "/api/state")).json.lightRev > lightRev);
  await call("POST", "/api/loco/8/drive", { speed: 0, forward: true });
}, 30_000);

it("schaltet Licht ohne verbundene Zentrale", async () => {
  esp.hang = false;
  expect((await call("POST", "/api/disconnect")).json.connected).toBe(false);
  await until(async () => (await room()).status === "ok");
  await call("POST", "/api/lighting/off");
  await until(() => esp.leds.every((c) => c === "000000"));
  await call("POST", "/api/scenery/objects/h1/lights", { on: true });
  await call("POST", "/api/lights/l1", { bri: 100 });
  await until(() => esp.leds[1] === "ff0000");
  const texts = ((await call("GET", "/api/history")).json as unknown as { kind: string; text: string }[]).filter((e) => e.kind === "licht").map((e) => e.text);
  expect(texts).toEqual(["ESP „Stadt“ wieder erreichbar", "ESP „Stadt“ nicht erreichbar"]);
  await call("POST", "/api/connect", { host: "127.0.0.1", port: SIM_PORT });
  await until(async () => (await call("GET", "/api/state")).json.connected);
}, 40_000);

it("stellt eine Fahrstraße vor 20 wartenden Lampen und schützt deren Adressen", async () => {
  const fb = (input: number) => ({ bus: "rbus", module: 1, input });
  expect((await call("PUT", "/api/layout", {
    cols: 10, rows: 5,
    tiles: [
      { id: "w1", x: 0, y: 0, kind: "turnoutRight", rot: 0, address: 11 }, { id: "w2", x: 1, y: 0, kind: "turnoutLeft", rot: 0, address: 12 },
      { id: "s1", x: 2, y: 0, kind: "signal", rot: 0, address: 13 },
      { id: "g1", x: 3, y: 0, kind: "straight", rot: 0, feedback: fb(1) }, { id: "g2", x: 4, y: 0, kind: "straight", rot: 0, feedback: fb(2) },
    ],
    blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["g1"] }, { id: "b2", name: "Gleis 2", tileIds: ["g2"] }],
    routes: [{ id: "r1", name: "1 nach 2", from: "b1", to: "b2", signal: "s1", steps: [{ tileId: "w1", state: 1 }, { tileId: "w2", state: 1 }, { tileId: "s1", state: 1 }] }],
  })).status).toBe(200);
  await until(async () => { const st = (await call("GET", "/api/state")).json; return st.power === "on" && st.rmbus.some((m: { module: number }) => m.module === 1) && st.turnouts[12] !== undefined; });
  const order: number[] = [], set = sim.turnouts.set.bind(sim.turnouts);
  sim.turnouts.set = (a, v) => { order.push(a); return set(a, v); };

  const scenery = (await call("GET", "/api/scenery")).json;
  const lamps = Array.from({ length: 20 }, (_, n) => ({ id: `z${n}`, objectId: "h1", name: `Lampe ${n + 1}`, output: { type: "turnout", address: 41 + n } }));
  const taken = await call("PUT", "/api/scenery", { ...scenery, lights: [...scenery.lights, { ...lamps[0], output: { type: "turnout", address: 12 } }] });
  expect(taken).toMatchObject({ status: 400, json: { message: expect.stringContaining("„Haus: Lampe 1“") } });
  expect((await call("PUT", "/api/scenery", { ...scenery, lights: [...scenery.lights, ...lamps] })).status).toBe(200);
  await until(() => order.length >= 1);
  expect((await call("POST", "/api/interlocking/r1/request")).status).toBe(200);
  const waited = order.length; // mehr Lampen dürfen der Fahrstraße nicht vorgehen
  await until(() => order.includes(13), 10_000);
  expect(order.indexOf(11)).toBeLessThanOrEqual(waited);
  expect(order[order.indexOf(11) + 1]).toBe(12);
  await until(() => order.length === 23, 15_000);
  expect(order.indexOf(12)).toBeLessThan(order.indexOf(60)); // die Fahrstraße kam, bevor alle Lampen durch waren
  expect(order.filter((a) => a > 40)).toEqual(lamps.map((l) => l.output.address));
  expect((await call("GET", "/api/lighting")).json.lights.z19).toMatchObject({ on: false, status: "ok" });

  const direct = await call("POST", "/api/turnout/41", { output: 1 });
  expect(direct).toMatchObject({ status: 409, json: { message: expect.stringMatching(/Haus: Lampe 1.*Licht/) } });
  expect((await call("POST", "/api/turnout/99", { output: 1 })).status).toBe(200);
  expect((await call("POST", "/api/accessory/41", { value: 1 })).status).toBe(200);
  expect((await call("POST", "/api/interlocking/r1/release", { force: true })).status).toBe(200);
}, 60_000);

it("hält beim Beenden alle selbst gefahrenen Loks an und speichert, was noch wartet", async () => {
  await call("POST", "/api/loco/9/drive", { speed: 70, forward: true });
  await until(async () => (await real(9)) === 70);
  await call("PUT", "/api/garage/9", { name: "Kurz vor Schluss" });
  await call("POST", "/api/lights/l1", { bri: 60, color: "#0000ff" });
  await until(() => esp.leds[1] === "000099");
  child.kill("SIGTERM");
  expect(await exited()).toBe(0);
  expect(await real(9)).toBe(0);
  expect(esp.leds[1]).toBe("000099"); // das Licht bleibt an
  expect(JSON.parse(readFileSync(path.join(dir, "a", "lighting-state.json"), "utf8")).lights.l1).toEqual({ on: true, bri: 60, color: "#0000ff" });
  const saved = readdirSync(path.join(dir, "a"));
  expect(readFileSync(path.join(dir, "a", "garage.json"), "utf8")).toContain("Kurz vor Schluss");
  expect(saved.some((f) => f.startsWith("garage.json.invalid-"))).toBe(true);
});

it("startet, fährt und beendet sich auch, wenn der fremde MQTT-Broker nicht antwortet", async () => {
  const silent = createServer((s) => { s.on("error", () => {}); });
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  const { port } = silent.address() as { port: number };
  await boot(path.join(dir, "c"), { OPENSTELLWERK_MQTT_URL: `mqtt://127.0.0.1:${port}` });
  await until(async () => (await call("GET", "/api/version").catch(() => undefined))?.status === 200, 40_000);
  expect((await call("GET", "/api/mqtt")).json.external).toEqual({ url: `mqtt://127.0.0.1:${port}`, connected: false });
  expect((await call("PUT", "/api/mqtt", { mode: "local" })).status).toBe(409);
  const waiting = () => new Promise<boolean>((r) => silent.getConnections((_e, n) => r(n > 0)));
  await until(waiting);
  await call("POST", "/api/connect", { host: "127.0.0.1", port: SIM_PORT });
  await call("POST", "/api/power", { on: true });
  await until(() => other.snapshot().power === "on");
  let slowest = 0;
  for (let n = 1; n <= 20; n++) {
    const start = performance.now();
    expect((await call("POST", "/api/loco/7/drive", { speed: n, forward: true })).status).toBe(200);
    await until(() => sim.locos.get(7)?.speed === n);
    slowest = Math.max(slowest, performance.now() - start);
  }
  const start = performance.now();
  expect((await call("POST", "/api/estop")).status).toBe(200);
  await until(() => sim.power === "emergencyStop");
  expect(performance.now() - start).toBeLessThan(500);
  expect(slowest).toBeLessThan(500);
  expect((await call("GET", "/api/mqtt")).json.external.connected).toBe(false);
  expect(await waiting()).toBe(true); // die Anmeldung hing die ganze Zeit
  await call("POST", "/api/power", { on: true });
  child.kill("SIGTERM");
  expect(await exited()).toBe(0);
  silent.close();
}, 60_000);

it("macht Kamerazonen zu Meldern, auch ohne Zentrale, und beendet sich mit eingeschaltetem MQTT-Broker zügig", async () => {
  await boot(path.join(dir, "d"));
  await until(async () => (await call("GET", "/api/version").catch(() => undefined))?.status === 200, 40_000);
  const port = await freePort();
  expect((await call("PUT", "/api/mqtt", { mode: "local", port })).json).toMatchObject({ running: true });
  expect(await listens(port)).toBe(true);
  const state = async () => (await call("GET", "/api/state")).json;
  expect(await state()).not.toHaveProperty("cameraZones");
  expect(await state()).not.toHaveProperty("zonesRev");
  const camera = (await call("POST", "/api/cameras", { name: "Decke", kind: "mjpeg", url: "http://127.0.0.1:9/" })).json;
  expect((await call("POST", "/api/zones", { id: "gleis1", name: "Gleis 1", cameraId: camera.id, mode: "occupancy", polygon: [[0, 0], [1, 0], [1, 1]] })).status).toBe(200);
  expect((await state()).cameraZones).toEqual([{ id: "gleis1", mode: "occupancy", locos: [] }]);
  await call("POST", "/api/connect", { host: "127.0.0.1", port: SIM_PORT });
  await call("POST", "/api/power", { on: true });
  await call("POST", "/api/loco/8/drive", { speed: 12, forward: true });
  const { password } = (await call("POST", "/api/mqtt/devices", { name: "decke" })).json;
  const cam = new VisionSimulator({ url: `mqtt://127.0.0.1:${port}`, username: "decke", password });
  await until(() => cam.drives.flat().some((l) => l.address === 8 && l.speed === 12));
  await until(async () => (await state()).cameraZones[0].occupied === false);
  cam.set("gleis1", "occupied", 8);
  await until(async () => (await state()).cameraZones[0].locos[0]?.address === 8);
  const field = (id: string, x: number, feedback: object) => ({ id, x, y: 0, kind: "straight", rot: 0, feedback });
  expect((await call("PUT", "/api/layout", {
    cols: 4, rows: 4, routes: [{ id: "r", name: "Ausfahrt", from: "b1", to: "b2", steps: [] }], tiles: [field("k", 0, { bus: "camera", zone: "gleis1" }), field("m", 1, { bus: "rbus", module: 1, input: 1 }), field("n", 2, { bus: "rbus", module: 1, input: 2 })],
    blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["k"] }, { id: "b2", name: "Gleis 2", tileIds: ["m"] }, { id: "b3", name: "Gleis 3", tileIds: ["n"] }],
  })).status).toBe(200);
  const train = (await call("POST", "/api/trains", { name: "RE 1", address: 8, drive: { speed: 60, stopDelayMs: 20_000 } })).json;
  await until(async () => (await call("GET", "/api/trains")).json[0].location?.blockId === "b1"); // von der Kamera erkannt
  expect(cam.assigned).toEqual([]);
  expect((await call("PUT", `/api/trains/${train.id}/location`, { blockId: "b1" })).status).toBe(200);
  await until(() => cam.assigned.length > 0);
  expect(cam.assigned).toMatchObject([{ address: 8, zones: ["gleis1"] }]);
  expect(await call("POST", "/api/calibration/run", { address: 8, startBlockId: "b2", endBlockId: "b1", distanceCm: 100, steps: [30] }))
    .toMatchObject({ status: 400, json: { message: expect.stringContaining("Block „Gleis 1“: Eine Kamera") } });
  // Während einer Messreihe bleiben Gleisbild und Zonen, wie sie sind, auch beim Wiederherstellen.
  await until(async () => (await state()).rmbus.some((m: { module: number }) => m.module === 1));
  await call("POST", "/api/loco/8/drive", { speed: 0, forward: true });
  expect((await call("POST", "/api/calibration/run", { address: 8, startBlockId: "b2", endBlockId: "b3", distanceCm: 100, steps: [30] })).status).toBe(200);
  const layout = (await call("GET", "/api/layout")).json, backup = (await call("GET", "/api/backup")).json;
  const locked = async (why: string) => {
    for (const [method, url, body] of [["PUT", "/api/layout", layout], ["PUT", "/api/zones/gleis1", { mode: "identity" }], ["DELETE", "/api/zones/gleis1", undefined], ["POST", "/api/backup/restore", { backup, parts: ["layout"] }], ["POST", "/api/backup/restore", { backup, parts: ["zones"] }]] as const) {
      expect([url, await call(method, url, body)]).toMatchObject([url, { status: 409, json: { message: expect.stringContaining(why) } }]);
    }
  };
  await locked("Messreihe");
  await call("POST", "/api/calibration/stop");
  // Ebenso, solange der Fahrautomat eine Lok bewegt, auch wenn Fahrstraße und Zielfahrt schon beendet sind und sie nur noch kriecht.
  await until(async () => (await state()).locos.every((l: { speed: number }) => l.speed === 0));
  expect((await call("POST", "/api/journeys", { trainId: train.id, targetBlockId: "b2", drive: "forward" })).status).toBe(200);
  await until(async () => (await state()).autoDrive.jobs[0]?.phase === "driving");
  sim.extras.setRmBus(1, 1, true);
  await until(async () => (await state()).autoDrive.jobs[0]?.phase === "braking");
  cam.set("gleis1", "free");
  await until(async () => (await state()).journeys[0]?.status === "done");
  expect(await state()).toMatchObject({ interlocking: [], autoDrive: { jobs: [{ phase: "braking" }] } });
  await locked("Der Server fährt noch");
  await call("POST", "/api/loco/8/stop", { forward: true });
  expect((await call("PUT", "/api/layout", layout)).status).toBe(200); // angehalten: sofort wieder frei
  sim.extras.setRmBus(1, 1, false);
  cam.set("gleis1", "occupied", 8);
  await until(async () => (await state()).cameraZones[0].occupied === true);
  const { zonesRev } = await state();
  expect((await call("PUT", "/api/zones/gleis1", { name: "Gleis eins" })).status).toBe(200);
  await until(async () => (await state()).zonesRev > zonesRev);
  await call("POST", "/api/disconnect");
  expect(await state()).toMatchObject({ connected: false, cameraZones: [{ occupied: true }], visionSources: [{ name: "decke", online: true }] });
  const start = performance.now();
  child.kill("SIGTERM");
  expect(await exited()).toBe(0);
  expect(performance.now() - start).toBeLessThan(3000);
  expect(await listens(port)).toBe(false);
  await cam.close();
}, 60_000);

it("startet mit beschädigter users.json nicht, statt die Anmeldung abzuschalten", async () => {
  const data = path.join(dir, "b");
  mkdirSync(data);
  writeFileSync(path.join(data, "users.json"), "[{");
  await boot(data);
  expect(await exited()).toBe(1);
  expect(log).toContain("users.json ist beschädigt");
}, 40_000);
