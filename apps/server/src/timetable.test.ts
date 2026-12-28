import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import type { CameraZoneState, Layout } from "@openstellwerk/protocol";
import type { Instance } from "@openstellwerk/timetable";
import { SignalBox } from "./layout.js";
import { Station } from "./station.js";
import { registerTrainRoutes, TrainStore } from "./trains.js";
import { registerTimetableRoutes, TimetableRunner } from "./timetable.js";

const dir = mkdtempSync(path.join(tmpdir(), "timetable-"));
const files = { layout: path.join(dir, "layout.json"), trains: path.join(dir, "trains.json"), timetable: path.join(dir, "timetable.json") };
const sim = new Z21Simulator();
const station = new Station();
const box = new SignalBox(station, files.layout, 20, 0);
const trains = new TrainStore(files.trains);
const runner = new TimetableRunner(station, box, trains, files.timetable, { tickMs: 20 });
const app = Fastify();

const fb = (input: number) => ({ bus: "rbus" as const, module: 1, input });
const layout: Layout = {
  cols: 12, rows: 5,
  tiles: [
    { id: "w1", x: 0, y: 0, kind: "turnoutRight", rot: 0, address: 11 },
    { id: "s1", x: 1, y: 0, kind: "signal", rot: 0, signalMode: "ext", address: 5, aspects: [{ name: "Hp0", value: 0 }, { name: "Hp1", value: 16 }] },
    { id: "g1", x: 2, y: 0, kind: "straight", rot: 0, feedback: fb(1) },
    { id: "g2", x: 3, y: 0, kind: "straight", rot: 0, feedback: fb(2) },
    { id: "g3", x: 4, y: 0, kind: "straight", rot: 0, feedback: fb(3) },
    { id: "g4", x: 5, y: 0, kind: "straight", rot: 0, feedback: { bus: "loconet", feedbackAddress: 7 } },
  ],
  blocks: [
    { id: "b1", name: "Gleis 1", tileIds: ["g1"] }, { id: "b2", name: "Gleis 2", tileIds: ["g2"] },
    { id: "b3", name: "Gleis 3", tileIds: ["g3"] }, { id: "b4", name: "Gleis 4", tileIds: ["g4"] },
  ],
  routes: [
    { id: "r1", name: "1 nach 2", from: "b1", to: "b2", signal: "s1", steps: [{ tileId: "w1", state: 1 }, { tileId: "s1", state: 1 }] },
    { id: "r2", name: "3 nach 2", from: "b3", to: "b2", steps: [{ tileId: "w1", state: 1 }] },
  ],
};

let t1 = "", t2 = "";

beforeAll(async () => {
  await sim.listen(21572, "127.0.0.1");
  registerTrainRoutes(app, trains, { blockIds: () => new Set((box.get().blocks ?? []).map((b) => b.id)), onRemove: (id) => runner.removeTripsOf(id), hasActiveDeparture: (id) => runner.trainHasActiveDeparture(id) });
  registerTimetableRoutes(app, runner);
  await app.ready();
  box.save(layout);
  await station.connect("127.0.0.1", 21572);
  station.setPower(true);
  runner.start();
  runner.setSettings({ lateLimit: 120 }); // 2 real minutes at factor 60: nothing fails by lateness in these tests
  t1 = trains.save({ name: "RE 1", address: 3 }).id;
  t2 = trains.save({ name: "RB 2", address: 4 }).id;
  await until(() => station.snapshot().rmbus.some((m) => m.module === 1)); // detectors must have reported
});
afterAll(async () => { runner.stop(); station.client.disconnect(); sim.close(); await app.close(); rmSync(dir, { recursive: true, force: true }); });

