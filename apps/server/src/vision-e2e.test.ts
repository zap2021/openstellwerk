import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Aedes, type AedesPublishPacket } from "aedes";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { Layout } from "@openstellwerk/protocol";
import { Z21Simulator } from "@openstellwerk/simulator";
import { SignalBox } from "./layout.js";
import { MqttBroker } from "./mqtt-broker.js";
import { MqttLink } from "./mqtt-link.js";
import { Station } from "./station.js";
import { VisionSimulator } from "./vision-simulator.js";
import { VisionService } from "./vision.js";
import { ZoneStore, type Zone } from "./zones.js";

/* Von der Kamera-Software bis zur Lok: Zentrale und Kamera sind simuliert, alles dazwischen ist echt. */
const SIM_PORT = 21611;
const LOCO = 9;
const dir = mkdtempSync(path.join(tmpdir(), "openstellwerk-kamera-e2e-"));
const sim = new Z21Simulator();
/** Nach jedem Test zu beenden, in umgekehrter Reihenfolge. */
const open: (() => unknown)[] = [];
let base = "";
let log = "";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (cond: () => unknown, ms = 15_000) => {
  for (const end = performance.now() + ms; performance.now() < end; await pause(20)) if (await cond()) return;
  throw new Error(`Zeit abgelaufen: ${cond}\n${log}`);
};
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
const call = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(base + url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json() as any };
};
const ok = async (...args: Parameters<typeof call>) => { const r = await call(...args); expect(r, r.json?.message).toMatchObject({ status: 200 }); return r.json; };
const state = () => ok("GET", "/api/state");
const speed = () => sim.locos.get(LOCO)?.speed;

const ZONES = ["gleis1", "strecke", "gleis2"];
const polygon: Zone["polygon"] = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.2]];
/** Gleis 1 über die Strecke nach Gleis 2, jeder Block hat nur die Kamera als Melder. */
const layout: Layout = {
  cols: 8, rows: 4,
  tiles: [
    ...ZONES.map((id, x) => ({ id, x, y: 0, kind: "straight" as const, rot: 0 as const, feedback: { bus: "camera" as const, zone: id } })),
    { id: "w1", x: 4, y: 0, kind: "turnoutRight", rot: 0, address: 11 }, { id: "s1", x: 5, y: 0, kind: "signal", rot: 0, address: 13 },
  ],
  blocks: ZONES.map((id) => ({ id, name: id, tileIds: [id] })),
  routes: [{ id: "r1", name: "1 nach 2", from: "gleis1", to: "gleis2", blocks: ["strecke"], signal: "s1", steps: [{ tileId: "w1", state: 1 }, { tileId: "s1", state: 1 }] }],
};

/** Startet den Server als eigenen Prozess. */
async function boot(data: string, env: Record<string, string> = {}): Promise<ChildProcess> {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENSTELLWERK|Z21|TLS)_/.test(k)));
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    env: { ...clean, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: path.join(dir, data), GARAGE_FILE: path.join(dir, data, "garage.json"), OPENSTELLWERK_UPDATE_CHECK: "0", LOG_LEVEL: "warn", ...env },
  });
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
  open.push(() => kill(child));
  await until(() => call("GET", "/api/version").then((r) => r.status === 200, () => false), 40_000);
  return child;
}
const kill = (child: ChildProcess) => new Promise<void>((r) => { if (child.exitCode !== null || child.signalCode) return r(); child.once("exit", () => r()); child.kill("SIGKILL"); });
/** Legt Kamera, Zonen und Gleisbild an. */
async function build(): Promise<void> {
  const { id: cameraId } = await ok("POST", "/api/cameras", { name: "Decke", kind: "mjpeg", url: "http://127.0.0.1:9/" });
  for (const id of ZONES) await ok("POST", "/api/zones", { id, name: id, cameraId, mode: "occupancy", polygon });
  await ok("PUT", "/api/layout", layout);
}
/** Zustand der drei Zonen: belegt „x“, frei „-“, unbekannt „?“. */
const word = (zones: { occupied?: boolean }[] | undefined) => zones?.map((z) => (z.occupied === undefined ? "?" : z.occupied ? "x" : "-")).join("");
const zones = async () => word((await state()).cameraZones);
const camera = (url: string, password: string) => { const cam = new VisionSimulator({ url, username: "decke", password, reconnectMs: 200 }); open.push(() => cam.close()); return cam; };

