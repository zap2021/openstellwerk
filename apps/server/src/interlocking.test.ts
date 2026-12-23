import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Z21Simulator } from "@openstellwerk/simulator";
import type { Layout } from "@openstellwerk/protocol";
import { registerLayoutRoutes, SignalBox } from "./layout.js";
import { Station } from "./station.js";

const dir = mkdtempSync(path.join(tmpdir(), "interlocking-"));
const sim = new Z21Simulator();
const station = new Station();
const box = new SignalBox(station, path.join(dir, "layout.json"), 20, 0);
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
    { id: "w1b", x: 5, y: 0, kind: "turnoutRight", rot: 0, address: 11 }, // same hardware turnout as w1, drawn a second time
  ],
  blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["g1"] }, { id: "b2", name: "Gleis 2", tileIds: ["g2"] }, { id: "b3", name: "Gleis 3", tileIds: ["g3"] }],
  routes: [
    { id: "r1", name: "1 nach 2", from: "b1", to: "b2", signal: "s1", steps: [{ tileId: "w1", state: 1 }, { tileId: "s1", state: 1 }] },
    { id: "r2", name: "3 nach 2", from: "b3", to: "b2", steps: [{ tileId: "w1", state: 1 }] },
  ],
};

beforeAll(async () => {
  await sim.listen(21570, "127.0.0.1");
  registerLayoutRoutes(app, box);
  await app.ready();
  await app.inject({ method: "PUT", url: "/api/layout", payload: layout });
  await station.connect("127.0.0.1", 21570);
  station.setPower(true);
});
afterAll(async () => { station.client.disconnect(); sim.close(); await app.close(); rmSync(dir, { recursive: true, force: true }); });