const until = async (cond: () => boolean, ms = 4000) => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tt = () => station.snapshot().timetable!;
const inst = (id: string): Instance | undefined => tt().instances.find((i) => i.id === id);
const route = (id: string) => box.routeStates().find((s) => s.routeId === id)?.status;
const rm = (input: number) => station.snapshot().rmbus.find((m) => m.module === 1)?.inputs[input - 1];
const occupy = async (input: number, on: boolean) => { sim.extras.setRmBus(1, input, on); await until(() => rm(input) === on); };
const at = (time: string, start = true) => {
  runner.clockAction({ action: "stop" });
  runner.clockAction({ action: "set", time, factor: 60 });
  if (start) runner.clockAction({ action: "start" });
};
const settle = async () => until(() => !(box as unknown as { draining: boolean }).draining);

it("(a) runs a trip: waiting, set, running, done; the train is carried to the target block", async () => {
  trains.setLocation(t1, "b1");
  at("09:00", false);
  const trip = runner.saveTrip({ trainId: t1, routeId: "r1", departure: 600, destination: "Hamburg" });
  const id = `${trip.id}#0`;
  const seen: string[] = [];
  const orig = box.tryRequestRoute.bind(box);
  box.tryRequestRoute = (routeId: string) => {
    seen.push(`${routeId}:${(runner as unknown as { dispatcher: { find(i: string): Instance | undefined } }).dispatcher.find(id)?.status}`);
    return orig(routeId);
  };
  await until(() => inst(id)?.status === "planned");
  at("10:00");
  await until(() => inst(id)?.status === "set");
  box.tryRequestRoute = orig;
  expect(seen[0]).toBe("r1:waiting"); // the request is made from waiting
  await until(() => route("r1") === "set");

  await occupy(1, true);
  await until(() => inst(id)?.status === "running");
  await occupy(2, true);
  await occupy(1, false);
  await occupy(2, false);
  await until(() => inst(id)?.status === "done");
  expect(trains.get(t1)?.location).toMatchObject({ blockId: "b2", source: "carried" });
  expect(tt().trains.find((t) => t.id === t1)?.location?.blockId).toBe("b2");
  await settle();
});

it("(b) a refused route keeps the instance waiting without bypassing the interlocking", async () => {
  trains.setLocation(t2, "b3");
  await occupy(2, true); // target block occupied
  at("11:00", false);
  const trip = runner.saveTrip({ trainId: t2, routeId: "r2", departure: 661 });
  const id = `${trip.id}#0`;
  at("11:01");
  await until(() => inst(id)?.status === "waiting" && /besetzt/.test(inst(id)?.reason ?? ""));
  for (let i = 0; i < 5; i++) {
    await sleep(30);
    expect(inst(id)?.status).toBe("waiting");
    expect(inst(id)?.reason).toMatch(/besetzt/); // retried every tick, never "no answer"
    expect(route("r2")).toBeUndefined(); // nothing locked while waiting
  }
  await occupy(2, false);
  await until(() => inst(id)?.status === "set");
  expect(route("r2")).toBeDefined();
  await until(() => route("r2") === "set");
  box.releaseRoute("r2"); // operator cancels the unused route
  await until(() => inst(id)?.status === "cancelled");
  await settle();
});

it("(b2) a permanently refused route is tried once per tick, and the waiting instance can be cancelled", async () => {
  trains.setLocation(t2, "b3");
  await occupy(2, true);
  at("11:10", false);
  const trip = runner.saveTrip({ trainId: t2, routeId: "r2", departure: 671 });
  const id = `${trip.id}#0`;
  at("11:11");
  await until(() => inst(id)?.status === "waiting" && /besetzt/.test(inst(id)?.reason ?? ""));
  const r = runner as unknown as { step(): void };
  const origStep = r.step.bind(runner);
  const origReq = box.tryRequestRoute.bind(box);
  let ticks = 0, requests = 0;
  r.step = () => { ticks++; origStep(); };
  box.tryRequestRoute = (routeId: string) => { requests++; return origReq(routeId); };
  await sleep(400);
  r.step = origStep;
  box.tryRequestRoute = origReq;
  expect(ticks).toBeGreaterThan(5);
  expect(requests).toBeGreaterThanOrEqual(ticks - 2);
  expect(requests).toBeLessThanOrEqual(ticks + 1); // once per tick, not twice

  const res = await app.inject({ method: "POST", url: `/api/timetable/instances/${encodeURIComponent(id)}/cancel` });
  expect(res.statusCode).toBe(200);
  expect(inst(id)).toMatchObject({ status: "cancelled", reason: "vom Bediener" });
  await occupy(2, false);
  expect(runner.removeTrip(trip.id)).toBe(true);
});

