import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isSafeRoute, validateLayout, type Layout, type Tile } from "@openstellwerk/protocol/layout";
import { buildRoute, findWays, guardedBlocks, otherBranch, reverseWay, routeName, sameRoute, withoutAddress } from "./route-finder";

const example = (f: string): Layout => { const l = JSON.parse(readFileSync(new URL(`../../../docs/${f}.json`, import.meta.url), "utf8")); return validateLayout(l.layout ?? l); };
const steps = (l: Layout, s: { tileId: string; state: number }[]) => s.filter((x) => l.tiles.find((t) => t.id === x.tileId)!.kind !== "signal").map((x) => `${x.tileId}=${x.state}`).sort();

it("Rundkurs: der erste Vorschlag ist jede von Hand angelegte Fahrstraße, samt Startsignal", () => {
  const l = example("beispiel-rundkurs");
  expect(l.routes).toHaveLength(6);
  for (const r of l.routes) {
    const way = findWays(l, r.from!, r.to!).ways[0]!;
    const built = validateLayout({ ...l, routes: [buildRoute(r.id, r.name, { from: r.from!, to: r.to!, ...way }, true)] }).routes[0]!;
    expect(built, r.name).toEqual(r);
  }
});

it("Bahnhof: Weg und Signal stimmen; die Schutzweiche am anderen Ende gehört nicht zum Weg", () => {
  const l = example("beispiel-gleisbild");
  for (const r of l.routes) {
    const way = findWays(l, r.from!, r.to!).ways[0]!;
    expect(steps(l, r.steps), r.name).toEqual(expect.arrayContaining(steps(l, way.steps)));
    expect(way.steps.map((s) => s.tileId)).toEqual(["w1"]);
    expect(way.signals[0], r.name).toBe(r.signal);
  }
});

/** Zeile aus Geraden; Weichen und Signale nach Bedarf */
const T = (id: string, x: number, y: number, kind: Tile["kind"] = "straight", rot = 0, more: Partial<Tile> = {}): Tile => ({ id, x, y, kind, rot, ...more });
const lay = (tiles: Tile[], blocks: Record<string, string[]>): Layout => validateLayout({ cols: 20, rows: 10, tiles, routes: [], blocks: Object.entries(blocks).map(([id, tileIds]) => ({ id, name: id, tileIds })) });
/** A – W1 –(gerade) m1 m2 m3 – W2 – B, abzweigend über die Schleife unten mit Block U */
const loop = lay([
  T("a", 0, 1), T("w1", 1, 1, "turnoutRight", 0, { address: 1 }), T("m1", 2, 1), T("m2", 3, 1), T("w2", 4, 1, "turnoutLeft", 4), T("b", 5, 1),
  T("u1", 2, 2, "curve", 4), T("u2", 3, 2, "curve90", 0),
], { A: ["a"], B: ["b"], M: ["m1", "m2"] });

it("findet den Weg über eine spitz und eine stumpf befahrene Weiche und nennt Blöcke dazwischen", () => {
  const { ways } = findWays(loop, "A", "B");
  expect(ways).toHaveLength(1);
  expect(ways[0]).toMatchObject({ steps: [{ tileId: "w1", state: 0 }, { tileId: "w2", state: 0 }], blocks: ["M"], signals: [] });
  expect(reverseWay(loop, ways[0]!, "A", "B")).toMatchObject({ steps: [{ tileId: "w2", state: 0 }, { tileId: "w1", state: 0 }], blocks: ["M"] });
  expect(withoutAddress(loop, ways[0]!.steps).map((t) => t.id)).toEqual(["w2"]);
});

/** Zwei Wege: oben gerade, unten über Bögen */
const two = lay([
  T("a", 0, 1), T("w1", 1, 1, "turnoutRight"), T("o1", 2, 1), T("o2", 3, 1), T("o3", 4, 1), T("w2", 5, 1, "turnoutLeft", 4), T("b", 6, 1),
  T("c1", 2, 2, "curve", 4), T("c2", 3, 2), T("c3", 4, 2, "curve", 3),
], { A: ["a"], B: ["b"] });

it("bietet mehrere Wege an, und das Antippen einer Weiche wechselt den Zweig", () => {
  const { ways } = findWays(two, "A", "B");
  expect(ways.map((w) => w.steps.map((s) => s.state))).toEqual([[0, 0], [1, 1]]);
  expect(otherBranch(ways, 0, "w1")).toBe(1);
  expect(otherBranch(ways, 1, "w2")).toBe(0);
  expect(otherBranch(ways, 0, "a")).toBeUndefined();
});

