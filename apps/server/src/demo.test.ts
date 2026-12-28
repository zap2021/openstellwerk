import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { Z21Simulator } from "@openstellwerk/simulator";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Demo, demoRefuses, registerDemoRoutes } from "./demo.js";
import { AchievementStore } from "./achievements.js";
import { Garage } from "./garage.js";
import { JsonFile } from "./json-file.js";
import { registerLayoutRoutes, SignalBox } from "./layout.js";
import { Station } from "./station.js";
import { TimetableRunner } from "./timetable.js";
import { TrainStore } from "./trains.js";

const dir = mkdtempSync(path.join(tmpdir(), "demo-"));
const station = new Station();
const box = new SignalBox(station, path.join(dir, "layout.json"), 10, 0);
const demo = new Demo(station, box, 20); // 20x faster than real time
const app = Fastify();

beforeAll(async () => { registerLayoutRoutes(app, box); registerDemoRoutes(app, demo); await app.ready(); });
afterAll(async () => { await demo.stop(); await app.close(); rmSync(dir, { recursive: true, force: true }); });

const until = async (cond: () => boolean, ms = 8000) => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const post = (url: string, payload?: object) => app.inject({ method: "POST", url, payload });
const status = (id: string) => station.snapshot().interlocking?.find((s) => s.routeId === id)?.status;

it("starts without hardware, loads the example diagram and reports itself as demo", async () => {
  expect((await app.inject({ method: "GET", url: "/api/demo" })).json()).toEqual({ active: false });
  expect(station.snapshot().demo).toBeUndefined();
  expect((await post("/api/demo", { on: true })).json()).toEqual({ active: true });
  expect(station.snapshot()).toMatchObject({ connected: true, demo: true });
  expect(box.get().blocks).toHaveLength(3);
  await until(() => station.snapshot().rmbus.some((m) => m.module === 1)); // detectors report
});

it("drives a virtual train through a route: set, entered, released", async () => {
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  await until(() => status("r1") === "set");
  await until(() => status("r1") === "running"); // the train enters the start block ...
  await until(() => status("r1") === undefined); // ... and has arrived in the target block
  expect(station.snapshot().interlocking).toEqual([]);
  await until(() => station.snapshot().rmbus.find((m) => m.module === 1)!.inputs.every((i) => !i)); // the virtual train then disappears
});

it("ends the train when its route is released before it left", async () => {
  const free = () => station.snapshot().rmbus.find((m) => m.module === 1)!.inputs.every((i) => !i);
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  await until(() => (demo as unknown as { running: Set<string> }).running.has("r1")); // the train is on its way ...
  expect((await post("/api/interlocking/r1/release")).statusCode).toBe(200); // ... but the route is cancelled
  await new Promise((r) => setTimeout(r, 400));
  expect(free()).toBe(true); // no ghost train occupied a detector
  expect(station.snapshot().interlocking).toEqual([]);
});

it("stops cleanly, and refuses to start while a real station is connected", async () => {
  expect((await post("/api/demo", { on: false })).json()).toEqual({ active: false });
  expect(station.snapshot()).toMatchObject({ connected: false });
  expect(station.snapshot().demo).toBeUndefined();
  expect((await post("/api/demo", { on: false })).statusCode).toBe(200); // idempotent

  const real = new Z21Simulator(); // stands in for real hardware
  await real.listen(21571, "127.0.0.1");
  await station.connect("127.0.0.1", 21571);
  const refused = await post("/api/demo", { on: true });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().message).toMatch(/trennen/);
  expect(station.snapshot().connected).toBe(true); // the real connection is untouched
  station.client.disconnect();
  real.close();
});

/** A fresh station with the example loaded through the demo, wired to a timetable runner. */
function rig(layoutFile = "layout.json") {
  const d = mkdtempSync(path.join(tmpdir(), "demo-tt-"));
  const st = new Station();
  const bx = new SignalBox(st, path.join(d, layoutFile), 10, 0);
  const trains = new TrainStore(path.join(d, "trains.json"));
  const runner = new TimetableRunner(st, bx, trains, path.join(d, "timetable.json"), { tickMs: 50 });
  const dm = new Demo(st, bx, 20, runner);
  runner.start();
  const done = async () => { runner.stop(); await dm.stop(); rmSync(d, { recursive: true, force: true }); };
  return { st, bx, trains, runner, dm, done };
}