it("(h) a route that completed just before a layout save still ends the trip as done", async () => {
  trains.setLocation(t1, "b1");
  at("11:30", false);
  const trip = runner.saveTrip({ trainId: t1, routeId: "r1", departure: 691 });
  const id = `${trip.id}#0`;
  at("11:31");
  await until(() => inst(id)?.status === "set");
  await until(() => route("r1") === "set");
  await occupy(1, true);
  await until(() => inst(id)?.status === "running");
  await occupy(2, true);
  await occupy(1, false);
  runner.stop(); // no tick between the end of the route and the save
  await occupy(2, false);
  await until(() => route("r1") === undefined);
  box.save(layout);
  runner.start();
  await until(() => inst(id)?.status !== "running");
  expect(inst(id)?.status).toBe("done");
  expect(trains.get(t1)?.location).toMatchObject({ blockId: "b2", source: "carried" });
  await settle();
});

it("(b3) two waiting departures of one train, the first refused: the second is not left pending and can be cancelled", async () => {
  trains.setLocation(t2, "b3");
  await occupy(2, true); // the first departure is refused every tick
  at("11:20", false);
  const trip = runner.saveTrip({ trainId: t2, routeId: "r2", departure: 680, repeat: { every: 1, until: 681 } });
  const [a, b] = [`${trip.id}#0`, `${trip.id}#1`];
  at("11:21");
  await until(() => inst(a)?.status === "waiting" && inst(b)?.status === "waiting" && /besetzt/.test(inst(a)?.reason ?? ""));
  for (let i = 0; i < 5; i++) {
    await sleep(30);
    expect(inst(b)?.reason).not.toBe("Keine Antwort der Sicherung");
  }
  const res = await app.inject({ method: "POST", url: `/api/timetable/instances/${encodeURIComponent(b)}/cancel` });
  expect(res.statusCode).toBe(200);
  expect(inst(b)).toMatchObject({ status: "cancelled", reason: "vom Bediener" });
  expect((await app.inject({ method: "POST", url: `/api/timetable/instances/${encodeURIComponent(a)}/cancel` })).statusCode).toBe(200);
  await occupy(2, false);
  expect(runner.removeTrip(trip.id)).toBe(true);
});

it("(h2) ended events are not drained while disconnected: a route completed before the drop still ends done", async () => {
  trains.setLocation(t1, "b1");
  at("11:40", false);
  const trip = runner.saveTrip({ trainId: t1, routeId: "r1", departure: 701 });
  const id = `${trip.id}#0`;
  at("11:41");
  await until(() => inst(id)?.status === "set");
  await until(() => route("r1") === "set");
  await occupy(1, true);
  await until(() => inst(id)?.status === "running");
  await occupy(2, true);
  runner.stop(); // the end of the route reaches the runner only after the reconnect
  await occupy(1, false); // arrived: the route completes
  await occupy(2, false);
  await until(() => route("r1") === undefined);
  station.client.disconnect();
  runner.start();
  await sleep(100); // several ticks while disconnected
  expect(inst(id)?.status).toBe("running");
  await station.connect("127.0.0.1", 21572);
  station.setPower(true);
  await until(() => inst(id)?.status !== "running");
  expect(inst(id)?.status).toBe("done");
  expect(trains.get(t1)?.location).toMatchObject({ blockId: "b2", source: "carried" });
  await until(() => station.snapshot().rmbus.some((m) => m.module === 1));
  await settle();
});

it("(d) a route deleted after the trip was created fails the instance", async () => {
  at("12:00", false);
  const trip = runner.saveTrip({ trainId: t2, routeId: "r2", departure: 721 });
  const id = `${trip.id}#0`;
  box.save({ ...layout, routes: layout.routes.filter((r) => r.id !== "r2") });
  at("12:01");
  await until(() => inst(id)?.status === "failed");
  expect(inst(id)?.reason).toBe("Fahrstraße nicht mehr vorhanden");
  expect(runner.removeTrip(trip.id)).toBe(true);
  box.save(layout);
});

