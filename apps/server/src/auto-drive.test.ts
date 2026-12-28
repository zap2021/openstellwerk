import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Layout, LocoInfo } from "@openstellwerk/protocol";
import { AutoDriver, creepSpeed, orderFor, type DriveOrder } from "./auto-drive.js";

const layout = {
  cols: 8, rows: 2,
  tiles: [
    { id: "t1", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 1 } },
    { id: "t2", x: 1, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 2 } },
    { id: "t3", x: 2, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 3 } },
  ],
  routes: [{ id: "r1", name: "1 nach 2", from: "b1", to: "b2", steps: [] }, { id: "open", name: "ohne Ziel", from: "b1", steps: [] }, { id: "r3", name: "1 nach 3", from: "b1", to: "b3", steps: [] }],
  blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["t1"] }, { id: "b2", name: "Gleis 2", tileIds: ["t2"] }, { id: "b3", name: "Gleis 3", tileIds: ["t3"] }],
} as unknown as Layout;

const live = (b1: boolean, b2: boolean, connected = true) => ({ connected, turnouts: {}, extAccessories: {}, rmbus: [{ module: 1, inputs: [b1, b2] }], loconetDetectors: [], canDetectors: [] });
/** Melder 1 bis 3; `undefined` = der Melder meldet nichts */
const liveIn = (...inputs: (boolean | undefined)[]) => ({ connected: true, turnouts: {}, extAccessories: {}, rmbus: [{ module: 1, inputs: inputs as boolean[] }], loconetDetectors: [], canDetectors: [] });
const order = (o: Partial<DriveOrder> = {}): DriveOrder => ({ trainId: "t", address: 3, routeId: "r1", forward: true, speed: 60, stopDelayMs: 1000, ...o });
const loco = (o: Partial<LocoInfo> = {}): LocoInfo => ({ address: 3, steps: 128, busy: false, forward: true, speed: 60, emergencyStop: false, functions: [], ...o });

