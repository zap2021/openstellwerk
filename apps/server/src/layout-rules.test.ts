import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import type { Layout } from "@openstellwerk/protocol";
import {
  LayoutRuleEngine, LayoutRuleStore, conditionsHold, locosInBlock, missingRefs, registerLayoutRuleRoutes, validateRules,
  type LayoutRule, type RuleActions,
} from "./layout-rules.js";

/** Two blocks on R-BUS module 1 (inputs 1 and 2), a turnout on address 5, a signal on address 7 and one route. */
const layout = {
  cols: 24, rows: 12,
  tiles: [
    { id: "t1", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 1 } },
    { id: "t2", x: 1, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 2 } },
    { id: "w1", x: 2, y: 0, kind: "turnoutLeft", rot: 0, address: 5, label: "W1" },
    { id: "s1", x: 3, y: 0, kind: "signal", rot: 0, address: 7 },
    { id: "t3", x: 4, y: 0, kind: "straight", rot: 0, feedback: { bus: "loconet", feedbackAddress: 9 } },
  ],
  routes: [{ id: "r1", name: "Einfahrt", steps: [{ tileId: "w1", state: 1 }] }],
  blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["t1"] }, { id: "b2", name: "Gleis 2", tileIds: ["t2"] }, { id: "b3", name: "Gleis 3", tileIds: ["t3"] }],
} as unknown as Layout;

const live = (b1?: boolean, b2?: boolean, o: { connected?: boolean; turnouts?: Record<number, string> } = {}) => ({
  connected: o.connected ?? true,
  turnouts: o.turnouts ?? {},
  extAccessories: {},
  rmbus: b1 === undefined && b2 === undefined ? [] : [{ module: 1, inputs: [b1, b2] as boolean[] }],
  loconetDetectors: [],
  canDetectors: [],
});

const rule = (o: Partial<LayoutRule> = {}): LayoutRule => ({
  id: "x", name: "Halt", enabled: true, trigger: { type: "block", blockId: "b1", occupied: true }, conditions: [], actions: [{ type: "tile", tileId: "s1", state: 0 }], ...o,
});