beforeAll(() => sim.listen(SIM_PORT, "127.0.0.1"));
afterEach(async () => { for (const close of open.splice(0).reverse()) await close(); log = ""; });
afterAll(() => { sim.close(); rmSync(dir, { recursive: true, force: true }); });

it("sichert Fahrstraßen mit der Kamera, und verstummt sie, hält die Lok binnen 4 s", async () => {
  await boot("a");
  await ok("POST", "/api/connect", { host: "127.0.0.1", port: SIM_PORT });
  await ok("POST", "/api/power", { on: true });
  await build();
  const port = await freePort();
  await ok("PUT", "/api/mqtt", { mode: "local", port });
  const request = () => call("POST", "/api/interlocking/r1/request");
  const route = async () => (await state()).interlocking[0]?.status;
  expect(await zones()).toBe("???");
  expect((await request()).status).toBe(409); // ohne Kamera-Software ist nichts frei

  const cam = camera(`mqtt://127.0.0.1:${port}`, (await ok("POST", "/api/mqtt/devices", { name: "decke" })).password);
  cam.set("gleis1", "occupied");
  cam.set("gleis2", "occupied");
  await until(async () => await zones() === "x-x");
  expect(await request()).toMatchObject({ status: 409, json: { message: expect.stringMatching(/gleis2.*besetzt/) } });
  cam.set("gleis2", "free");
  await until(async () => await zones() === "x--");
  expect((await request()).status).toBe(200);
  await until(async () => await route() === "set");
  await until(() => sim.turnouts.get(13) === sim.turnouts.get(11)); // Weiche und Signal stehen in Lage 1
  await ok("POST", "/api/interlocking/r1/release", {});
  await until(async () => await route() === undefined);

  const train = await ok("POST", "/api/trains", { name: "RE 1", address: LOCO });
  await ok("PUT", `/api/trains/${train.id}/location`, { blockId: "gleis1" });
  await ok("POST", "/api/journeys", { trainId: train.id, targetBlockId: "gleis2", drive: "forward" });
  await until(() => speed()! > 0);
  cam.set("strecke", "occupied");
  await until(async () => await zones() === "xx-");
  cam.set("gleis1", "free");
  await until(async () => await zones() === "-x-");
  expect(await route()).toBe("running");
  expect(speed()).toBeGreaterThan(0);

  cam.hang = true;
  await until(() => speed() === 0);
  const halted = Date.now(), { visionSources: [source] } = await state();
  expect(halted - source.lastReportAt).toBeLessThan(4000);
  expect(halted - source.lastReportAt).toBeGreaterThan(2500); // und nicht schon beim ersten ausgebliebenen Report
  expect(await zones()).toBe("???");
  expect((await ok("GET", "/api/history")).map((e: { text: string }) => e.text)).toContainEqual(expect.stringMatching(/^RE 1 .*meldet nichts mehr/));

  cam.hang = false;
  await until(async () => await zones() === "-x-");
  await pause(1500); // länger als der Takt des Fahrautomaten
  expect(speed()).toBe(0); // von selbst fährt sie nicht wieder an
}, 90_000);

