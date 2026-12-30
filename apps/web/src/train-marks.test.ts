import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Layout, Tile } from "@openstellwerk/protocol/layout";
import type { Train } from "@openstellwerk/timetable";
import type { StationState } from "./api";
import { DisplayView, LayoutEditorPage, LayoutTab } from "./layout";
import { signWidth, SIGN_H, TILE, trainMarks, trainsText, type TrainMark } from "./train-marks";

const tile = (id: string, x: number, y: number, o: Partial<Tile> = {}): Tile => ({ id, x, y, kind: "straight", rot: 0, ...o });
const melder = { bus: "rbus", module: 1, input: 1 } as const;
const layout = (tiles: Tile[], tileIds = tiles.map((t) => t.id)): Layout => ({ cols: 20, rows: 8, tiles, routes: [], blocks: [{ id: "b", name: "Gleis 1", tileIds }] });
const train = (o: Partial<Train> = {}): Train => ({ id: "z1", name: "Regionalexpress 1", number: "RE 1", address: 3, location: { blockId: "b", source: "manual", since: 0 }, ...o });
const live = (trains: Train[], o: object = {}) => ({ turnouts: {}, extAccessories: {}, rmbus: [], loconetDetectors: [], canDetectors: [], locos: [], timetable: { trains }, ...o });
const loco = (o: object = {}) => ({ address: 3, steps: 128 as const, speed: 40, forward: true, functions: [], emergencyStop: false, busy: false, ...o });
const line = [3, 4, 5, 6, 7].map((x) => tile(`t${x}`, x, 4));

type Box = [number, number, number, number];
const box = (m: TrainMark): Box => [m.x * TILE - signWidth(m) / 2, m.y * TILE - SIGN_H / 2, m.x * TILE + signWidth(m) / 2, m.y * TILE + SIGN_H / 2];
const hit = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

