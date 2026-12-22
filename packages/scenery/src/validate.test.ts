import { describe, expect, it } from "vitest";
import { EMPTY_SCENERY, validateScenery } from "./index.js";

const base = (): any => ({
  ...structuredClone(EMPTY_SCENERY),
  objects: [{ id: "h1", levelId: "oben", kind: "house", name: "Rathaus", x: 50, y: 40, z: 0, rot: 0, w: 20, d: 13, floors: 3 }],
  lights: [{ id: "l1", objectId: "h1", name: "Eingang" }],
});
const wled = (leds: [number, number][], deviceId = "d") => ({ type: "wled", deviceId, leds });

describe("validateScenery", () => {
  it("nimmt einen gültigen Plan an und ändert die Eingabe nicht", () => {
    const b = base();
    const copy = structuredClone(b);
    expect(validateScenery(b)).toEqual(b);
    expect(b).toEqual(copy);
  });
  it("nimmt den leeren Plan an", () => expect(validateScenery(EMPTY_SCENERY)).toEqual(EMPTY_SCENERY));
  it("wirft unbekannte Felder weg und lässt fehlende optionale Felder fehlen", () => {
    const b = base();
    b.objects[0].extra = 1;
    b.extra = 2;
    const out = validateScenery(b);
    expect(out).toEqual(base());
    expect("roof" in out.objects[0]).toBe(false);
    expect("output" in out.lights[0]).toBe(false);
  });
  it("behält Ausgänge, Farben und Teile", () => {
    const b = base();
    b.lights[0] = { ...b.lights[0], output: wled([[0, 3]]), color: "#ffcc88", floor: 1, part: "left" };
    expect(validateScenery(b)).toEqual(b);
  });
  it.each<[string, (s: any) => void, RegExp]>([
    ["Grundfläche", (s) => { s.board.w = 2001; }, /Grundfläche/],
    ["doppelte id", (s) => { s.objects.push({ ...s.objects[0] }); }, /doppelt/],
    ["unbekannte Ebene", (s) => { s.objects[0].levelId = "x"; }, /Rathaus.*Ebene/],
    ["Licht ohne Objekt", (s) => { s.lights[0].objectId = "weg"; }, /Eingang.*Objekt/],
    ["Licht an einem Baum", (s) => { s.objects[0].kind = "tree"; }, /Eingang/],
    ["NaN als Maß", (s) => { s.objects[0].w = NaN; }, /Rathaus.*Breite/],
    ["501 Objekte", (s) => { s.objects = Array.from({ length: 501 }, (_, i) => ({ ...s.objects[0], id: "o" + i })); s.lights = []; }, /500/],
    ["LED-Bereich rückwärts", (s) => { s.lights[0].output = wled([[5, 3]]); }, /Eingang.*LED/],
    ["leere LED-Liste", (s) => { s.lights[0].output = wled([]); }, /Eingang.*LED/],
    ["65 LED-Bereiche", (s) => { s.lights[0].output = wled(Array.from({ length: 65 }, (_, n) => [n * 2, n * 2])); }, /Eingang.*höchstens 64 LED-Bereiche/],
    ["zu viele Bereiche, vor dem Blick auf den einzelnen", (s) => { s.lights[0].output = wled(Array.from({ length: 100_000 }, () => ["x", "x"] as any)); }, /höchstens 64/],
    ["LED zweimal im selben Raum", (s) => { s.lights[0].output = wled([[7, 9], [0, 3], [3, 5]]); }, /Eingang.*LED 3 .*doppelt/],
    ["LED über 1199", (s) => { s.lights[0].output = wled([[0, 1200]]); }, /Eingang.*LED/],
    ["Weichenadresse 0", (s) => { s.lights[0].output = { type: "turnout", address: 0 }; }, /Eingang.*Adresse/],
    ["ext-Adresse 2045", (s) => { s.lights[0].output = { type: "ext", address: 2045, on: 1, off: 0 }; }, /Eingang.*Adresse/],
    ["ext-Wert 256", (s) => { s.lights[0].output = { type: "ext", address: 7, on: 256, off: 0 }; }, /Eingang/],
    ["keine Ebene", (s) => { s.levels = []; s.objects = []; s.lights = []; }, /Ebene/],
    ["rot 360", (s) => { s.objects[0].rot = 360; }, /Rathaus.*Drehung/],
    ["Etagen 9", (s) => { s.objects[0].floors = 9; }, /Rathaus.*Etagen/],
    ["Kante 0,4", (s) => { s.objects[0].d = 0.4; }, /Rathaus.*Tiefe/],
    ["Farbe ohne #", (s) => { s.objects[0].color = "red"; }, /Rathaus.*Farbe/],
    ["Name zu lang", (s) => { s.objects[0].name = "x".repeat(61); }, /Rathaus|60/],
    ["201 Punkte", (s) => { s.objects[0].points = Array.from({ length: 201 }, () => [0, 0]); }, /200/],
    ["leere Id", (s) => { s.lights[0].id = ""; }, /Id/],
  ])("lehnt ab: %s", (_n, change, message) => {
    const b = base();
    change(b);
    expect(() => validateScenery(b)).toThrow(message);
  });
  it("lehnt dieselbe LED an zwei Räumen ab", () => {
    const b = base();
    b.lights[0].output = wled([[0, 4]]);
    b.lights.push({ id: "l2", objectId: "h1", name: "Saal", output: wled([[4, 6]]) });
    expect(() => validateScenery(b)).toThrow(/LED 4.*Eingang.*Saal/);
  });
  it("nimmt 64 Bereiche an und prüft 1000 Lichter damit in unter einer Sekunde", () => {
    const b = base();
    // je Raum ein eigenes Gerät und fast alle 1200 LEDs: mehr kann ein Plan nicht zu prüfen geben
    b.lights = Array.from({ length: 1000 }, (_, i) => ({ id: `l${i}`, objectId: "h1", name: `Raum ${i}`, output: wled(Array.from({ length: 64 }, (_, n) => [n * 18, n * 18 + 17]), `d${i}`) }));
    const start = performance.now();
    expect(validateScenery(b).lights).toHaveLength(1000);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("erlaubt dieselbe LED-Nummer an verschiedenen Geräten und angrenzende Bereiche", () => {
    const b = base();
    b.lights[0].output = wled([[0, 3]]);
    b.lights.push({ id: "l2", objectId: "h1", name: "Saal", output: wled([[4, 6]]) }, { id: "l3", objectId: "h1", name: "Keller", output: wled([[0, 3]], "e") });
    expect(() => validateScenery(b)).not.toThrow();
  });
  it("lehnt dieselbe Z21-Adresse an zwei Räumen ab", () => {
    const b = base();
    b.lights[0].output = { type: "turnout", address: 41 };
    b.lights.push({ id: "l2", objectId: "h1", name: "Saal", output: { type: "turnout", address: 41, invert: true } });
    expect(() => validateScenery(b)).toThrow(/41/);
  });
  it("behält Lichter an unbekannten Geräten", () => {
    const b = base();
    b.lights[0].output = wled([[0, 2]], "gibt-es-nicht");
    expect(validateScenery(b).lights[0].output).toEqual(b.lights[0].output);
  });
});