it("glaubt nach einem Neustart keinem Report, der auf einem fremden Broker liegen blieb", async () => {
  const aedes = await Aedes.createBroker(), server = net.createServer(aedes.handle), port = await freePort();
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  open.push(() => new Promise<void>((r) => aedes.close(() => server.close(() => r()))));
  const url = `mqtt://127.0.0.1:${port}`, T = (what: string) => `openstellwerk/vision/decke/${what}`;
  let last: AedesPublishPacket | undefined;
  aedes.on("publish", (p) => { if (p.topic === T("report")) last = p; });
  const publish = (topic: string, payload: string, retain: boolean) => new Promise<void>((resolve, reject) => aedes.publish({ cmd: "publish", topic, payload, qos: 0, dup: false, retain }, (e) => (e ? reject(e) : resolve())));

  const first = await boot("b", { OPENSTELLWERK_MQTT_URL: url });
  await build();
  const before = camera(url, "egal");
  await until(async () => await zones() === "---");
  // Der Rechner mit Server und Kamera-Software verliert den Strom; Status und Report mit „frei“ liegen beim Broker.
  await kill(first);
  await before.close();
  await until(() => aedes.connectedClients === 0);
  await pause(200); // der letzte Wille ist verschickt und überschreibt nichts mehr
  const { session, seq } = JSON.parse(String(last!.payload));
  await publish(T("status"), JSON.stringify({ type: "status", online: true, version: 1, session, cameras: [] }), true);
  await publish(T("report"), String(last!.payload), true);

  await boot("b", { OPENSTELLWERK_MQTT_URL: url });
  await until(async () => (await state()).visionSources?.[0]?.name === "decke"); // Gespeichertes ist angekommen
  for (let n = 1; n <= 6; n++) { // auch nicht, wenn es noch einmal als neue Meldung kommt
    await publish(T("report"), JSON.stringify({ ...JSON.parse(String(last!.payload)), seq: seq + n, uptimeMs: performance.now() }), false);
    await pause(500);
    expect(await zones()).toBe("???");
  }
  expect((await state()).visionSources[0].problem).toMatch(/alten Stand der Zonen/); // die Sitzung galt, daran lag es nicht
  camera(url, "egal");
  await until(async () => await zones() === "---");
}, 90_000);

// Der Worker lässt sich nur von innen zum Absturz bringen, deshalb hier ohne eigenen Prozess.
it("stürzt der Broker ab, gehen Fahrbefehle und Nothalt weiter; die Zonen sind unbekannt und kommen wieder", async () => {
  const station = new Station(), box = new SignalBox(station), events: string[] = [];
  open.push(() => station.client.disconnect());
  await station.connect("127.0.0.1", SIM_PORT);
  station.setPower(true);
  await until(() => station.powered);
  box.save(layout);
  const broker = new MqttBroker({ addresses: () => [], restartMs: [4000], log: (t) => events.push(t) });
  open.push(() => broker.close());
  await broker.configure({ mode: "local", port: await freePort() });
  const link = new MqttLink(broker), store = new ZoneStore();
  open.push(() => link.close());
  store.replaceAll(ZONES.map((id) => ({ id, name: id, cameraId: "cam1", mode: "occupancy", polygon })));
  const vision = new VisionService({ link, zones: store, locos: () => [], layout: () => box.get(), accounts: () => broker.names(), changed: () => setImmediate(() => station.notify()) });
  open.push(() => vision.close());
  station.addExtra(() => vision.view());
  station.on("state", (s) => vision.published(s));
  const seen = () => word(station.snapshot().cameraZones);
  camera(`mqtt://127.0.0.1:${broker.view().port}`, broker.add("decke", "vision").password);
  await until(() => seen() === "---");

  broker.crashForTest();
  await until(() => !broker.view().running);
  let n = 0, slowest = 0;
  while (seen() !== "???") {
    expect(broker.view().running).toBe(false); // vor dem Neustart, nicht erst danach
    const start = performance.now(), next = 1 + (++n % 100);
    station.drive(LOCO, next, true);
    await until(() => speed() === next, 1000);
    slowest = Math.max(slowest, performance.now() - start);
  }
  expect(n).toBeGreaterThan(20); // es wurde wirklich währenddessen gefahren
  expect(slowest).toBeLessThan(500);
  expect(box.tryRequestRoute("r1")).toMatchObject({ ok: false });
  station.emergencyStop();
  await until(() => sim.power === "emergencyStop", 500);

  await until(() => seen() === "---");
  expect(events).toEqual(["MQTT-Broker: abgestürzt, startet neu"]);
  station.setPower(true);
  await until(() => station.powered);
  expect(box.tryRequestRoute("r1")).toEqual({ ok: true });
}, 60_000);
