import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import { routeIsSet, tileState, type Layout } from "@openstellwerk/protocol";
import { registerLayoutRoutes, SignalBox } from "./layout.js";
import { Station } from "./station.js";

const dir = mkdtempSync(path.join(tmpdir(), "layout-"));
const file = path.join(dir, "layout.json");
const sim = new Z21Simulator();
const station = new Station();
const box = new SignalBox(station, file, 40);
const app = Fastify();
const wire: string[] = [];

const layout: Layout = {
  cols: 10, rows: 5,
  tiles: [
    { id: "w1", x: 0, y: 0, kind: "turnoutRight", rot: 0, address: 11 },
    { id: "w2", x: 1, y: 0, kind: "turnoutLeft", rot: 0, address: 12, invert: true },
    { id: "s1", x: 2, y: 0, kind: "signal", rot: 0, signalMode: "ext", address: 5, aspects: [{ name: "Hp0", value: 0 }, { name: "Hp1", value: 16 }] },
    { id: "g1", x: 3, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 1 } },
    { id: "leer", x: 4, y: 0, kind: "turnoutLeft", rot: 0 },
  ],
  routes: [{ id: "r1", name: "Einfahrt", steps: [{ tileId: "w1", state: 1 }, { tileId: "w2", state: 1 }, { tileId: "s1", state: 1 }] }],
};

beforeAll(async () => {
  await sim.listen(21557, "127.0.0.1");
  registerLayoutRoutes(app, box);
  await app.ready();
  station.client.on("wire", (w) => { if (w.dir === "tx") wire.push(w.hex); });
});
afterAll(async () => { station.client.disconnect(); sim.close(); await app.close(); rmSync(dir, { recursive: true, force: true }); });

const until = async (cond: () => boolean, ms = 3000) => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const live = () => station.snapshot();
const tile = (id: string) => box.get().tiles.find((t) => t.id === id)!;

it("stores a validated diagram, rejects a broken one, and shares it in the snapshot", async () => {
  expect((await app.inject({ method: "PUT", url: "/api/layout", payload: { cols: 1, rows: 1, tiles: [] } })).statusCode).toBe(400);
  const res = await app.inject({ method: "PUT", url: "/api/layout", payload: layout });
  expect(res.statusCode).toBe(200);
  expect(res.json().tiles).toHaveLength(5);
  expect(live().layout?.routes[0]?.name).toBe("Einfahrt");
  await new Promise((r) => setTimeout(r, 350));
  expect(JSON.parse(readFileSync(file, "utf8")).tiles).toHaveLength(5);
  expect(new SignalBox(new Station(), file).get().tiles).toHaveLength(5);
});

it("refuses to switch while disconnected", async () => {
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/w1/set", payload: { state: 1 } })).statusCode).toBe(409);
});

it("reads the positions of all linked turnouts after connecting", async () => {
  sim.turnouts.set(11, 2); // already diverging before we connect
  await station.connect("127.0.0.1", 21557);
  await until(() => tileState(tile("w1"), live()) === 1);
  await until(() => live().turnouts[12] !== undefined);
});

it("switches a turnout from the diagram and shows the reported position", async () => {
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/w1/set", payload: { state: 0 } })).statusCode).toBe(200);
  await until(() => tileState(tile("w1"), live()) === 0);
  expect(sim.turnouts.get(11)).toBe(1);
  // inverted turnout: "diverging" in the diagram is output 0 on the wire
  await app.inject({ method: "POST", url: "/api/layout/tile/w2/set", payload: { state: 1 } });
  await until(() => tileState(tile("w2"), live()) === 1);
  expect(sim.turnouts.get(12)).toBe(1);
});

it("answers clearly for bad requests", async () => {
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/nope/set", payload: { state: 0 } })).statusCode).toBe(404);
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/w1/set", payload: { state: 7 } })).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/leer/set", payload: { state: 1 } })).statusCode).toBe(409);
  expect((await app.inject({ method: "POST", url: "/api/layout/route/nope/run" })).statusCode).toBe(404);
});

it("sets a route step by step, one command at a time", async () => {
  await app.inject({ method: "POST", url: "/api/layout/tile/w2/set", payload: { state: 0 } });
  await until(() => tileState(tile("w2"), live()) === 0);
  wire.length = 0;
  const t0 = Date.now();
  const res = await app.inject({ method: "POST", url: "/api/layout/route/r1/run" });
  expect(res.json()).toEqual({ ok: true, total: 3 });
  expect(live().routeRun).toMatchObject({ routeId: "r1", running: true, total: 3 });
  expect((await app.inject({ method: "POST", url: "/api/layout/route/r1/run" })).statusCode).toBe(409);
  await until(() => live().routeRun?.running === false);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(3 * 40 - 5);
  expect(live().routeRun?.done).toBe(3);
  expect(live().routeRun?.error).toBeUndefined();
  await until(() => routeIsSet(box.get(), box.get().routes[0]!, live()));
  expect(live().extAccessories[5]).toBe(16);
});

it("keeps the detectors of the diagram subscribed and reads them", async () => {
  await until(() => live().rmbus.some((m) => m.module === 1));
  station.setMonitors({ rmbus: false }); // closing the R-BUS tab must not blind the diagram
  expect(station.client.flags & 0x02).toBe(0x02);
});

