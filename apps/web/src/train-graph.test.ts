import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Trip } from "@openstellwerk/timetable";
import { conflictText, mergeOrder, timeWindow, TrainGraph } from "./train-graph";

const layout = { cols: 1, rows: 1, tiles: [], blocks: [{ id: "a", name: "Zufahrt", tileIds: [] }, { id: "b", name: "Gleis 1", tileIds: [] }], routes: [{ id: "r1", name: "x", steps: [], from: "a", to: "b" }] };
const trains = [{ id: "z1", name: "Regio", number: "RE 1", address: 3 }];
const clock = { running: false, factor: 1, baseModel: 480 * 60, baseReal: 0 };
const trip = (o: Partial<Trip> = {}): Trip => ({ id: "t", trainId: "z1", routeId: "r1", departure: 480, dwell: 0, ...o });
const html = (trips: Trip[]) => renderToStaticMarkup(createElement(TrainGraph, { trips, trains, layout, clock }));

describe("Bildfahrplan, Anzeige", () => {
  it("legt das Zeitfenster um jetzt, aber nie über den Tag hinaus", () => {
    expect(timeWindow(480, 2)).toEqual([450, 570]);
    expect(timeWindow(5, 2)).toEqual([0, 120]);
    expect(timeWindow(1435, 2)).toEqual([1320, 1440]);
    expect(timeWindow(700, 24)).toEqual([0, 1440]);
  });
  it("ergänzt neue Blöcke hinten und lässt gelöschte weg", () => {
    expect(mergeOrder(["b", "weg", "a"], ["a", "b", "c"])).toEqual(["b", "a", "c"]);
    expect(mergeOrder(undefined, ["a", "b"])).toEqual(["a", "b"]);
  });
  it("zeichnet Fahrt, Zug und Blöcke; ohne Fahrzeit gestrichelt", () => {
    const h = html([trip()]);
    expect(h.match(/class="leg assumed"/g)).toHaveLength(1);
    for (const t of ["RE 1", "Zufahrt", "Gleis 1", "Keine Konflikte gefunden"]) expect(h).toContain(t);
    expect(html([trip({ runtime: 5 })])).not.toContain("leg assumed");
  });
  it("nennt Fahrten, die sich nicht zeichnen lassen", () => {
    expect(html([trip(), trip({ id: "t2", trainId: "weg" }), trip({ id: "t3", routeId: "weg" })])).toContain("Nicht im Bild: 08:00 ?, 08:00 RE 1.");
  });
  it("beschreibt Konflikte in Worten", () => {
    const n = (id: string) => ({ z1: "RE 1", z2: "S 2", a: "Zufahrt", b: "Gleis 1" })[id] ?? "?";
    expect(conflictText({ kind: "block", blockId: "b", trainIds: ["z1", "z2"], start: 485, end: 1440 }, n, n)).toBe("08:05 bis 24:00: RE 1 und S 2 gleichzeitig in Gleis 1");
    expect(conflictText({ kind: "jump", blockId: "b", trainIds: ["z1"], start: 510, end: 510, standsIn: "a" }, n, n)).toBe("08:30: RE 1 startet in Gleis 1, steht aber in Zufahrt");
  });
});