it("demo start loads the example timetable, runs the clock and the first trip arrives", async () => {
  const { st, trains, runner, dm, done } = rig();
  try {
    await dm.start();
    expect(trains.list().map((t) => [t.id, t.location?.blockId, t.location?.source])).toEqual([["re1", "zufahrt", "manual"], ["s2", "zufahrt", "manual"]]);
    expect(runner.get().trips).toHaveLength(4);
    expect(runner.get().lateLimit).toBe(5);
    expect(runner.get().clock).toMatchObject({ running: true, factor: 20 });
    runner.clockAction({ action: "set", time: "05:59", factor: 120 }); // keep the test short
    const inst = () => st.snapshot().timetable?.instances.find((i) => i.tripId === "re-out");
    await until(() => inst()?.status === "done", 20000);
    expect(trains.list().find((t) => t.id === "re1")?.location).toMatchObject({ blockId: "g1", source: "carried" });
  } finally { await done(); }
}, 30000);

it("loadExample does nothing when trains or trips already exist", async () => {
  const { trains, runner, dm, done } = rig();
  try {
    await dm.start();
    const before = JSON.stringify([trains.list(), runner.get().trips]);
    expect(runner.loadExample()).toBe(false);
    expect(JSON.stringify([trains.list(), runner.get().trips])).toBe(before);
  } finally { await done(); }
});

it("loadExample loads nothing when the layout lacks the example routes", async () => {
  const { bx, trains, runner, dm, done } = rig();
  try {
    bx.save({ cols: 4, rows: 4, tiles: [{ id: "k", x: 1, y: 1, kind: "straight", rot: 0 }], routes: [] });
    expect(runner.loadExample()).toBe(false);
    await dm.start("own");
    expect(trains.list()).toEqual([]);
    expect(runner.get().trips).toEqual([]);
  } finally { await done(); }
});

/** Eine eingerichtete Anlage auf der Platte, wie auf einem echten Rechner. */
function ownPlant(layout: unknown = {
  cols: 10, rows: 5, tiles: [{ id: "w1", x: 1, y: 1, kind: "turnoutLeft", rot: 0, address: 77 }, { id: "g", x: 2, y: 1, kind: "straight", rot: 0 }],
  routes: [{ id: "r9", name: "Meine", steps: [{ tileId: "w1", state: 1 }] }], blocks: [{ id: "meiner", name: "Mein Block", tileIds: ["g"] }],
}) {
  const d = mkdtempSync(path.join(tmpdir(), "demo-own-"));
  const file = (n: string) => path.join(d, n);
  const put = (n: string, v: unknown) => writeFileSync(file(n), typeof v === "string" ? v : JSON.stringify(v));
  put("layout.json", layout);
  put("trains.json", [{ id: "t1", name: "Mein Zug", address: 9, location: { blockId: "meiner", source: "manual", since: 1 } }]);
  put("timetable.json", { trips: [{ id: "f1", trainId: "t1", routeId: "r9", departure: "10:00", dwellMinutes: 0 }], settings: { lateLimit: 7 }, clock: { running: false, base: 3600, at: 0, factor: 3 } });
  put("garage.json", [{ address: 9, name: "Meine Lok", sources: ["manual"], functionNames: {} }]);
  const garage = new Garage(file("garage.json"));
  put("achievements.json", { anlage: { stats: { starts: 4, stops: 0, estops: 0, departures: 0 }, unlocked: {}, seq: 0 }, users: {} });
  const achievements = new AchievementStore(file("achievements.json"));
  const st = new Station(garage);
  const bx = new SignalBox(st, file("layout.json"), 10, 0);
  const trains = new TrainStore(file("trains.json"));
  const runner = new TimetableRunner(st, bx, trains, file("timetable.json"), { tickMs: 20, clockSaveMs: 20 });
  const dm = new Demo(st, bx, 20, runner, [trains, garage, achievements]);
  runner.start();
  const disk = () => { JsonFile.flushPending(); return Object.fromEntries(readdirSync(d).sort().map((n) => [n, readFileSync(file(n), "utf8")])); };
  const memory = () => JSON.stringify([bx.get(), trains.list(), runner.get().trips, runner.get().lateLimit, runner.get().clock.factor, garage.list(), achievements.export()]);
  const done = async () => { runner.stop(); await dm.stop(); rmSync(d, { recursive: true, force: true }); };
  return { st, bx, trains, runner, garage, achievements, dm, disk, memory, done };
}

it.each(["bahnhof", "rundkurs", "own"] as const)("lässt eine eingerichtete Anlage unberührt (%s): Dateien während und nach der Demo, danach auch der Stand im Speicher", async (example) => {
  const p = ownPlant();
  try {
    await new Promise((r) => setTimeout(r, 60));
    const disk = p.disk(), memory = p.memory();
    await p.dm.start(example);
    expect(p.bx.get().blocks!.some((b) => b.id === "meiner")).toBe(example === "own");
    expect(p.trains.list().map((t) => t.name).includes("Mein Zug")).toBe(example === "own");
    // Was in der Demo geschieht: Lok kommt dazu, Standort und Uhr ändern sich.
    p.achievements.add("starts", 20);
    p.st.setGarageEntry(55, { name: "Demolok", source: "manual" });
    p.trains.setLocation(p.trains.list()[0]!.id, null);
    p.runner.clockAction({ action: "set", time: "12:34", factor: 60 });
    await new Promise((r) => setTimeout(r, 400));
    expect(p.disk()).toEqual(disk); // auch ein Stromausfall jetzt träfe nur die Demo
    await p.dm.stop();
    expect(p.memory()).toBe(memory);
    await new Promise((r) => setTimeout(r, 100));
    expect(p.disk()).toEqual(disk);
    p.bx.save({ ...p.bx.get(), cols: 11 }); // danach wird wieder gespeichert
    expect(JSON.parse(p.disk()["layout.json"]!).cols).toBe(11);
  } finally { await p.done(); }
});