/** Eigene Zentrale und eigenes Stellwerk; `sent` nennt jeden Schaltbefehl mit Zeitpunkt. */
async function lampBox(gapMs?: number) {
  const sim = new Z21Simulator(), station = new Station();
  await sim.listen(0, "127.0.0.1");
  const box = new SignalBox(station, undefined, gapMs);
  box.save(layout);
  const { port } = sim.socket.address() as AddressInfo;
  const connect = () => station.connect("127.0.0.1", port);
  await connect();
  const sent: { key: string; value: number; at: number }[] = [];
  const turnout = station.setTurnout.bind(station), ext = station.setExtAccessory.bind(station);
  station.setTurnout = (a, o) => { sent.push({ key: `turnout:${a}`, value: o, at: performance.now() }); turnout(a, o); };
  station.setExtAccessory = (a, v) => { sent.push({ key: `ext:${a}`, value: v, at: performance.now() }); ext(a, v); };
  onTestFinished(() => { station.client.disconnect(); sim.close(); });
  return { station, box, sent, connect, keys: () => sent.map((s) => s.key) };
}
const lamp = (address: number, output: 0 | 1 = 1) => ({ type: "turnout" as const, address, output });

describe("Lampen in der Warteschlange", () => {
  it("lässt Weichen und Signale vor wartenden Lampen durch", async () => {
    const { box, sent, keys } = await lampBox(40);
    for (let a = 101; a <= 105; a++) box.queueLamp(lamp(a));
    const turnout = box.setTile("w1", 1), signal = box.setTile("s1", 1);
    await Promise.all([turnout, signal]);
    expect(keys().slice(0, 3)).toEqual(["turnout:101", "turnout:11", "ext:5"]);
    await until(() => sent.length === 7);
    expect(keys().slice(3)).toEqual(["turnout:102", "turnout:103", "turnout:104", "turnout:105"]);
  });

  it("lässt auch nacheinander gegebene Weichenbefehle nicht zwischen Lampen warten", async () => {
    const { box, keys } = await lampBox(40);
    for (let a = 101; a <= 105; a++) box.queueLamp(lamp(a));
    await box.setTile("w1", 1);
    await box.setTile("w2", 1); // so arbeitet eine Regel mit mehreren Schritten
    expect(keys().slice(0, 3)).toEqual(["turnout:101", "turnout:11", "turnout:12"]);
  });

  it("hält 250 ms Abstand auch zwischen Lampe und Weiche", async () => {
    const { box, sent } = await lampBox();
    box.queueLamp(lamp(101));
    box.queueLamp(lamp(102));
    await box.setTile("w1", 1);
    await until(() => sent.length === 3);
    expect(sent[1]!.key).toBe("turnout:11");
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(245);
    expect(sent[2]!.at - sent[1]!.at).toBeGreaterThanOrEqual(245);
  });

  it("sendet je Lampe nur den neuesten Wert", async () => {
    const { box, sent } = await lampBox(40);
    box.queueLamp(lamp(101));
    for (const output of [1, 0, 1, 0] as const) box.queueLamp(lamp(102, output));
    box.queueLamp(lamp(103));
    await until(() => sent.length === 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.map((s) => [s.key, s.value])).toEqual([["turnout:101", 1], ["turnout:102", 0], ["turnout:103", 1]]);
  });

  it("lässt eine Fahrstraße nicht scheitern, wenn Lampen warten und die Verbindung abbricht", async () => {
    const { station, box, sent, keys, connect } = await lampBox(40);
    for (let a = 101; a <= 105; a++) box.queueLamp(lamp(a));
    const { finished } = box.runRoute("r1");
    await until(() => station.snapshot().routeRun?.done === 3); // alles gestellt, die Lampen warten noch
    station.client.disconnect();
    await finished;
    expect(station.snapshot().routeRun).toEqual({ routeId: "r1", done: 3, total: 3, running: false });
    expect(keys()).toEqual(["turnout:101", "turnout:11", "turnout:12", "ext:5"]);
    await connect();
    await box.setTile("w1", 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.slice(4).map((s) => [s.key, s.value])).toEqual([["turnout:11", 0]]); // die alten Lampenbefehle sind verfallen
  });

  it("kennt alle Adressen des Gleisbilds und schaltet dort keine Lampe, auch keine wartende", async () => {
    const { box, sent } = await lampBox(40);
    expect([...box.addresses()].sort()).toEqual(["ext:5", "turnout:11", "turnout:12"]);
    box.queueLamp(lamp(101));
    box.queueLamp(lamp(102));
    box.queueLamp(lamp(103));
    box.queueLamp(lamp(11));
    box.dropLamp("turnout:103");
    const saved = vi.fn();
    box.onSaved(saved);
    box.save({ ...layout, tiles: [...layout.tiles, { id: "dkw", x: 5, y: 0, kind: "doubleSlip", rot: 0, address: 90, address2: 102 }] });
    expect(saved).toHaveBeenCalledTimes(1);
    expect([...box.addresses()].sort()).toEqual(["ext:5", "turnout:102", "turnout:11", "turnout:12", "turnout:90"]);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent.map((s) => s.key)).toEqual(["turnout:101"]);
  });
});