it("(e) detection moves an idle train, but not one on a trip", async () => {
  trains.setLocation(t1, "b2");
  sim.setLocoNetOccupancy(7, true, 3);
  await until(() => trains.get(t1)?.location?.source === "detected");
  expect(trains.get(t1)?.location?.blockId).toBe("b4");

  sim.setLocoNetOccupancy(7, false, 3);
  await until(() => station.snapshot().loconetDetectors.find((d) => d.feedbackAddress === 7)?.occupied === false);
  trains.setLocation(t1, "b1");
  at("13:00", false);
  const trip = runner.saveTrip({ trainId: t1, routeId: "r1", departure: 781 });
  const id = `${trip.id}#0`;
  at("13:01");
  await until(() => inst(id)?.status === "set");
  sim.setLocoNetOccupancy(7, true, 3);
  await until(() => station.snapshot().loconetDetectors.find((d) => d.feedbackAddress === 7)?.occupied === true);
  await sleep(150);
  expect(trains.get(t1)?.location).toMatchObject({ blockId: "b1", source: "manual" }); // ignored during the trip

  await until(() => route("r1") === "set");
  box.releaseRoute("r1");
  await until(() => inst(id)?.status === "cancelled");
  await until(() => trains.get(t1)?.location?.blockId === "b4"); // after the trip it applies again
  sim.setLocoNetOccupancy(7, false, 3);
  await settle();
});

it("(e2) a loco reported in several blocks at once stays where it was; crossing a zone border moves it once", async () => {
  await until(() => station.snapshot().loconetDetectors.every((d) => !d.occupied));
  runner.stop(); // the ticks are made by hand
  const cam = (id: string, x: number) => ({ id, x, y: 1, kind: "straight" as const, rot: 0 as const, feedback: { bus: "camera" as const, zone: id } });
  box.save({ ...layout, tiles: [...layout.tiles, cam("z5", 0), cam("z6", 1), cam("z7", 2)], blocks: [...layout.blocks!, ...["5", "6", "7"].map((n) => ({ id: `b${n}`, name: `Gleis ${n}`, tileIds: [`z${n}`] }))] });
  let zones: CameraZoneState[] = [];
  const extras = (station as unknown as { extras: unknown[] }).extras;
  station.addExtra(() => ({ cameraZones: zones }));
  const moved = vi.spyOn(trains, "setDetected");
  /** One tick with these zones occupied, each with or without the loco; returns the location of the train. */
  const tick = (seen: Record<string, boolean>) => {
    zones = Object.entries(seen).map(([id, loco]) => ({ id, mode: "occupancy", occupied: true, locos: loco ? [{ address: 3, direction: "unknown" }] : [] }));
    (runner as unknown as { step(): void }).step();
    return trains.get(t1)?.location?.blockId;
  };
  try {
    trains.setLocation(t1, "b5");
    expect(tick({ z5: true })).toBe("b5");
    expect(tick({ z5: true, z6: true })).toBe("b5"); // both cameras see it
    expect(tick({ z5: false, z6: true })).toBe("b6"); // the old zone is still occupied, but no longer names it
    expect(tick({ z5: true, z6: true })).toBe("b6");
    expect(tick({ z6: true })).toBe("b6");
    expect(moved.mock.calls).toEqual([[t1, "b6"]]);
    expect(tick({ z5: true, z7: true })).toBe("b6"); // neither is certain
    expect(tick({ z7: true })).toBe("b7");
    expect(moved).toHaveBeenCalledTimes(2);
  } finally {
    moved.mockRestore();
    extras.pop();
    box.save(layout);
    runner.start();
  }
});