it("sagt, wo das Gleis abbricht, und unterscheidet das von einer nötigen Umkehr", () => {
  const gap = lay([T("a", 0, 0), T("x", 1, 0), T("b", 3, 0)], { A: ["a"], B: ["b"] });
  expect(findWays(gap, "A", "B")).toEqual({ ways: [], ends: expect.arrayContaining(["x"]), turn: false });
  // Von Zweig zu Zweig einer Weiche geht es nur mit Umkehren
  const y = lay([T("s", 0, 1, "bufferStop", 4), T("w", 1, 1, "turnoutRight"), T("g", 2, 1), T("ge", 3, 1, "bufferStop", 0), T("d", 2, 2, "curve", 4), T("de", 3, 2, "bufferStop", 0)], { G: ["g"], D: ["d"] });
  expect(findWays(y, "G", "D")).toEqual({ ways: [], ends: [], turn: true });
});

it("nimmt Weichen am Rand von Start- und Zielblock mit", () => {
  const l = lay([T("a", 0, 0), T("wa", 1, 0, "turnoutRight"), T("wb", 2, 0, "turnoutLeft", 4), T("b", 3, 0)], { A: ["a", "wa"], B: ["wb", "b"] });
  expect(findWays(l, "A", "B").ways[0]!.steps).toEqual([{ tileId: "wa", state: 0 }, { tileId: "wb", state: 0 }]);
});

it("findet das Ausfahrsignal auch mitten im Startblock und beachtet nur Signale in Fahrtrichtung", () => {
  const l = lay([T("s1", 0, 0, "signal", 0), T("a", 1, 0), T("back", 2, 0, "signal", 4), T("m", 3, 0, "signal", 0), T("b", 4, 0), T("sb", 5, 0, "signal", 0)], { A: ["s1", "a"], B: ["b", "sb"] });
  expect(findWays(l, "A", "B").ways[0]!.signals).toEqual(["s1", "m"]);
  expect(findWays(l, "B", "A").ways[0]!.signals).toEqual(["back"]);
});

it("überlebt Sonderfälle: unbekannter Block, leerer Block, Umlauf", () => {
  expect(findWays(loop, "A", "nix").ways).toEqual([]);
  expect(findWays(lay([T("a", 0, 0)], { A: ["a"], L: [] }), "L", "A").ways).toEqual([]);
  const ring = example("beispiel-rundkurs");
  const round = findWays(ring, "g1", "g1").ways;
  expect(round.length).toBeGreaterThan(0);
  expect(round[0]!.blocks).toHaveLength(3);
  expect(routeName(ring, "g1", "g1", [])).toBe("Gleis 1 Umlauf");
});

it("bleibt in einem großen Gleisfeld schnell", () => {
  const tiles: Tile[] = [], blocks: Record<string, string[]> = { A: [], B: [] };
  for (let y = 0; y < 50; y++) for (let x = 0; x < 40; x++) tiles.push(T(`t${x}-${y}`, x, y, x === 0 || x === 39 ? "straight" : "turnoutRight", x % 2 ? 0 : 4));
  blocks.A!.push("t0-0"); blocks.B!.push("t39-10");
  const l = validateLayout({ cols: 40, rows: 50, tiles, routes: [], blocks: [{ id: "A", name: "A", tileIds: blocks.A }, { id: "B", name: "B", tileIds: blocks.B }] });
  const t = performance.now();
  findWays(l, "A", "B");
  expect(performance.now() - t).toBeLessThan(1500);
});

it("ungesichert entsteht eine reine Schaltliste, die den Weg nur vermerkt", () => {
  const d = { from: "A", to: "B", steps: [{ tileId: "w1", state: 1 }], blocks: ["M", "A"], signals: ["s"] };
  const r = buildRoute("r", "R", d, false);
  expect(r).toEqual({ id: "r", name: "R", steps: d.steps, way: { from: "A", to: "B", blocks: ["M"] } });
  expect(isSafeRoute(loop, r)).toBe(false);
  expect(sameRoute({ ...loop, routes: [r] }, d)?.id).toBe("r");
  expect(sameRoute({ ...loop, routes: [r] }, d, "r")).toBeUndefined();
  expect(sameRoute({ ...loop, routes: [r] }, { ...d, steps: [{ tileId: "w1", state: 0 }] })).toBeUndefined();
});

it("prüft auch Blöcke, in denen nur eine Weiche des Wegs liegt, und vergibt freie Namen", () => {
  const l = lay([T("a", 0, 0), T("w", 1, 0, "turnoutRight"), T("b", 2, 0)], { A: ["a"], W: ["w"], B: ["b"] });
  expect(guardedBlocks(l, { from: "A", to: "B", steps: [{ tileId: "w", state: 0 }], blocks: [] })).toEqual(["A", "B", "W"]);
  expect(routeName(l, "A", "B", [])).toBe("A nach B");
  expect(routeName(l, "A", "B", ["A nach B"])).toBe("A nach B (2)");
});