const until = async (cond: () => boolean, ms = 3000) => {
  for (let i = 0; i < ms / 20 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(cond()).toBe(true);
};
const status = (id: string) => station.snapshot().interlocking?.find((s) => s.routeId === id)?.status;
const post = (url: string, payload?: object) => app.inject({ method: "POST", url, payload });

it("sets a route: turnouts first, signal last, then locks everything", async () => {
  await until(() => station.snapshot().rmbus.some((m) => m.module === 1)); // detectors must have reported
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  await until(() => status("r1") === "set");
  expect(sim.turnouts.get(11)).toBe(2);
  await until(() => station.snapshot().extAccessories[5] === 16); // the signal command follows the status change

  // locked against hand switching, free switching and the conflicting route
  const manual = await post("/api/layout/tile/w1/set", { state: 0 });
  expect(manual.statusCode).toBe(409);
  expect(manual.json().message).toMatch(/verriegelt/);
  // the same turnout drawn as another tile is locked just the same (it is the address that is locked)
  const twin = await post("/api/layout/tile/w1b/set", { state: 0 });
  expect(twin.statusCode).toBe(409);
  expect(twin.json().message).toMatch(/verriegelt/);
  expect(sim.turnouts.get(11)).toBe(2);
  expect((await post("/api/layout/route/r2/run")).statusCode).toBe(409);
  const conflict = await post("/api/interlocking/r2/request");
  expect(conflict.statusCode).toBe(409);
  expect(conflict.json().message).toMatch(/Gleis 2/);
  // and the diagram cannot be replaced under a running route
  expect((await app.inject({ method: "PUT", url: "/api/layout", payload: layout })).statusCode).toBe(409);
});

it("puts the signal back to Halt when the train enters and releases when it has arrived", async () => {
  sim.extras.setRmBus(1, 1, true); // train in block 1
  await until(() => status("r1") === "running");
  await until(() => station.snapshot().extAccessories[5] === 0);
  expect((await post("/api/interlocking/r1/release")).statusCode).toBe(409); // needs force while a train is inside

  sim.extras.setRmBus(1, 2, true); // head in block 2, tail still in block 1
  await new Promise((r) => setTimeout(r, 150));
  expect(status("r1")).toBe("running");
  sim.extras.setRmBus(1, 1, false); // arrived: the train may stay in the target block
  await until(() => status("r1") === undefined);
  sim.extras.setRmBus(1, 2, false); // the following tests need the block free
  await until(() => station.snapshot().rmbus.find((m) => m.module === 1)?.inputs[1] === false);
  expect((await post("/api/layout/tile/w1/set", { state: 0 })).statusCode).toBe(200); // unlocked again
  expect(box.drainEnded()).toEqual([{ routeId: "r1", reason: "completed" }]);
  expect(box.drainEnded()).toEqual([]);
});

it("refuses a route when its block is occupied, and lets the operator force-release", async () => {
  sim.extras.setRmBus(1, 2, true); // the target block
  await until(() => station.snapshot().rmbus.find((m) => m.module === 1)?.inputs[1] === true);
  const busy = await post("/api/interlocking/r2/request");
  expect(busy.statusCode).toBe(409);
  expect(busy.json().message).toMatch(/besetzt/);
  sim.extras.setRmBus(1, 2, false);
  await until(() => station.snapshot().rmbus.find((m) => m.module === 1)?.inputs[1] === false);

  expect((await post("/api/interlocking/r2/request")).statusCode).toBe(200);
  await until(() => status("r2") === "set");
  expect((await post("/api/interlocking/r2/release")).statusCode).toBe(200); // unused route: plain cancel
  expect(status("r2")).toBeUndefined();
  expect((await post("/api/interlocking/r2/release")).statusCode).toBe(409);
  expect((await post("/api/interlocking/nope/request")).statusCode).toBe(409);
});

it("refuses switching a locked address by hand, also for the direct endpoints", async () => {
  box.assertAddressFree("turnout", 11); // nothing locked yet
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  await until(() => status("r1") === "set");
  expect(() => box.assertAddressFree("turnout", 11)).toThrow(/Adresse 11.*„1 nach 2“.*verriegelt/);
  expect(() => box.assertAddressFree("ext", 5)).toThrow(/verriegelt/); // the start signal
  expect(() => box.assertAddressFree("turnout", 99)).not.toThrow();
  expect(() => box.assertAddressFree("ext", 6)).not.toThrow();
  expect((await post("/api/interlocking/r1/release")).statusCode).toBe(200);
  expect(() => box.assertAddressFree("turnout", 11)).not.toThrow();
});

it("stops its timer when the last route is released by hand", async () => {
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  expect((box as unknown as { ticker?: unknown }).ticker).toBeDefined();
  await until(() => status("r1") === "set");
  await post("/api/interlocking/r1/release");
  expect((box as unknown as { ticker?: unknown }).ticker).toBeUndefined();
});

it("lets signal Halt overtake a long switching job", async () => {
  await until(() => !(box as unknown as { draining: boolean }).draining); // earlier tests may still be sending
  const sent: number[] = [];
  const orig = station.setTurnout.bind(station);
  station.setTurnout = (addr: number, out: 0 | 1) => { sent.push(addr); orig(addr, out); };
  const q = box as unknown as { enqueue(c: { type: "turnout"; address: number; output: 0 | 1 }[], onStep?: undefined, urgent?: boolean): Promise<void> };
  const t = (address: number) => ({ type: "turnout" as const, address, output: 1 as const });
  const slow = q.enqueue([t(101), t(102), t(103), t(104), t(105), t(106)]);
  for (let i = 0; i < 400 && !sent.includes(101); i++) await new Promise((r) => setTimeout(r, 1)); // 101 is out, 102 is next
  const urgent = q.enqueue([t(900)], undefined, true);
  await Promise.all([slow, urgent]);
  station.setTurnout = orig;
  expect(sent.filter((a) => a >= 100)).toEqual([101, 900, 102, 103, 104, 105, 106]); // one at a time, Halt right after the one in flight
});

it("drops a queued, older command for the same address when an urgent one arrives (no Fahrt after Halt)", async () => {
  await until(() => !(box as unknown as { draining: boolean }).draining);
  const sent: { address: number; value: number }[] = [];
  const orig = station.setExtAccessory.bind(station);
  const origT = station.setTurnout.bind(station);
  station.setExtAccessory = (address: number, value: number) => { sent.push({ address, value }); orig(address, value); };
  station.setTurnout = (addr: number, out: 0 | 1) => { origT(addr, out); };
  type Cmd = { type: "turnout"; address: number; output: 0 | 1 } | { type: "ext"; address: number; value: number };
  const q = box as unknown as { enqueue(c: Cmd[], onStep?: (n: number) => void, urgent?: boolean): Promise<void> };
  const turnout = (address: number): Cmd => ({ type: "turnout", address, output: 1 });
  const ext = (address: number, value: number): Cmd => ({ type: "ext", address, value });
  // busy queue: a turnout is in flight, the signal's Fahrt (value 16) waits behind a second one
  const busy = q.enqueue([turnout(201), turnout(202), ext(777, 16)]);
  await until(() => (box as unknown as { pending: unknown[] }).pending.length === 2 || (box as unknown as { pending: unknown[] }).pending.length === 3);
  const halt = q.enqueue([ext(777, 0)], undefined, true);
  await Promise.all([busy, halt]); // the dropped Fahrt must not leave its job hanging
  station.setExtAccessory = orig;
  station.setTurnout = origT;
  expect(sent.filter((c) => c.address === 777)).toEqual([{ address: 777, value: 0 }]);
});

it("tryRequestRoute reports instead of throwing", async () => {
  await until(() => !(box as unknown as { draining: boolean }).draining);
  expect(box.tryRequestRoute("r1")).toEqual({ ok: true });
  const again = box.tryRequestRoute("r1");
  expect(again.ok).toBe(false);
  expect(again.ok === false && again.reason).toMatch(/schon angefordert/);
  expect(box.tryRequestRoute("nope").ok).toBe(false);
  box.releaseRoute("r1");
  await until(() => !(box as unknown as { draining: boolean }).draining);
});

it("keeps a completed end event across a layout save before it was drained", async () => {
  await until(() => !(box as unknown as { draining: boolean }).draining);
  box.drainEnded();
  expect((await post("/api/interlocking/r1/request")).statusCode).toBe(200);
  await until(() => status("r1") === "set");
  const rm = (i: number) => station.snapshot().rmbus.find((m) => m.module === 1)?.inputs[i - 1];
  const occupy = async (i: number, on: boolean) => { sim.extras.setRmBus(1, i, on); await until(() => rm(i) === on); };
  await occupy(1, true);
  await until(() => status("r1") === "running");
  await occupy(2, true);
  await occupy(1, false);
  await occupy(2, false);
  await until(() => status("r1") === undefined);
  box.save(layout); // replaces the interlocking before anyone drained
  expect(box.drainEnded()).toEqual([{ routeId: "r1", reason: "completed" }]);
  expect(box.drainEnded()).toEqual([]);
  await until(() => !(box as unknown as { draining: boolean }).draining);
});

it("puts the route signals to Halt on every connect while no route is active", async () => {
  const sim2 = new Z21Simulator();
  await sim2.listen(21573, "127.0.0.1");
  const file = path.join(dir, "layout2.json");
  writeFileSync(file, JSON.stringify(layout));
  const st = new Station();
  const box2 = new SignalBox(st, file, 5, 0);
  try {
    sim2.extras.extAccessories.set(5, 16);
    await st.connect("127.0.0.1", 21573);
    await until(() => sim2.extras.extAccessories.get(5) === 0);
    sim2.extras.extAccessories.set(5, 16); // someone cleared it by hand while we were away
    st.client.disconnect();
    await st.connect("127.0.0.1", 21573);
    await until(() => sim2.extras.extAccessories.get(5) === 0);

    st.setPower(true);
    await until(() => st.powered);
    // with a cleared route a reconnect finds no detector reports yet: the route goes to fault and its signal to Halt
    await until(() => st.snapshot().rmbus.some((m) => m.module === 1));
    expect(box2.tryRequestRoute("r1")).toEqual({ ok: true });
    await until(() => sim2.extras.extAccessories.get(5) === 16);
    await until(() => !(box2 as unknown as { draining: boolean }).draining);
    const halts = vi.spyOn(box2 as unknown as { routeSignalHalts(): unknown[] }, "routeSignalHalts");
    st.client.disconnect();
    await st.connect("127.0.0.1", 21573);
    await new Promise((r) => setTimeout(r, 100));
    expect(box2.routeStates()[0]?.status).toBe("fault");
    expect(sim2.extras.extAccessories.get(5)).toBe(0);
    halts.mockClear();
    box2.releaseRoute("r1", true);
    st.client.disconnect();
    await st.connect("127.0.0.1", 21573); // and without a route again
    expect(halts).toHaveBeenCalledTimes(1);

    // a throw while building the Halt commands is logged and does not escape the connected handler
    halts.mockImplementationOnce(() => { throw new Error("kaputt"); });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    st.client.disconnect();
    await st.connect("127.0.0.1", 21573);
    expect(err).toHaveBeenCalledWith("Signale auf Halt fehlgeschlagen:", "kaputt");
    expect(st.client.connected).toBe(true);
    err.mockRestore();
  } finally { st.client.disconnect(); sim2.close(); }
});

it("puts the signals of the real station to Halt after a demo session (demo, then real)", async () => {
  const simA = new Z21Simulator();
  const simB = new Z21Simulator();
  await simA.listen(21574, "127.0.0.1");
  await simB.listen(21575, "127.0.0.1");
  const file = path.join(dir, "layout3.json");
  writeFileSync(file, JSON.stringify(layout));
  const st = new Station();
  new SignalBox(st, file, 5, 0);
  try {
    await st.connect("127.0.0.1", 21574);
    await until(() => simA.extras.extAccessories.get(5) === 0);
    st.client.disconnect();
    simB.extras.extAccessories.set(5, 16);
    await st.connect("127.0.0.1", 21575);
    await until(() => simB.extras.extAccessories.get(5) === 0);
  } finally { st.client.disconnect(); simA.close(); simB.close(); }
});

it("refuses to run a secured route as a plain switch list (it would skip the occupancy check)", async () => {
  const res = await post("/api/layout/route/r1/run");
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toMatch(/Gesicherte Fahrstraße/);
  expect(station.snapshot().routeRun).toBeUndefined();
});

it("replaces a waiting command for a turnout of a granted route, sends the wanted position and clears the signal only then", async () => {
  const sim3 = new Z21Simulator();
  await sim3.listen(21574, "127.0.0.1");
  const file = path.join(dir, "layout3.json");
  writeFileSync(file, JSON.stringify(layout));
  const st = new Station();
  const b = new SignalBox(st, file, 100, 0);
  const states = () => b.routeStates()[0]?.status;
  try {
    await st.connect("127.0.0.1", 21574);
    expect(b.tryRequestRoute("r1").ok, "ohne Gleisspannung keine Fahrstraße").toBe(false);
    st.setPower(true);
    await until(() => st.powered && st.snapshot().rmbus.length > 0);
    await b.setTile("w1", 1);
    await until(() => sim3.turnouts.get(11) === 2);
    void b.setTile("s1", 0); void b.setTile("w1b", 0); // waits behind the signal, wants the other position
    expect(b.tryRequestRoute("r1")).toEqual({ ok: true });
    await until(() => states() === "set");
    await new Promise((r) => setTimeout(r, 400));
    expect(sim3.turnouts.get(11)).toBe(2);
    expect(states()).toBe("set");
    // Ohne Spannung wird nichts aufgelöst, was die Melder auch sagen.
    sim3.extras.setRmBus(1, 1, true); sim3.extras.setRmBus(1, 2, true); await until(() => states() === "running");
    st.setPower(false); await until(() => !st.powered);
    sim3.extras.setRmBus(1, 1, false); sim3.extras.setRmBus(1, 2, false);
    await new Promise((r) => setTimeout(r, 200));
    expect(states()).toBe("running");
  } finally { st.client.disconnect(); sim3.close(); }
}, 15_000);
