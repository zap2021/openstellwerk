import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockOrder, trainGraph } from "./graph.js";
import type { Trip } from "./types.js";

const routes = [{ id: "r1", from: "a", to: "b" }, { id: "r2", from: "b", to: "a" }, { id: "ohne", to: "b" }];
const blocks = ["a", "b", "c"];
const trip = (o: Partial<Trip> = {}): Trip => ({ id: "t", trainId: "z1", routeId: "r1", departure: 480, dwell: 0, ...o });
const graph = (...trips: Trip[]) => trainGraph(trips, routes, blocks);

describe("Bildfahrplan", () => {
  it("nutzt die Fahrzeit", () => {
    expect(graph(trip({ runtime: 5 })).legs).toEqual([{ tripId: "t", trainId: "z1", from: "a", to: "b", start: 480, end: 485, assumed: false }]);
  });
  it("nimmt ohne Fahrzeit 2 Minuten an", () => {
    expect(graph(trip()).legs[0]).toMatchObject({ end: 482, assumed: true });
  });
  it("begrenzt auf die nächste Abfahrt desselben Zugs", () => {
    expect(graph(trip({ runtime: 10 }), trip({ id: "t2", routeId: "r2", departure: 484 })).legs[0]!.end).toBe(484);
  });
  it("endet spätestens um Mitternacht", () => {
    const g = graph(trip({ departure: 1439, runtime: 5 }));
    expect(g.legs[0]!.end).toBe(1440);
    expect(g.stays.every((s) => s.end > s.start)).toBe(true);
  });
  it("lässt den Zug vor der ersten und nach der letzten Fahrt stehen", () => {
    expect(graph(trip({ runtime: 5 })).stays).toEqual([{ trainId: "z1", blockId: "a", start: 0, end: 480 }, { trainId: "z1", blockId: "b", start: 485, end: 1440 }]);
  });
  it("meldet zwei Züge im selben Block", () => {
    const g = graph(trip({ runtime: 5 }), trip({ id: "t2", trainId: "z2", routeId: "r2", departure: 490 }));
    expect(g.conflicts).toContainEqual({ kind: "block", blockId: "b", trainIds: ["z1", "z2"], start: 485, end: 490 });
  });
  it("meldet eine bloße Berührung nicht", () => {
    const g = graph(trip({ runtime: 5 }), trip({ id: "t2", trainId: "z2", routeId: "r2", departure: 485, runtime: 5 }));
    expect(g.conflicts).toEqual([]);
  });
  it("meldet einen Zug, der dort startet, wo er nicht steht", () => {
    expect(graph(trip(), trip({ id: "t2", departure: 500 })).conflicts).toEqual([{ kind: "jump", blockId: "a", trainIds: ["z1"], start: 500, end: 500, standsIn: "b" }]);
  });
  it("überspringt gelöschte Fahrstraßen, Blöcke und Fahrstraßen ohne Startblock", () => {
    const g = trainGraph([trip({ routeId: "weg" }), trip({ id: "t2", routeId: "ohne" }), trip({ id: "t3" })], routes, ["a"]);
    expect(g).toEqual({ legs: [], stays: [], conflicts: [], skipped: ["t", "t2", "t3"] });
  });
  it("klappt den Takt auf", () => {
    expect(graph(trip({ repeat: { every: 60, until: 600 } })).legs.map((l) => l.start)).toEqual([480, 540, 600]);
  });
  it("ordnet die Blöcke in Fahrtrichtung, unbenutzte zuletzt", () => {
    expect(blockOrder([trip()], routes, ["c", "b", "a"])).toEqual(["a", "b", "c"]);
  });
  it("rechnet das Rundkurs-Beispiel ohne übersprungene Fahrt", () => {
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../../../docs/${f}`, import.meta.url), "utf8"));
    const layout = read("beispiel-rundkurs.json"), plan = read("beispiel-rundkurs-fahrplan.json");
    const g = trainGraph(plan.trips, layout.routes, layout.blocks.map((b: { id: string }) => b.id));
    expect(g.skipped).toEqual([]);
    expect(g.legs.length).toBeGreaterThan(100);
  });
});