function setup(rules: LayoutRule[], over: Partial<RuleActions> = {}, store = new LayoutRuleStore()) {
  const calls: string[] = [];
  const act: RuleActions = {
    setTile: async (id, state) => { calls.push(`tile ${id} ${state}`); },
    requestRoute: (id) => { calls.push(`request ${id}`); return { ok: true }; },
    releaseRoute: (id) => { calls.push(`release ${id}`); },
    activeRoutes: () => [],
    locosIn: () => [3],
    stopLoco: (a) => { calls.push(`stop ${a}`); },
    ...over,
  };
  store.replaceAll(rules);
  let t = 1_000_000;
  const engine = new LayoutRuleEngine(store, () => layout, act, () => t);
  return { calls, store, engine, tick: (ms: number) => { t += ms; vi.advanceTimersByTime(ms); } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("validateRules", () => {
  it("normalises a rule and drops empty delays", () => {
    const [r] = validateRules([{ id: " a ", name: "", trigger: { type: "block", blockId: "b1", occupied: true, holdMs: 0 }, actions: [{ type: "stopLoco", delayMs: 500 }] }]);
    expect(r).toEqual({ id: "a", name: "Regel 1", enabled: true, trigger: { type: "block", blockId: "b1", occupied: true }, conditions: [], actions: [{ type: "stopLoco", delayMs: 500 }] });
  });
  it("refuses bad input", () => {
    expect(() => validateRules({})).toThrow(/Liste/);
    expect(() => validateRules([rule(), rule()])).toThrow(/doppelt/);
    expect(() => validateRules([rule({ actions: [] })])).toThrow(/mindestens eine Aktion/);
    expect(() => validateRules([{ ...rule(), trigger: { type: "clock" } }])).toThrow(/unbekannter Auslöser/);
    expect(() => validateRules([{ ...rule(), actions: [{ type: "power" }] }])).toThrow(/unbekannte Aktion/);
    expect(() => validateRules([{ ...rule(), actions: [{ type: "route", routeId: "r1", do: "force" }] }])).toThrow(/request/);
    expect(() => validateRules([{ ...rule(), actions: [{ type: "tile", tileId: "s1", state: 0, delayMs: 70_000 }] }])).toThrow(/Verzögerung/);
    expect(() => validateRules([{ ...rule(), conditions: [{ type: "weather" }] }])).toThrow(/unbekannte Bedingung/);
    expect(() => validateRules(Array.from({ length: 101 }, (_, i) => rule({ id: `r${i}` })))).toThrow(/Höchstens/);
  });
});

describe("missingRefs and conditions", () => {
  it("names what the diagram does not have", () => {
    expect(missingRefs(rule(), layout)).toEqual([]);
    expect(missingRefs(rule({ trigger: { type: "block", blockId: "gone", occupied: true } }), layout)).toEqual(["Block fehlt im Gleisbild"]);
    expect(missingRefs(rule({ actions: [{ type: "tile", tileId: "w1", state: 3 }, { type: "route", routeId: "nope", do: "request" }] }), layout))
      .toEqual(["Lage gibt es bei diesem Feld nicht", "Fahrstraße fehlt im Gleisbild"]);
  });
  it("needs every condition; unknown states satisfy none", () => {
    const r = rule({ conditions: [{ type: "block", blockId: "b2", occupied: false }, { type: "tile", tileId: "w1", state: 1 }, { type: "route", routeId: "r1", active: false }] });
    expect(conditionsHold(r, layout, live(true, false, { turnouts: { 5: "p1" } }), new Set())).toBe(true);
    expect(conditionsHold(r, layout, live(true, true, { turnouts: { 5: "p1" } }), new Set())).toBe(false);
    expect(conditionsHold(r, layout, live(true, false), new Set())).toBe(false); // turnout position unknown
    expect(conditionsHold(r, layout, live(true, false, { turnouts: { 5: "p1" } }), new Set(["r1"]))).toBe(false);
  });
});

describe("LayoutRuleEngine", () => {
  it("does not fire on the first reading, fires on the change, and only for the matching direction", async () => {
    const { calls, engine } = setup([rule(), rule({ id: "y", trigger: { type: "block", blockId: "b1", occupied: false }, actions: [{ type: "tile", tileId: "s1", state: 1 }] })]);
    engine.onState(live(true, false));
    expect(calls).toEqual([]);
    engine.onState(live(false, false));
    expect(calls).toEqual(["tile s1 1"]);
    engine.onState(live(true, false));
    expect(calls).toEqual(["tile s1 1", "tile s1 0"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.view()[0]!.last!.results).toEqual([{ text: "Signal → Halt", ok: true }]);
  });

  it("skips unknown readings: occupied, unknown, occupied is no change", () => {
    const { calls, engine } = setup([rule()]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    engine.onState(live()); // detector gone
    engine.onState(live(true, false));
    expect(calls).toEqual(["tile s1 0"]);
  });

  it("forgets everything while disconnected", () => {
    const { calls, engine } = setup([rule()]);
    engine.onState(live(false, false));
    engine.onState(live(false, false, { connected: false }));
    engine.onState(live(true, false)); // first reading after the connect
    expect(calls).toEqual([]);
  });

  it("rests while everything is replaced: nothing fires, what was waiting is dropped, and the first reading afterwards is none", () => {
    const { calls, engine, tick } = setup([rule({ id: "a" }), rule({ id: "h", trigger: { type: "block", blockId: "b1", occupied: true, holdMs: 1000 } }), rule({ id: "d", trigger: { type: "block", blockId: "b2", occupied: true }, actions: [{ type: "tile", tileId: "s1", state: 0, delayMs: 1000 }] })]);
    engine.onState(live(false, false));
    engine.onState(live(true, true));
    expect(calls.splice(0)).toHaveLength(1);
    expect(engine.hold(() => { engine.onState(live(false, false)); engine.onState(live(true, false)); return 7; })).toBe(7);
    engine.onState(live(false, false));
    tick(5000);
    engine.onState(live(true, false));
    expect(calls).toEqual(["tile s1 0"]);
    tick(1000);
    expect(calls).toHaveLength(1 + 1);
  });

  it("takes the final state of a replacement as the starting point: nothing fires on it, the next real change does", () => {
    const { calls, engine } = setup([rule()]);
    engine.onState(live(false, false));
    engine.hold(() => { engine.onState(live(true, false)); engine.onState(live(false, false)); });
    engine.onState(live(true, false)); // the very next state
    expect(calls).toEqual(["tile s1 0"]);
    const other = setup([rule()]);
    other.engine.onState(live(false, false));
    other.engine.hold(() => other.engine.onState(live(true, false)));
    other.engine.onState(live(true, false));
    expect(other.calls).toEqual([]);
  });

  it("judges conditions by the final state of a replacement", () => {
    const { calls, engine } = setup([rule({ id: "m", trigger: { type: "manual" }, conditions: [{ type: "block", blockId: "b1", occupied: false }] })]);
    engine.onState(live(false, false));
    engine.hold(() => engine.onState(live(undefined, false)));
    expect(engine.runManual("m").results).toEqual([{ text: "Bedingungen nicht erfüllt", ok: false }]);
    expect(calls).toEqual([]);
    engine.hold(() => { engine.onState(live(false, false)); engine.onState({ ...live(false, false), connected: false }); });
    expect(() => engine.runManual("m")).toThrow(/Keine Verbindung/);
  });

  describe("a waiting loco stop when the diagram is replaced", () => {
    const stop = { type: "stopLoco" as const }, tile = { type: "tile" as const, tileId: "s1", state: 0 };
    const trigger = { type: "block" as const, blockId: "b1", occupied: true };
    /** b1 is occupied by loco 3 for 200 ms, then the diagram is replaced: from then on it names loco 7. */
    const run = (r: Partial<LayoutRule>, during?: (e: LayoutRuleEngine, store: LayoutRuleStore) => void) => {
      let loco = 3;
      const s = setup([rule({ trigger, ...r })], { locosIn: () => [loco] });
      s.engine.onState(live(false, false));
      s.engine.onState(live(true, false));
      s.tick(200);
      s.engine.hold(() => { loco = 7; during?.(s.engine, s.store); s.engine.onState(live(false, false)); });
      return s;
    };

    it("happens at once, for the loco it was meant for, and nothing else of the rule happens", () => {
      for (const r of [{ actions: [{ ...stop, delayMs: 1000 }, { ...tile, delayMs: 1000 }] }, { trigger: { ...trigger, holdMs: 1000 }, actions: [stop, tile] }]) {
        const { calls, engine, tick } = run(r);
        expect(calls).toEqual(["stop 3"]);
        tick(750);
        engine.onState(live(true, false)); // a new occupation starts its own time
        tick(100);
        expect(calls).toEqual(["stop 3"]);
      }
    });

    it("stops nothing when the hold time was already void or the conditions do not hold", () => {
      const held = { trigger: { ...trigger, holdMs: 1000 }, actions: [stop] };
      expect(run({ ...held, conditions: [{ type: "block", blockId: "b2", occupied: true }] }).calls).toEqual([]);
      const { calls, engine, tick } = setup([rule(held)]);
      for (const b1 of [false, true, false]) engine.onState(live(b1, false));
      engine.hold(() => engine.onState(live(true, false)));
      tick(2000);
      expect(calls).toEqual([]);
    });

    it("also when the rule itself goes; a failing stop does not keep the replacement from finishing", () => {
      expect(run({ actions: [{ ...stop, delayMs: 1000 }] }, (e, store) => { store.replaceAll([]); e.cancelPending(["x"]); }).calls).toEqual(["stop 3"]);
      const s = setup([rule({ actions: [{ ...stop, delayMs: 1000 }] })], { stopLoco: () => { throw new Error("getrennt"); } });
      s.engine.onState(live(false, false));
      s.engine.onState(live(true, false));
      expect(s.engine.hold(() => { s.engine.onState(live(true, false)); return 1; })).toBe(1);
    });
  });

  it("keeps waiting actions when the replacement was refused before it began", () => {
    const { calls, engine, tick } = setup([rule({ actions: [{ type: "tile", tileId: "s1", state: 0, delayMs: 1000 }] })]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    expect(() => engine.hold(() => { throw new Error("abgelehnt"); })).toThrow("abgelehnt");
    tick(1000);
    expect(calls).toHaveLength(1);
  });

  it("waits for the hold time and gives up when the block flickers", () => {
    const { calls, engine, tick } = setup([rule({ trigger: { type: "block", blockId: "b1", occupied: true, holdMs: 1000 } })]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    tick(500);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    tick(600); // the first timer ends here: the block is occupied again, but not without interruption
    expect(calls).toEqual([]);
    tick(400);
    expect(calls).toEqual(["tile s1 0"]);
  });

  it("gives up the hold time when the detector drops out, and does not count the return as a change", () => {
    const { calls, engine, tick } = setup([rule({ trigger: { type: "block", blockId: "b1", occupied: true, holdMs: 1000 } })]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    tick(500);
    engine.onState(live(undefined, false)); // the detector stops reporting during the hold time
    tick(600);
    expect(calls).toEqual([]); // nothing known about the block any more: not "held for 1 s"
    engine.onState(live(true, false)); // reports again: that is a first reading, not a new change
    tick(2000);
    expect(calls).toEqual([]);
    engine.onState(live(false, false));
    engine.onState(live(true, false)); // a real change after that works as before
    tick(1000);
    expect(calls).toEqual(["tile s1 0"]);
  });

  it("keeps a minimum distance per rule", () => {
    const { calls, engine, tick } = setup([rule()]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    engine.onState(live(false, false));
    tick(500);
    engine.onState(live(true, false));
    expect(calls).toHaveLength(1);
    engine.onState(live(false, false));
    tick(2000);
    engine.onState(live(true, false));
    expect(calls).toHaveLength(2);
  });

  it("checks the conditions and says so when they do not hold", () => {
    const { calls, engine } = setup([rule({ conditions: [{ type: "block", blockId: "b2", occupied: false }] })]);
    engine.onState(live(false, true));
    engine.onState(live(true, true));
    expect(calls).toEqual([]);
    expect(engine.view()[0]!.last!.results).toEqual([{ text: "Bedingungen nicht erfüllt", ok: false }]);
  });

  it("delays actions, and saving the rules drops what is still waiting", () => {
    const { calls, engine, store, tick } = setup([rule({ actions: [{ type: "route", routeId: "r1", do: "request", delayMs: 3000 }, { type: "stopLoco" }] })]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    expect(calls).toEqual(["stop 3"]);
    tick(3000);
    expect(calls).toEqual(["stop 3", "request r1"]);

    engine.onState(live(false, false));
    tick(2000);
    engine.onState(live(true, false));
    store.replaceAll(store.list());
    engine.cancelPending();
    tick(5000);
    expect(calls).toEqual(["stop 3", "request r1", "stop 3"]);
  });

  it("saving one rule keeps the waiting actions of the others", () => {
    const store: LayoutRuleStore = new LayoutRuleStore(undefined, (ids) => engine?.cancelPending(ids));
    let engine: LayoutRuleEngine | undefined;
    const s = setup([rule({ actions: [{ type: "stopLoco", delayMs: 3000 }] })], {}, store);
    const { calls, tick } = s;
    engine = s.engine;
    const own = store.list()[0]!;
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    store.replaceAll([own, { ...own, id: "neu", name: "Neue Regel", enabled: false }]);
    tick(3000);
    expect(calls).toEqual(["stop 3"]);
    engine.onState(live(false, false)); tick(3000);
    engine.onState(live(true, false));
    store.replaceAll([{ ...own, name: "geändert" }]);
    tick(5000);
    expect(calls).toEqual(["stop 3"]);
  });

  it("reports a locked tile, a refused route and a block without a known loco", async () => {
    const { engine } = setup(
      [rule({ actions: [{ type: "tile", tileId: "w1", state: 1 }, { type: "route", routeId: "r1", do: "request" }, { type: "route", routeId: "r1", do: "release" }, { type: "stopLoco" }] })],
      {
        setTile: async () => { throw new Error("Feld ist durch Fahrstraße „Einfahrt“ verriegelt"); },
        requestRoute: () => ({ ok: false, reason: "Block belegt" }),
        releaseRoute: () => { throw new Error("Auflösen nicht möglich"); },
        locosIn: () => [],
      },
    );
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    await vi.advanceTimersByTimeAsync(0);
    expect(engine.view()[0]!.last!.results.map((r) => r.text).sort()).toEqual([
      "Auflösen nicht möglich", "Fahrstraße „Einfahrt“ abgelehnt: Block belegt", "Feld ist durch Fahrstraße „Einfahrt“ verriegelt", "Keine Lok im Block erkannt",
    ]);
    expect(engine.view()[0]!.last!.results.every((r) => !r.ok)).toBe(true);
  });

  it("does not run disabled rules or rules that point to something missing, and marks the latter", () => {
    const { calls, engine } = setup([rule({ enabled: false }), rule({ id: "broken", actions: [{ type: "tile", tileId: "gone", state: 0 }] })]);
    engine.onState(live(false, false));
    engine.onState(live(true, false));
    expect(calls).toEqual([]);
    expect(engine.view().map((r) => r.broken)).toEqual([[], ["Weiche/Signal fehlt im Gleisbild"]]);
  });
});

describe("manual rules (buttons)", () => {
  const macro = (o: Partial<LayoutRule> = {}) => rule({ id: "m", name: "Ausfahrt", trigger: { type: "manual" }, actions: [{ type: "tile", tileId: "w1", state: 1 }, { type: "route", routeId: "r1", do: "request" }], ...o });

  it("runs on request, with conditions and the minimum distance, and is listed for the operator", () => {
    const logged: string[] = [];
    const { calls, engine, store, tick } = setup([macro(), macro({ id: "off", enabled: false }), rule()]);
    expect(() => engine.runManual("m")).toThrow(/Keine Verbindung/);
    engine.onState(live(false, false));
    expect(engine.macros()).toEqual([{ id: "m", name: "Ausfahrt" }]);
    engine.runManual("m");
    expect(calls).toEqual(["tile w1 1", "request r1"]);
    expect(() => engine.runManual("m")).toThrow(/gerade erst/);
    tick(2000);
    engine.runManual("m");
    expect(calls).toHaveLength(4);
    expect(() => engine.runManual("off")).toThrow(/ausgeschaltet/);
    expect(() => engine.runManual("x")).toThrow(/nicht gefunden/); // a block rule is no button
    expect(() => engine.runManual("nope")).toThrow(/nicht gefunden/);
    store.replaceAll([macro({ conditions: [{ type: "block", blockId: "b1", occupied: true }] })]);
    tick(2000);
    expect(engine.runManual("m").results).toEqual([{ text: "Bedingungen nicht erfüllt", ok: false }]);
    expect(logged).toEqual([]);
  });

  it("is never triggered by a detector, and cannot stop a loco (there is no block)", () => {
    const { calls, engine } = setup([macro()]);
    engine.onState(live(false, false));
    engine.onState(live(true, true));
    expect(calls).toEqual([]);
    expect(() => validateRules([macro({ actions: [{ type: "stopLoco" }] })])).toThrow(/braucht einen Block/);
    expect(validateRules([macro()])[0]!.trigger).toEqual({ type: "manual" });
    expect(missingRefs(macro({ actions: [{ type: "route", routeId: "gone", do: "request" }] }), layout)).toEqual(["Fahrstraße fehlt im Gleisbild"]);
  });
});

describe("locosInBlock", () => {
  it("collects locos from detectors and from train locations", () => {
    const state = { ...live(), loconetDetectors: [{ feedbackAddress: 9, occupied: true, locoAddress: 44 }] };
    expect(locosInBlock(layout, state, [{ address: 12, location: { blockId: "b3" } }, { address: 8, location: { blockId: "b1" } }], "b3")).toEqual([12, 44]);
    expect(locosInBlock(layout, { ...state, loconetDetectors: [{ feedbackAddress: 9, occupied: false, locoAddress: 44 }] }, [], "b3")).toEqual([]);
    expect(locosInBlock(layout, state, [], "nope")).toEqual([]);
  });
  it("names the loco of a camera zone only while its block is occupied", () => {
    const tile = (id: string, feedback: object) => ({ id, x: 0, y: 0, kind: "straight", rot: 0, feedback });
    const cams = {
      ...layout,
      tiles: [tile("m", { bus: "rbus", module: 1, input: 1 }), tile("c1", { bus: "camera", zone: "z1" }), tile("c2", { bus: "camera", zone: "z2" }), tile("c3", { bus: "camera", zone: "z3" })],
      blocks: [{ id: "melder", name: "A", tileIds: ["m", "c2"] }, { id: "kamera", name: "B", tileIds: ["c1"] }, { id: "nurLok", name: "C", tileIds: ["c3"] }],
    } as unknown as Layout;
    const loco = (address: number) => [{ address, direction: "unknown" as const }];
    const state = (detector: boolean, z1?: boolean) => ({
      ...live(detector, false),
      cameraZones: [
        { id: "z1", mode: "occupancy" as const, occupied: z1, locos: loco(23) },
        { id: "z2", mode: "identity" as const, occupied: true, locos: loco(8) },
        { id: "z3", mode: "identity" as const, occupied: true, locos: loco(5) },
      ],
    });
    expect(locosInBlock(cams, state(false, true), [], "kamera")).toEqual([23]);
    expect(locosInBlock(cams, state(false, false), [], "kamera")).toEqual([]);
    expect(locosInBlock(cams, state(false), [], "kamera")).toEqual([]);
    expect(locosInBlock(cams, state(true), [], "melder")).toEqual([8]);
    expect(locosInBlock(cams, state(false), [], "melder")).toEqual([]);
    expect(locosInBlock(cams, state(true), [], "nurLok")).toEqual([]); // no detector: never known to be occupied
    expect(locosInBlock(cams, live(true, false), [], "melder")).toEqual([]);
  });
  it("joins a CAN detector and a camera in one block; a port without occupancy report counts for nothing", () => {
    const tile = (id: string, feedback: object) => ({ id, x: 0, y: 0, kind: "straight", rot: 0, feedback });
    const mixed = { ...layout, tiles: [tile("c", { bus: "can", nid: 1, port: 0 }), tile("k", { bus: "camera", zone: "z" })], blocks: [{ id: "b", name: "B", tileIds: ["c", "k"] }] } as unknown as Layout;
    const at = (mode: "occupancy" | "identity", zone: boolean, port: { occupied: boolean; occupancyKnown?: boolean }) => locosInBlock(mixed, {
      ...live(), canDetectors: [{ nid: 1, ports: [{ port: 0, locos: [{ address: 44 }], ...port }] }],
      cameraZones: [{ id: "z", mode, occupied: zone, locos: zone ? [{ address: 23, direction: "unknown" }] : [] }],
    }, [], "b");
    const unknown = { occupied: false, occupancyKnown: false };
    expect(at("occupancy", true, { occupied: true })).toEqual([23, 44]);
    expect(at("occupancy", true, unknown)).toEqual([23]);
    expect(at("occupancy", false, unknown)).toEqual([]);
    expect(at("identity", true, { occupied: true })).toEqual([23, 44]);
    expect(at("identity", true, unknown)).toEqual([]);
    expect(at("identity", true, { occupied: false })).toEqual([]);
  });
});

describe("routes and store", () => {
  it("stores the rules and returns them with their marks", async () => {
    vi.useRealTimers();
    const store = new LayoutRuleStore();
    const engine = new LayoutRuleEngine(store, () => layout, {} as RuleActions);
    const app = Fastify();
    registerLayoutRuleRoutes(app, store, engine);
    const put = await app.inject({ method: "PUT", url: "/api/layout-rules", payload: [rule({ trigger: { type: "block", blockId: "gone", occupied: true } })] });
    expect(put.statusCode).toBe(200);
    expect(put.json()[0].broken).toEqual(["Block fehlt im Gleisbild"]);
    expect((await app.inject({ method: "GET", url: "/api/layout-rules" })).json()).toHaveLength(1);
    const bad = await app.inject({ method: "PUT", url: "/api/layout-rules", payload: [{ id: "a" }] });
    expect(bad.statusCode).toBe(400);
    expect(store.list()).toHaveLength(1);
    await app.close();
  });
});