describe("Züge im Gleisbild", () => {
  it("setzt das Schild über die Mitte des Blocks, auch wenn tileIds anders geordnet ist", () => {
    const [m, ...rest] = trainMarks(layout(line, ["t7", "t3", "t5", "t4", "t6"]), live([train()]));
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ trainId: "z1", name: "RE 1", blockId: "b", x: 5.5, uncertain: false, moving: false });
    expect(m!.y).toBeGreaterThan(4);
    expect(m!.y).toBeLessThan(4.5);
  });
  it("nimmt bei Gleichstand das erste Feld", () => {
    expect(trainMarks(layout(line, ["t4", "t3"]), live([train()]))[0]!.x).toBe(4.5);
  });
  it("kürzt den Namen ohne Nummer auf 12 Zeichen", () => {
    expect(trainMarks(layout(line), live([train({ number: undefined })]))[0]!.name).toBe("Regionalexp…");
    expect(trainMarks(layout(line), live([train({ number: undefined, name: "Güterzug 123" })]))[0]!.name).toBe("Güterzug 123");
  });
  it("zeigt nichts ohne Standort, Block, Felder oder Fahrplan", () => {
    expect(trainMarks(layout(line), live([train({ location: undefined })]))).toEqual([]);
    expect(trainMarks(layout(line), live([train({ location: { blockId: "weg", source: "manual", since: 0 } })]))).toEqual([]);
    expect(trainMarks(layout(line, []), live([train()]))).toEqual([]);
    expect(trainMarks({ ...layout(line), blocks: undefined }, live([train()]))).toEqual([]);
    expect(trainMarks(layout(line), live([], { timetable: undefined }))).toEqual([]);
  });
  it("gilt als unsicher, wenn der Standort es ist oder der Block sicher frei meldet", () => {
    const l = layout([tile("t", 5, 4, { feedback: melder })]);
    const at = (occupied?: boolean, uncertain?: boolean) => trainMarks(l, live([train({ location: { blockId: "b", source: "carried", since: 0, uncertain } })],
      occupied === undefined ? {} : { rmbus: [{ module: 1, inputs: [occupied] }] }))[0]!.uncertain;
    expect(at(true, true)).toBe(true);
    expect(at(false)).toBe(true);
    expect(at(true)).toBe(false);
    expect(at(undefined)).toBe(false); // ein stummer Melder widerlegt den Standort nicht
  });
  it("kennzeichnet „fährt“ nur bei bekannter, fahrender Lok", () => {
    const moving = (locos: object[]) => trainMarks(layout(line), live([train()], { locos }))[0]!.moving;
    expect(moving([loco()])).toBe(true);
    expect(moving([loco({ speed: 0 })])).toBe(false);
    expect(moving([loco({ emergencyStop: true })])).toBe(false);
    expect(moving([loco({ address: 4 })])).toBe(false);
    expect(moving([])).toBe(false);
  });
  it("hält mehrere Züge im selben Block auseinander, waagerecht und senkrecht, auch am Rand", () => {
    for (const rot of [0, 1, 2, 3]) for (const [x, y] of [[5, 4], [0, 0], [19, 7]] as const) {
      const marks = trainMarks(layout([tile("t", x, y, { rot, label: "Gleis 1" })]), live(["a", "b", "c"].map((id) => train({ id }))));
      expect(marks).toHaveLength(3);
      for (const m of marks) {
        const [x0, y0, x1, y1] = box(m);
        expect(Math.min(x0, y0, 20 * TILE - x1, 8 * TILE - y1)).toBeGreaterThanOrEqual(0);
        for (const n of marks) if (n !== m) expect(hit(box(m), box(n))).toBe(false);
      }
    }
  });
  it("lässt dem wartenden Zug seinen Platz, gleich wo der ankommende in der Zugliste steht", () => {
    const l = layout(line);
    const at = (id: string, since: number) => train({ id, location: { blockId: "b", source: "carried", since } });
    const spot = (trains: Train[], id: string) => { const m = trainMarks(l, live(trains)).find((q) => q.trainId === id)!; return [m.x, m.y]; };
    const alone = spot([at("m", 100)], "m");
    expect(spot([at("a", 200), at("m", 100)], "m")).toEqual(alone);
    expect(spot([at("m", 100), at("z", 200)], "m")).toEqual(alone);
    // gleich lange da: die id entscheidet, nicht die Liste
    expect(spot([at("z", 100), at("m", 100)], "m")).toEqual(alone);
    // die Reihenfolge der Schilder bleibt die der Zugliste, sonst bräche das Umhängen im DOM das Gleiten ab
    expect(trainMarks(l, live([at("a", 200), at("m", 100)])).map((m) => m.trainId)).toEqual(["a", "m"]);
  });
  it("bildet die Mitte nur aus Feldern mit Gleis", () => {
    const text = [13, 14, 15].map((x) => tile(`x${x}`, x, 4, { kind: "text" }));
    expect(trainMarks(layout([...line, ...text]), live([train()]))[0]!.x).toBe(5.5);
  });
  it("weicht einem Signal über dem Gleis nach unten aus", () => {
    const m = trainMarks(layout([tile("t", 5, 4), tile("s", 6, 4, { kind: "signal" })], ["t"]), live([train({ number: "RE 12345678" })]))[0]!;
    expect(m.x).toBe(5.5);
    expect(m.y).toBeGreaterThan(4.5);
  });
  it("behält den Platz, wenn der Zug losfährt oder unsicher wird", () => {
    const l = layout([tile("t", 5, 4), tile("s", 6, 4, { kind: "signal" })], ["t"]);
    for (const number of ["RE 1", "RE 123", "RE 12345", "RE 1234567"]) {
      const place = (uncertain: boolean, locos: object[]) => { const m = trainMarks(l, live([train({ number, location: { blockId: "b", source: "manual", since: 0, uncertain } })], { locos }))[0]!; return [m.x, m.y]; };
      expect(place(true, [loco()])).toEqual(place(false, []));
    }
  });
  it.each(["beispiel-gleisbild", "beispiel-rundkurs"])("verdeckt in %s weder Gleis noch Signal noch Beschriftung", (file) => {
    const l = JSON.parse(readFileSync(new URL(`../../../docs/${file}.json`, import.meta.url), "utf8")) as Layout;
    const marks = trainMarks(l, live(l.blocks!.map((b, i) => train({ id: b.id, number: `RE ${i + 1}`, location: { blockId: b.id, source: "manual", since: 0 } }))));
    expect(marks).toHaveLength(l.blocks!.length);
    for (const m of marks) for (const t of l.tiles) {
      const cx = (t.x + 0.5) * TILE, cy = (t.y + 0.5) * TILE, b = box(m);
      if (t.kind !== "text") expect(hit(b, [cx - 2, cy - 2, cx + 2, cy + 2]), `${m.name} auf ${t.id}`).toBe(false);
      if (t.kind === "signal") { const a = (t.rot * Math.PI) / 4, lx = cx + 13 * Math.sin(a), ly = cy - 13 * Math.cos(a); expect(hit(b, [lx - 6, ly - 6, lx + 6, ly + 6]), `${m.name} auf Signal ${t.id}`).toBe(false); }
      else if (t.label) expect(hit(b, [cx - t.label.length * 3, cy + 9, cx + t.label.length * 3, cy + 22]), `${m.name} auf ${t.label}`).toBe(false);
    }
  });
  it("beschreibt die Züge als Text", () => {
    const l = layout(line);
    expect(trainsText(l, trainMarks(l, live([train(), train({ id: "z2", name: "Güterzug", number: undefined, address: 4, location: { blockId: "b", source: "manual", since: 0, uncertain: true } })], { locos: [loco()] }))))
      .toBe("Züge: Regionalexpress 1 (RE 1) in Gleis 1, fährt; Güterzug in Gleis 1, Standort unsicher.");
    expect(trainsText(l, [])).toBe("");
  });
});

describe("Anzeige der Schilder", () => {
  const timetable = {
    trains: [train({ location: { blockId: "b", source: "carried", since: 0, uncertain: true } })], instances: [], lateLimit: 5,
    clock: { running: false, factor: 1, baseModel: 0, baseReal: 0 },
  };
  const state = { connected: true, ...live([], { locos: [loco()], timetable }), garage: [], layout: layout(line) } as unknown as StationState;
  const run = async () => {};
  it("steht in der Bedienung, mit Rand, Fragezeichen und Text für Screenreader", () => {
    const h = renderToStaticMarkup(createElement(LayoutTab, { state, run, fresh: true }));
    expect(h).toContain('class="train-mark uncertain"');
    expect(h).toContain("RE 1 ?");
    const id = /aria-describedby="([^"]+)"/.exec(h)![1];
    expect(h).toContain(`id="${id}" class="sr-only">Züge: Regionalexpress 1 (RE 1) in Gleis 1, fährt, Standort unsicher.`);
    expect(h).not.toContain("aria-live");
  });
  it("steht auf der Anzeige, aber nicht im Editor", () => {
    expect(renderToStaticMarkup(createElement(DisplayView, { state, fresh: true }))).toContain("train-mark");
    expect(renderToStaticMarkup(createElement(LayoutEditorPage, { state, run, done: () => {}, toRoutes: () => {}, fresh: true }))).not.toContain("train-mark");
  });
});