it("nimmt ohne Angabe das eigene Gleisbild, sonst das Beispiel, und speichert auch das Beispiel nicht", async () => {
  const own = ownPlant(), fresh = ownPlant({ cols: 10, rows: 5, tiles: [], routes: [] });
  try {
    await own.dm.start();
    expect(own.bx.get().blocks).toMatchObject([{ id: "meiner" }]);
    await fresh.dm.start();
    expect(fresh.bx.get().blocks).toHaveLength(3);
    await fresh.dm.stop();
    expect(fresh.bx.get().tiles).toEqual([]);
  } finally { await own.done(); await fresh.done(); }
});

it("ein beschädigtes Gleisbild bleibt liegen und gilt danach wieder als unlesbar", async () => {
  const p = ownPlant("{ kaputt");
  try {
    expect(p.bx.addressesUnknown).toBe(true);
    await p.dm.start("bahnhof");
    expect(p.bx.get().blocks).toHaveLength(3);
    await p.dm.stop();
    expect(p.bx.addressesUnknown).toBe(true);
    expect(p.disk()["layout.json"]).toBe("{ kaputt");
  } finally { await p.done(); }
});

it("sichert vorher, was noch nicht geschrieben war, und startet nicht, wenn das misslingt", async () => {
  const p = ownPlant();
  try {
    p.bx.save({ ...p.bx.get(), cols: 12 });
    await p.dm.start("bahnhof");
    expect(JSON.parse(p.disk()["layout.json"]!).cols).toBe(12);
    await p.dm.stop();
    expect(p.bx.get().cols).toBe(12);
    p.bx.save({ ...p.bx.get(), cols: 13 });
    const flush = JsonFile.prototype.flush;
    JsonFile.prototype.flush = () => { throw new Error("voll"); };
    try { await expect(p.dm.start("bahnhof")).rejects.toThrow(/nicht gespeichert/); } finally { JsonFile.prototype.flush = flush; }
    expect([p.dm.active, p.bx.get().cols, p.trains.list()[0]!.name]).toEqual([false, 13, "Mein Zug"]);
    expect(JSON.parse(p.disk()["layout.json"]!).cols).toBe(13);
  } finally { await p.done(); }
});

it("in der Demo lehnt das Gleisbild Änderungen ab, und die Oberfläche kommt an nichts Gespeichertes", async () => {
  const p = ownPlant();
  try {
    await p.dm.start("own");
    expect(() => p.bx.save({ ...p.bx.get(), cols: 12 })).toThrow(/Demo/);
  } finally { await p.done(); }
  const no: [string, string][] = [["PUT", "/api/layout"], ["POST", "/api/trains"], ["PUT", "/api/trains/:id"], ["DELETE", "/api/trains/:id"], ["POST", "/api/trips"], ["DELETE", "/api/trips/:id"], ["PUT", "/api/timetable/settings"],
    ["PUT", "/api/garage/:addr"], ["DELETE", "/api/garage/:addr"], ["PUT", "/api/garage/:addr/image"], ["DELETE", "/api/garage/:addr/image"], ["PUT", "/api/scenery"], ["PUT", "/api/layout-rules"], ["POST", "/api/zones"], ["GET", "/api/backup"], ["HEAD", "/api/backup"], ["POST", "/api/backup/restore"]];
  for (const [m, r] of no) expect([m, r, demoRefuses(m, r)]).toEqual([m, r, true]);
  const yes: [string, string][] = [["GET", "/api/layout"], ["POST", "/api/layout/tile/:id/set"], ["PUT", "/api/trains/:id/location"], ["POST", "/api/timetable/clock"], ["POST", "/api/loco/:addr/drive"], ["POST", "/api/estop"], ["POST", "/api/interlocking/:id/request"], ["POST", "/api/layout-rules/:id/run"], ["POST", "/api/scenery/objects/:id/lights"], ["POST", "/api/demo"], ["POST", "/api/users"]];
  for (const [m, r] of yes) expect([m, r, demoRefuses(m, r)]).toEqual([m, r, false]);
});
