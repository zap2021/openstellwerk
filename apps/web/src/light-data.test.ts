import { describe, expect, it } from "vitest";
import type { Light, Scenery, SceneryObject } from "@openstellwerk/scenery";
import type { LightingView, LightView } from "./api";
import { Newest, lightLabel, places, statusText } from "./light-data";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Ladevorgänge, die der Test selbst beendet. */
function loader() {
  const open: { done: (v: string) => void; fail: (e: Error) => void }[] = [];
  const got: string[] = [];
  let started = 0;
  const newest = new Newest<string>(() => { started++; return new Promise((done, fail) => open.push({ done, fail })); }, (v) => got.push(v));
  return { newest, open, got, started: () => started };
}

describe("Newest", () => {
  it("lädt nach drei weiteren Nummern während des Ladens genau einmal nach", async () => {
    const { newest, open, got, started } = loader();
    newest.want(1);
    newest.want(2); newest.want(3); newest.want(4);
    expect(started()).toBe(1); // nie zwei gleichzeitig
    open[0]!.done("alt");
    await tick();
    expect(started()).toBe(2);
    open[1]!.done("neu");
    await tick();
    expect(started()).toBe(2);
    expect(got).toEqual(["alt", "neu"]);
  });
  it("lädt dieselbe Nummer nicht noch einmal und ohne Nummer gar nicht", async () => {
    const { newest, open, started } = loader();
    newest.want(undefined);
    expect(started()).toBe(0);
    newest.want(1); newest.want(1);
    open[0]!.done("a");
    await tick();
    newest.want(1); newest.want(undefined);
    expect(started()).toBe(1);
  });
  it("lädt auch bei einer kleineren Nummer neu (Sicherung zurückgespielt)", async () => {
    const { newest, open, started } = loader();
    newest.want(9);
    open[0]!.done("a");
    await tick();
    newest.want(3);
    expect(started()).toBe(2);
  });
  it("versucht es nach einem Fehler bei der nächsten Nachfrage wieder, nicht in einer Schleife", async () => {
    const { newest, open, got, started } = loader();
    newest.want(1);
    open[0]!.fail(new Error("weg"));
    await tick();
    expect(started()).toBe(1);
    newest.want(1);
    expect(started()).toBe(2);
    open[1]!.done("da");
    await tick();
    expect(got).toEqual(["da"]);
  });
});

const object = (id: string, o: Partial<SceneryObject> = {}): SceneryObject => ({ id, levelId: "oben", kind: "house", x: 0, y: 0, z: 0, rot: 0, w: 10, d: 10, ...o });
const light = (id: string, objectId: string): Light => ({ id, objectId, name: id });
const scenery = (objects: SceneryObject[], lights: Light[]): Scenery => ({ rev: 1, board: { w: 300, d: 150 }, levels: [{ id: "oben", name: "Oben", z: 0 }], terrain: [], tracks: [], objects, lights });
const view = (lights: Record<string, Partial<LightView>>): LightingView =>
  ({ rev: 1, devices: [], lights: Object.fromEntries(Object.entries(lights).map(([id, v]) => [id, { on: false, bri: 80, status: "ok", ...v }])) });

describe("places", () => {
  it("nennt nur Objekte mit Lichtern, nach Name, und zählt den Sollzustand", () => {
    const s = scenery(
      [object("r", { name: "Rathaus" }), object("t", { kind: "tree", name: "Ahorn" }), object("a", { name: "Ärztehaus" }), object("h10", { name: "Haus 10" }), object("h2", { name: "Haus 2" })],
      [light("r1", "r"), light("r2", "r"), light("r3", "r"), light("a1", "a"), light("x", "h10"), light("y", "h2")],
    );
    const got = places(s, view({ r1: { on: true }, r2: { on: true, status: "offline" }, r3: {}, a1: {}, x: {}, y: {} }));
    expect(got.map((p) => p.object.name)).toEqual(["Ärztehaus", "Haus 2", "Haus 10", "Rathaus"]);
    expect(got[3]).toMatchObject({ on: 2, lights: [{ light: { id: "r1" } }, { light: { id: "r2" } }, { light: { id: "r3" } }] });
  });
  it("meldet nicht erreichbare, gestörte und doppelt belegte Lichter als Problem, nicht angeschlossene nicht", () => {
    const problem = (v: Partial<LightView>) => places(scenery([object("r")], [light("a", "r"), light("b", "r")]), view({ a: {}, b: v }))[0]!.problem;
    expect(problem({ status: "offline" })).toBe("nicht erreichbar");
    expect(problem({ status: "error", message: "Das Gerät hat nur 60 LEDs" })).toBe("Das Gerät hat nur 60 LEDs");
    expect(problem({ status: "conflict" })).toBe("Adresse belegt");
    expect(problem({ status: "none" })).toBeUndefined();
    expect(problem({ status: "ok" })).toBeUndefined();
  });
  it("lässt Lichter aus, deren Zustand noch nicht geladen ist", () => {
    const s = scenery([object("r"), object("n")], [light("a", "r"), light("neu", "r"), light("neu2", "n")]);
    expect(places(s, view({ a: { on: true } }))).toMatchObject([{ object: { id: "r" }, on: 1, lights: [{ light: { id: "a" } }] }]);
  });
});

describe("Texte am Licht", () => {
  const v = (o: Partial<LightView>): LightView => ({ on: true, bri: 80, status: "ok", ...o });
  it("sagt „an“ nur, wenn das Gerät es bestätigt", () => {
    expect(lightLabel(v({}))).toBe("an");
    for (const status of ["none", "offline", "conflict", "error"] as const) expect(lightLabel(v({ status }))).toBe("soll an");
    expect(lightLabel(v({ on: false }))).toBe("aus");
    expect(lightLabel(v({ on: false, status: "offline" }))).toBe("aus");
  });
  it("nennt den Grund", () => {
    expect(statusText(v({}))).toBeUndefined();
    expect(statusText(v({ status: "none" }))).toBe("nicht angeschlossen");
    expect(statusText(v({ status: "offline", message: "Dort antwortet kein WLED" }))).toBe("nicht erreichbar");
    expect(statusText(v({ status: "error" }))).toBe("gestört");
  });
});