it("(g) HTTP: validation, conflicts and the snapshot limit", async () => {
  const req = (method: "POST" | "PUT" | "DELETE" | "GET", url: string, payload?: object) => app.inject({ method, url, payload });
  expect((await req("POST", "/api/trips", { trainId: "nope", routeId: "r1", departure: 600 })).statusCode).toBe(400);
  expect((await req("POST", "/api/trips", { trainId: t1, routeId: "nope", departure: 600 })).statusCode).toBe(400);
  expect((await req("PUT", "/api/trips/unknown", { trainId: t1, routeId: "r1", departure: 600 })).statusCode).toBe(404);
  expect((await req("PUT", "/api/timetable/settings", { lateLimit: 0 })).statusCode).toBe(400);
  expect((await req("PUT", "/api/timetable/settings", { lateLimit: 120 })).json()).toEqual({ lateLimit: 120 });
  expect((await req("POST", "/api/timetable/instances/x/cancel")).statusCode).toBe(404);
  expect((await req("POST", "/api/timetable/clock", { action: "set", time: "25:00" })).statusCode).toBe(400);
  expect((await req("POST", "/api/timetable/clock", { action: "jump" })).statusCode).toBe(400);

  // waiting: the train is not in the start block
  trains.setLocation(t2, "b1");
  at("14:00", false);
  const created = await req("POST", "/api/trips", { trainId: t2, routeId: "r2", departure: 840 });
  expect(created.statusCode).toBe(200);
  const waitId = created.json().id as string;
  await until(() => inst(`${waitId}#0`)?.status === "waiting");
  expect(inst(`${waitId}#0`)?.reason).toMatch(/nicht im Startblock/);
  expect((await req("PUT", `/api/trips/${waitId}`, { trainId: t2, routeId: "r2", departure: 841 })).statusCode).toBe(409);
  expect((await req("DELETE", `/api/trips/${waitId}`)).statusCode).toBe(409);
  expect((await req("POST", `/api/timetable/instances/${encodeURIComponent(`${waitId}#0`)}/cancel`)).statusCode).toBe(200);
  expect(inst(`${waitId}#0`)?.status).toBe("cancelled");
  expect((await req("DELETE", `/api/trips/${waitId}`)).json()).toEqual({ removed: true });

  // running: cancel is refused
  trains.setLocation(t1, "b1");
  const run = (await req("POST", "/api/trips", { trainId: t1, routeId: "r1", departure: 841 })).json() as { id: string };
  const runId = `${run.id}#0`;
  at("14:01");
  await until(() => inst(runId)?.status === "set");
  await until(() => route("r1") === "set");
  expect((await req("PUT", `/api/trips/${run.id}`, { trainId: t1, routeId: "r1", departure: 842 })).statusCode).toBe(409);
  await occupy(1, true);
  await until(() => inst(runId)?.status === "running");
  expect((await req("POST", `/api/timetable/instances/${encodeURIComponent(runId)}/cancel`)).statusCode).toBe(409);
  expect((await req("DELETE", `/api/trips/${run.id}`)).statusCode).toBe(409);
  expect(() => runner.replaceAll({ trips: [], lateLimit: 5 })).toThrow(expect.objectContaining({ statusCode: 409 }));
  await occupy(2, true);
  await occupy(1, false);
  await occupy(2, false);
  await until(() => inst(runId)?.status === "done");
  expect((await req("DELETE", `/api/trips/${run.id}`)).statusCode).toBe(200);
  await settle();

  // a repeat every minute: 190 departures, at most 40 in the snapshot, ordered by departure
  at("15:00", false);
  const many = (await req("POST", "/api/trips", { trainId: t2, routeId: "r2", departure: 900, repeat: { every: 1, until: 1089 } })).json() as { id: string };
  await until(() => tt().instances.filter((i) => i.tripId === many.id).length > 0);
  const list = tt().instances;
  expect(list.length).toBe(40);
  const keys = list.map((i) => i.day * 86400 + i.due);
  expect(keys).toEqual([...keys].sort((a, b) => a - b));
  expect(list.filter((i) => ["done", "failed", "cancelled"].includes(i.status)).length).toBeLessThanOrEqual(5);
  const got = (await req("GET", "/api/timetable")).json() as { trips: { id: string }[]; lateLimit: number; clock: { running: boolean; factor: number } };
  expect(got.trips.map((t) => t.id)).toContain(many.id);
  expect(got).toMatchObject({ lateLimit: 120, clock: { running: false, factor: 60 } });
  await req("POST", `/api/timetable/instances/${encodeURIComponent(`${many.id}#0`)}/cancel`);
  expect((await req("DELETE", `/api/trips/${many.id}`)).statusCode).toBe(200);
});

it("(c) a lost connection stops the clock; it stays stopped after reconnecting", async () => {
  at("16:00");
  expect(tt().clock.running).toBe(true);
  station.client.disconnect();
  await until(() => tt().clock.running === false);
  expect(() => runner.clockAction({ action: "start" })).toThrow(expect.objectContaining({ statusCode: 409, message: "Keine Verbindung zur Zentrale" }));
  runner.clockAction({ action: "set", time: "16:30" }); // allowed offline
  await station.connect("127.0.0.1", 21572);
  station.setPower(true);
  await sleep(100);
  expect(tt().clock.running).toBe(false);
});

it("(f) a restart: clock stopped, locations uncertain, no instances, trips kept", async () => {
  const trip = runner.saveTrip({ trainId: t1, routeId: "r1", departure: 1200 });
  at("17:00");
  trains.setLocation(t1, "b1");
  await sleep(400); // debounced writes
  const station2 = new Station();
  const box2 = new SignalBox(station2, files.layout, 20, 0);
  const trains2 = new TrainStore(files.trains);
  const runner2 = new TimetableRunner(station2, box2, trains2, files.timetable, { tickMs: 20 });
  runner2.start();
  await sleep(60);
  const s = station2.snapshot().timetable!;
  runner2.stop();
  expect(s.clock.running).toBe(false);
  expect(s.clock.factor).toBe(60);
  expect(s.instances).toEqual([]);
  expect(s.lateLimit).toBe(120);
  expect(s.trains.find((t) => t.id === t1)?.location).toMatchObject({ blockId: "b1", uncertain: true });
  expect(runner2.get().trips.map((t) => t.id)).toContain(trip.id);
});

it("removeTripsOf drops every trip of a train, also via DELETE /api/trains/:id", async () => {
  runner.saveTrip({ trainId: t2, routeId: "r2", departure: 1300 });
  runner.saveTrip({ trainId: t2, routeId: "r2", departure: 1310 });
  expect((await app.inject({ method: "DELETE", url: `/api/trains/${t2}` })).json()).toEqual({ removed: true });
  expect(runner.get().trips.some((t) => t.trainId === t2)).toBe(false);
});

it("keeps a timetable.json with a bad trip as a .invalid copy and starts without trips", () => {
  const d = mkdtempSync(path.join(tmpdir(), "timetable-bad-"));
  const f = path.join(d, "timetable.json");
  const bytes = JSON.stringify({ trips: [{ id: "x", trainId: "z", routeId: "r1", departure: 9999, dwell: 0 }], settings: { lateLimit: 7 } });
  writeFileSync(f, bytes);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const r = new TimetableRunner(new Station(), box, new TrainStore(), f);
    expect(r.get().trips).toEqual([]);
    expect(r.get().lateLimit).toBe(7); // the valid parts are still used
    const copies = readdirSync(d).filter((n) => /^timetable\.json\.invalid-\d+\.json$/.test(n));
    expect(copies.map((n) => readFileSync(path.join(d, n), "utf8"))).toEqual([bytes]);
  } finally { log.mockRestore(); rmSync(d, { recursive: true, force: true }); }
});

it("keeps an unparseable timetable.json as a .invalid copy", () => {
  const d = mkdtempSync(path.join(tmpdir(), "timetable-bad-"));
  const f = path.join(d, "timetable.json");
  writeFileSync(f, "{ nope");
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const r = new TimetableRunner(new Station(), box, new TrainStore(), f);
    expect(r.get().trips).toEqual([]);
    expect(log.mock.calls.some((c) => c[0] === "timetable.json nicht lesbar:")).toBe(true);
    const copies = readdirSync(d).filter((n) => /^timetable\.json\.invalid-\d+\.json$/.test(n));
    expect(copies.map((n) => readFileSync(path.join(d, n), "utf8"))).toEqual(["{ nope"]);
  } finally { log.mockRestore(); rmSync(d, { recursive: true, force: true }); }
});

it("the snapshot carries the server time, which alone causes no broadcast", async () => {
  const before = Date.now();
  const s = tt();
  expect(s.serverNow).toBeGreaterThanOrEqual(before);
  expect(s.serverNow).toBeLessThanOrEqual(Date.now());
  runner.clockAction({ action: "stop" });
  await sleep(60);
  let notified = 0;
  const orig = station.notify.bind(station);
  station.notify = () => { notified++; orig(); };
  await sleep(150); // several ticks, nothing changes but the time
  station.notify = orig;
  expect(notified).toBe(0);
});

it("DELETE /api/trains/:id is refused while the train has an active departure", async () => {
  const t3 = trains.save({ name: "S 3", address: 5 }).id;
  trains.setLocation(t3, "b1");
  at("18:00", false);
  const trip = runner.saveTrip({ trainId: t3, routeId: "r1", departure: 1081 });
  const id = `${trip.id}#0`;
  at("18:01");
  await until(() => inst(id)?.status === "set");
  const del = await app.inject({ method: "DELETE", url: `/api/trains/${t3}` });
  expect(del.statusCode).toBe(409);
  expect(del.json().message).toMatch(/gerade unterwegs/);
  expect(trains.get(t3)).toBeDefined();
  expect(runner.get().trips.map((t) => t.id)).toContain(trip.id);
  expect(inst(id)?.status).toBe("set");

  await until(() => route("r1") === "set");
  box.releaseRoute("r1");
  await until(() => inst(id)?.status === "cancelled");
  const ok = await app.inject({ method: "DELETE", url: `/api/trains/${t3}` });
  expect(ok.statusCode).toBe(200);
  expect(trains.get(t3)).toBeUndefined();
  expect(runner.get().trips.some((t) => t.trainId === t3)).toBe(false);
  await settle();
});

it("DELETE of an unknown trip answers 404; settings need a lateLimit key", async () => {
  const del = await app.inject({ method: "DELETE", url: "/api/trips/unknown" });
  expect(del.statusCode).toBe(404);
  expect(del.json().message).toBe("Fahrt nicht gefunden");
  for (const res of [await app.inject({ method: "PUT", url: "/api/timetable/settings" }), await app.inject({ method: "PUT", url: "/api/timetable/settings", payload: {} })]) {
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe("Verspätungsgrenze fehlt");
  }
  expect(runner.get().lateLimit).toBe(120); // not reset to the default
});

it("a running clock is saved periodically, so a restart does not roll it back to its start time", async () => {
  const r = runner as unknown as { clockSaveMs: number };
  const before = r.clockSaveMs;
  expect(before).toBe(30_000);
  const stored = () => (JSON.parse(readFileSync(files.timetable, "utf8")) as { clock: { running: boolean; baseModel: number } }).clock;
  at("19:00");
  await sleep(400); // the debounced write of the start itself
  const first = stored().baseModel;
  await sleep(200);
  expect(stored().baseModel).toBe(first); // default interval: nothing newer yet
  r.clockSaveMs = 300; // longer than the debounce of the file write
  try {
    await until(() => stored().baseModel >= first + 20); // factor 60: a model minute per real second
    expect(tt().clock.running).toBe(true); // the clock itself keeps running, unchanged
    expect(tt().clock.baseModel).toBe(19 * 3600);
    const runner2 = new TimetableRunner(new Station(), box, new TrainStore(), files.timetable, { tickMs: 20 });
    expect(runner2.get().clock.running).toBe(false);
    expect(runner2.get().clock.baseModel).toBeGreaterThanOrEqual(first + 20);
  } finally {
    r.clockSaveMs = before;
    runner.clockAction({ action: "stop" });
  }
});