function setup() {
  let t = 1_000_000;
  let status: string | undefined = "setting";
  const sent: string[] = [];
  const arrived: string[] = [];
  const driver = new AutoDriver({
    layout: () => layout,
    routeStatus: () => status,
    routeBlocks: (id) => (status === undefined ? [] : id === "r3" ? ["b1", "b2", "b3"] : id === "open" ? ["b1"] : ["b1", "b2"]),
    drive: (a, s, f) => { sent.push(`${a} ${s} ${f ? "v" : "r"}`); },
    now: () => t,
    arrived: (o) => { arrived.push(o.trainId); },
  });
  return { driver, sent, arrived, route: (s: string | undefined) => { status = s; }, tick: (ms: number) => { t += ms; vi.advanceTimersByTime(ms); } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("AutoDriver", () => {
  it("waits for the route, drives, crawls in the target block and stops", () => {
    const { driver, sent, arrived, route, tick } = setup();
    driver.assign(order());
    driver.onState(live(true, false));
    expect(sent).toEqual([]); // the route is still being set
    route("set");
    driver.onState(live(true, false));
    expect(sent).toEqual(["3 60 v"]);
    expect(driver.view().jobs[0]!.phase).toBe("driving");
    route("running");
    driver.onState(live(true, false));
    driver.onState(live(true, true)); // head in the target block
    expect(sent).toEqual(["3 60 v", "3 20 v"]);
    tick(999);
    expect(sent).toHaveLength(2);
    tick(1);
    expect(sent).toEqual(["3 60 v", "3 20 v", "3 0 v"]);
    expect(arrived).toEqual(["t"]);
    expect(driver.view()).toMatchObject({ jobs: [], results: [{ trainId: "t", ok: true, text: "Im Ziel angehalten" }] });
  });

  it("stops at once without a delay, and drives in reverse when told to", () => {
    const { driver, sent, route } = setup();
    driver.assign(order({ stopDelayMs: 0, forward: false }));
    route("set");
    driver.onState(live(true, false));
    driver.onState(live(false, true));
    expect(sent).toEqual(["3 60 r", "3 0 r"]);
  });

  it("stops the loco when the route faults or is released on the way", () => {
    for (const end of ["fault", undefined]) {
      const { driver, sent, route, arrived } = setup();
      driver.assign(order());
      route("set");
      driver.onState(live(true, false));
      route(end);
      driver.onState(live(true, false));
      expect(sent).toEqual(["3 60 v", "3 0 v"]);
      expect(arrived).toEqual([]);
      expect(driver.view().results[0]!.ok).toBe(false);
    }
  });

  it("never starts when the route is refused or faults before the start", () => {
    const { driver, sent, route, tick } = setup();
    driver.assign(order());
    route(undefined);
    driver.onState(live(true, false));
    expect(driver.has("t")).toBe(true); // a short grace: the request may still be on its way
    tick(3001);
    driver.onState(live(true, false));
    expect(driver.has("t")).toBe(false);
    driver.assign(order());
    route("fault");
    driver.onState(live(true, false));
    expect(sent).toEqual([]);
  });

  it("gives up after the time limit and stops the loco", () => {
    const { driver, sent, route, tick } = setup();
    driver.assign(order());
    route("set");
    driver.onState(live(true, false));
    tick(5 * 60_000 + 1);
    driver.onState(live(true, false));
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
    expect(driver.view().results[0]!.text).toMatch(/nicht rechtzeitig/);
  });

  it("an emergency stop right after our own command still counts (it is no echo of a drive command)", () => {
    const { driver, sent, route, onState } = (() => { const x = setup(); return { ...x, onState: x.driver.onState.bind(x.driver) }; })();
    driver.assign(order());
    route("set");
    onState(live(true, false)); // command out, echo window open
    driver.onLoco(undefined, loco({ emergencyStop: true }));
    expect(driver.has("t")).toBe(false);
    expect(driver.view().results[0]!.text).toMatch(/Nothalt/);
    onState(live(true, true)); // the target block is occupied later: no new creep command
    expect(sent).toEqual(["3 60 v"]);
  });

  it("lets go when the operator stops the loco, reverses it or hits the emergency stop; a changed speed keeps the stop", () => {
    for (const [info, text] of [[loco({ speed: 0 }), /angehalten/], [loco({ forward: false }), /Richtung/], [loco({ emergencyStop: true }), /Nothalt/]] as const) {
      const { driver, sent, route, tick } = setup();
      driver.assign(order());
      route("set");
      driver.onState(live(true, false));
      driver.onLoco(undefined, loco({ speed: 0 })); // echo right after our own command: ignored
      expect(driver.has("t")).toBe(true);
      tick(2500);
      driver.onLoco(undefined, info);
      expect(driver.has("t")).toBe(false);
      expect(driver.view().results[0]!.text).toMatch(text);
      driver.onState(live(true, true));
      expect(sent).toEqual(["3 60 v"]); // no further command: the operator has the loco
    }
    const { driver, sent, route, tick } = setup();
    driver.assign(order({ stopDelayMs: 0 }));
    route("set");
    driver.onState(live(true, false));
    tick(2500);
    driver.onLoco(undefined, loco({ speed: 90 }));
    driver.onLoco(undefined, loco({ address: 9, speed: 0 })); // another loco
    driver.onState(live(true, true));
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
  });

  /** Kriecht seit 400 ms im Zielblock, die Fahrstraße ist aufgelöst; der nächste Auftrag ist erteilt. */
  const chained = (next: Partial<DriveOrder> = {}) => {
    const s = setup();
    s.driver.assign(order());
    s.route("set");
    s.driver.onState(live(true, false));
    s.driver.onState(live(true, true));
    s.tick(400);
    s.route("setting");
    s.driver.assign(order({ routeId: "open", ...next }));
    expect(s.sent.slice(0, 2)).toEqual(["3 60 v", "3 20 v"]);
    return { ...s, since: () => s.sent.slice(2) };
  };

  it("drives on without stopping when the next order gets its route in time", () => {
    const { driver, since, arrived, route, tick } = chained();
    tick(500);
    route("set");
    driver.onState(live(false, true));
    tick(5000);
    expect(since()).toEqual(["3 60 v"]);
    expect(arrived).toEqual([]);
  });

  it("stops the creeping loco when the next route faults, is cancelled or never comes", () => {
    const ends: [string, (s: ReturnType<typeof chained>) => void][] = [
      ["Störung", (s) => { s.route("fault"); s.driver.onState(live(false, true)); }],
      ["Abbruch", (s) => s.driver.cancel("t")],
      ["Block stumm", (s) => { s.route(undefined); s.driver.onState(liveIn(undefined, true)); }],
      ["Spannung weg", (s) => s.driver.onState({ ...live(false, true), power: "off" })],
      ["alles beenden", (s) => s.driver.cancelAll("Ende")],
    ];
    for (const [what, end] of ends) {
      const s = chained();
      end(s);
      expect([what, s.since(), s.driver.has("t")]).toEqual([what, ["3 0 v"], false]);
      s.tick(5000);
      expect(s.since()).toHaveLength(1);
    }
  });

  it("stops the creeping loco after what was left of the old delay, and starts again once the route is set", () => {
    const { driver, since, route, tick } = chained();
    tick(599);
    expect(since()).toEqual([]);
    tick(1);
    expect(since()).toEqual(["3 0 v"]);
    tick(3000);
    driver.onLoco(undefined, loco({ speed: 0 })); // unser eigener Halt, keine Handbedienung
    expect(driver.has("t")).toBe(true);
    route("set");
    driver.onState(live(false, true));
    expect(since()).toEqual(["3 0 v", "3 60 v"]);
  });

  it("keeps the old deadline when the order is replaced twice, and stops at once for another direction or loco", () => {
    const twice = chained();
    twice.tick(300);
    twice.driver.assign(order({ routeId: "r3" }));
    twice.tick(300);
    expect(twice.since()).toEqual(["3 0 v"]);
    for (const next of [{ forward: false }, { address: 4 }]) expect(chained(next).since()).toEqual(["3 0 v"]);
  });

  it("lets go of the creeping loco when the operator takes it while the next route is being set", () => {
    for (const take of [(d: AutoDriver) => d.onOperator({ address: 3, kind: "drive", speed: 10, forward: false }), (d: AutoDriver) => d.onLoco(undefined, loco({ speed: 0 }))]) {
      const s = setup();
      s.driver.assign(order({ stopDelayMs: 9000 }));
      s.route("set");
      s.driver.onState(live(true, false));
      s.driver.onState(live(true, true));
      s.driver.assign(order({ routeId: "open" }));
      s.driver.onLoco(undefined, loco({ speed: 0 })); // Echo
      expect(s.driver.has("t")).toBe(true);
      s.tick(2500);
      take(s.driver);
      expect(s.driver.has("t")).toBe(false);
      s.tick(10_000);
      expect(s.sent).toEqual(["3 60 v", "3 20 v"]);
    }
  });

  it("stops at once when the target block stops reporting while the train drives", () => {
    const { driver, sent, route, arrived } = setup();
    driver.assign(order());
    route("set");
    driver.onState(live(true, false));
    route("running");
    driver.onState(liveIn(true, false)); // fine
    driver.onState(liveIn(true, undefined)); // the detector of the target block falls silent
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
    expect(arrived).toEqual([]);
    expect(driver.view().results[0]).toMatchObject({ ok: false, text: "Block „Gleis 2“ meldet nichts mehr" });
    driver.onState(liveIn(true, true)); // reporting again: no new command, no arrival
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
  });

  it("stops when an intermediate block stops reporting, and tells the giver", () => {
    const gave: string[] = [];
    let status: string | undefined = "running";
    const sent: string[] = [];
    const driver = new AutoDriver({ layout: () => layout, routeStatus: () => status, routeBlocks: () => ["b1", "b2", "b3"], drive: (a, s) => { sent.push(`${a} ${s}`); }, gaveUp: (_o, t) => { gave.push(t); } });
    driver.assign(order({ routeId: "r3" }));
    driver.onState(liveIn(true, false, false));
    driver.onState(liveIn(false, undefined, false));
    expect(sent).toEqual(["3 60", "3 0"]);
    expect(gave).toEqual(["Block „Gleis 2“ meldet nichts mehr"]);
    status = undefined;
  });

  it("stops while braking when a block stops reporting", () => {
    const { driver, sent, arrived, route, tick } = setup();
    driver.assign(order());
    route("set");
    driver.onState(live(true, false));
    route("running");
    driver.onState(live(true, true)); // arrived, creeping
    expect(sent).toEqual(["3 60 v", "3 20 v"]);
    driver.onState(liveIn(true, undefined));
    expect(sent).toEqual(["3 60 v", "3 20 v", "3 0 v"]);
    tick(2000); // the creep timer is gone: no second stop, no arrival
    expect(sent).toHaveLength(3);
    expect(arrived).toEqual([]);
    expect(driver.view().results[0]!.text).toMatch(/meldet nichts mehr/);
  });

  it("ends every order by itself, whatever phase it is in", () => {
    const seconds = (s: ReturnType<typeof setup>, n: number, state = liveIn(true, false)) => { for (let i = 0; i < n && s.driver.active; i++) { s.tick(1000); s.driver.onState(state); } };
    const never = setup(); // the route is never requested
    never.driver.assign(order());
    expect(never.driver.active).toBe(true);
    never.route(undefined);
    seconds(never, 5);
    const lost = setup(); // the train never arrives
    lost.driver.assign(order());
    lost.route("set");
    seconds(lost, 302);
    const creeping = setup();
    creeping.driver.assign(order({ stopDelayMs: 30_000 }));
    creeping.route("running");
    seconds(creeping, 32, liveIn(true, true));
    expect([never, lost, creeping].map((s) => s.driver.active)).toEqual([false, false, false]);
    expect(creeping.sent.at(-1)).toBe("3 0 v");
  });

  it("does not start while a block of the route reports nothing, even if the route already counts as running", () => {
    for (const status of ["set", "running"]) for (const inputs of [[undefined, true], [true, undefined]]) {
      const { driver, sent, route, tick } = setup();
      const gave: string[] = [];
      (driver as unknown as { deps: { gaveUp: (o: DriveOrder, t: string) => void } }).deps.gaveUp = (_o, t) => { gave.push(t); };
      driver.assign(order());
      driver.onState(liveIn(true, false));
      route(status);
      driver.onState(liveIn(...inputs));
      driver.onState(liveIn(true, true));
      tick(5000);
      expect(sent).toEqual([]); // the loco stands and stays
      expect(gave).toEqual([expect.stringMatching(/meldet nichts mehr/)]);
      expect(driver.has("t")).toBe(false);
    }
  });

  it("stops a loco still rolling from the order before at once when a block of the next route reports nothing", () => {
    const { driver, sent, route, tick } = setup();
    driver.assign(order({ routeId: "r3" }));
    route("set");
    driver.onState(liveIn(true, false, false));
    driver.onState(liveIn(false, false, true)); // creeping in the target block
    driver.assign(order());
    driver.onState(liveIn(true, undefined, false));
    expect(sent).toEqual(["3 60 v", "3 20 v", "3 0 v"]);
    tick(5000);
    driver.onState(liveIn(true, false, false));
    expect(sent).toHaveLength(3);
  });

  it("while braking after the route was released, still watches the target block, but no longer the blocks it has left", () => {
    const { driver, sent, arrived, route, tick } = setup();
    driver.assign(order());
    route("set");
    driver.onState(live(true, false));
    driver.onState(live(true, true));
    route(undefined);
    driver.onState(liveIn(undefined, true));
    expect(sent).toEqual(["3 60 v", "3 20 v"]);
    driver.onState(liveIn(undefined, undefined));
    expect(sent).toEqual(["3 60 v", "3 20 v", "3 0 v"]);
    expect(driver.view().results[0]).toMatchObject({ ok: false, text: "Block „Gleis 2“ meldet nichts mehr" });
    tick(1000);
    expect(sent).toHaveLength(3);
    expect(arrived).toEqual([]);
  });

  it("a route without a target block keeps working, and a route that ends right now still arrives", () => {
    const { driver, sent, arrived, route } = setup();
    driver.assign(order({ routeId: "open", stopDelayMs: 0 }));
    route("running");
    driver.onState(liveIn(true));
    route(undefined);
    driver.onState(liveIn(undefined, undefined)); // route over: no blocks, old behaviour
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
    expect(driver.view().results[0]!.ok).toBe(true);
    const s2 = setup();
    s2.driver.assign(order({ stopDelayMs: 0 }));
    s2.route("running");
    s2.driver.onState(liveIn(true, false));
    s2.route(undefined);
    s2.driver.onState(liveIn(false, true)); // the target is reached as the route ends
    expect(s2.arrived).toEqual(["t"]);
    expect(arrived).toEqual(["t"]);
  });

  it("leaves a loco alone that is driven by hand (no order)", () => {
    const { driver, sent, route } = setup();
    route("running");
    driver.onState(liveIn(true, undefined));
    expect(sent).toEqual([]);
  });

  it("a route without a target block ends when the route completes", () => {
    const { driver, sent, route } = setup();
    driver.assign(order({ routeId: "open", stopDelayMs: 0 }));
    route("set");
    driver.onState(live(true, false));
    route(undefined);
    driver.onState(live(false, false));
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
    expect(driver.view().results[0]!.ok).toBe(true);
  });

  it("ends every order without a command when the connection is lost, and cancel stops a moving loco", () => {
    const { driver, sent, route } = setup();
    driver.assign(order());
    route("set");
    driver.onState(live(true, false));
    driver.onState(live(true, false, false));
    expect(sent).toEqual(["3 60 v"]);
    expect(driver.has("t")).toBe(false);
    driver.assign(order());
    driver.cancel("t");
    expect(sent).toEqual(["3 60 v"]); // was still waiting
    driver.assign(order());
    driver.onState(live(true, false));
    driver.cancel("t");
    expect(sent).toEqual(["3 60 v", "3 60 v", "3 0 v"]);
  });

  it("crawls at a third of the speed, at least step 8, never faster than the cruise", () => {
    expect([creepSpeed(60), creepSpeed(12), creepSpeed(5), creepSpeed(126)]).toEqual([20, 8, 5, 42]);
  });

  it("builds the order from the train: defaults, own settings, and a stop distance through the speed table", () => {
    const train = { id: "t", name: "Zug", address: 3 };
    expect(orderFor(train, "r1", true)).toEqual({ trainId: "t", address: 3, routeId: "r1", forward: true, speed: 40, stopDelayMs: 1500 });
    expect(orderFor({ ...train, drive: { speed: 60, stopDelayMs: 0 } }, "r1", false)).toMatchObject({ forward: false, speed: 60, stopDelayMs: 0 });
    const cal = { scale: 87, points: [{ step: 20, cmPerSec: 10 }] }; // crawl of speed 60 is step 20: 10 cm/s
    expect(orderFor({ ...train, drive: { speed: 60, stopCm: 25 } }, "r1", true, cal).stopDelayMs).toBe(2500);
    expect(orderFor({ ...train, drive: { speed: 60, stopCm: 25 } }, "r1", true).stopDelayMs).toBe(1500); // no table: the default time
    expect(orderFor({ ...train, drive: { speed: 60, stopCm: 2000 } }, "r1", true, cal).stopDelayMs).toBe(30_000); // capped
  });
});

describe("Eingriffe und Gleisspannung", () => {
  const start = () => {
    const s = setup();
    const gaveUp: string[] = [];
    (s.driver as unknown as { deps: { gaveUp: (o: DriveOrder, t: string) => void } }).deps.gaveUp = (_o, t) => { gaveUp.push(t); };
    s.driver.assign(order());
    return { ...s, gaveUp };
  };
  it("lässt sofort los, wenn der Bediener kurz nach dem Anfahren stoppt (kein Verwechseln mit dem Echo)", () => {
    const { driver, sent, route, gaveUp } = start();
    route("set"); driver.onState(live(true, false));
    driver.onOperator({ address: 3, kind: "drive", speed: 0, forward: true });
    driver.onState(live(true, true));
    expect(sent).toEqual(["3 60 v"]);
    expect(gaveUp).toEqual(["Von Hand angehalten"]);
  });
  it("fährt nach einem Lok-Nothalt nicht los, auch wenn die Fahrstraße erst danach steht", () => {
    for (const stop of ["operator", "loco"] as const) {
      const { driver, sent, route } = start();
      if (stop === "operator") driver.onOperator({ address: 3, kind: "estop" }); else driver.onLoco(undefined, loco({ speed: 0, emergencyStop: true }));
      route("set"); driver.onState(live(true, false));
      expect(sent).toEqual([]);
    }
  });
  it("beendet alles, wenn die Gleisspannung wegfällt, und fährt beim Einschalten nicht weiter", () => {
    const { driver, sent, route, gaveUp } = start();
    route("set"); driver.onState({ ...live(true, false), power: "on" });
    driver.onState({ ...live(true, false), power: "emergencyStop" });
    driver.onState({ ...live(true, false), power: "on" });
    expect(sent).toEqual(["3 60 v", "3 0 v"]);
    expect(gaveUp).toEqual(["Nothalt"]);
  });
  it("behält den Auftrag bei bloßer Tempoänderung und bei anderen Loks", () => {
    const { driver, route } = start();
    route("set"); driver.onState(live(true, false));
    driver.onOperator({ address: 3, kind: "drive", speed: 30, forward: true });
    driver.onOperator({ address: 4, kind: "stop" });
    expect(driver.has("t")).toBe(true);
  });
  it("meldet dem Auftraggeber nicht, was er selbst abbricht", () => {
    const { driver, gaveUp } = start();
    driver.cancel("t");
    expect(gaveUp).toEqual([]);
  });
});
