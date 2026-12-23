import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMPTY_SCENERY, LIMITS, roomSlots, validateScenery, type Light, type Point, type Scenery, type SceneryObject, type Terrain } from "@openstellwerk/scenery";
import {
  addLevel, addObject, addPost, addressClash, addressProblem, addTerrain, addTrack, boardProblem, copyObject, dropPost, firstProblem, formatLeds, History, landing, ledClash, moveObject, needsConfirm, nextLed, parseLeds, patchLevel,
  patchObject, patchTerrain, preview, pushOver, removeLevel, removeObject, removePath, rotateObject, setBoard, setRooms, surfaceAt, terrainAt, trackAt,
} from "./scenery-edit";

const square = (x: number, y: number, size: number): Point[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const hill = (id: string, points: Point[], z: number, height: number, levelId = "oben"): Terrain => ({ id, levelId, points, z, height });
const house = (o: Partial<SceneryObject> = {}): SceneryObject => ({ id: "h", levelId: "oben", kind: "house", name: "Rathaus", x: 100, y: 75, z: 0, rot: 0, w: 20, d: 10, floors: 2, ...o });
const room = (id: string, o: Partial<Light> = {}): Light => ({ id, objectId: "h", name: id, ...o });
const plan = (p: Partial<Scenery> = {}): Scenery => ({ ...structuredClone(EMPTY_SCENERY), ...p });
const get = (s: Scenery, id = "h") => s.objects.find((o) => o.id === id)!;

describe("addObject", () => {
  it("legt jede Art mit ihren Maßen und Räumen an, und der Plan bleibt gültig", () => {
    let s = plan();
    const made: Record<string, [number, number, number | undefined, string[]]> = {};
    for (const kind of ["house", "church", "hall", "lampGroup", "tree", "platform", "street"] as const) {
      const r = addObject(s, kind, [150, 75], "oben");
      s = r.scenery;
      const o = get(s, r.id);
      made[kind] = [o.w, o.d, o.floors, s.lights.filter((l) => l.objectId === r.id).map((l) => `${l.name}${l.part ? ` ${l.part}` : ""}`)];
    }
    expect(made).toEqual({
      house: [12, 10, 2, ["Raum 1", "Raum 2"]], church: [27, 10, undefined, ["Kirchenschiff right", "Turm left"]], hall: [24, 14, 1, ["Raum 1"]],
      lampGroup: [1, 1, undefined, ["Alle Leuchten"]], tree: [3, 3, undefined, []], platform: [60, 6, undefined, []], street: [60, 11, undefined, []],
    });
    expect(() => validateScenery(s)).not.toThrow();
  });

  it("trifft in der Kirche die richtigen Fenster", () => {
    const { scenery } = addObject(plan(), "church", [150, 75], "oben");
    expect(roomSlots(1, scenery.lights).map((r) => r.part)).toEqual(["right", "left"]);
  });

  it("setzt aufs Raster, auf die Grundfläche und aufs Gelände, mit freiem Namen", () => {
    const a = addObject(plan({ terrain: [hill("t", square(0, 0, 50), 0, 7)] }), "house", [2.4, 20.6], "oben");
    expect(get(a.scenery, a.id)).toMatchObject({ x: 6, y: 21, z: 7, name: "Haus" });
    const b = addObject(a.scenery, "house", [100, 50], "oben");
    expect(get(b.scenery, b.id).name).toBe("Haus 2");
  });

  it("lehnt ab, was über die Grenzen des Plans ginge", () => {
    const full = plan({ objects: Array.from({ length: LIMITS.objects }, (_, i) => house({ id: `o${i}` })) });
    expect(() => addObject(full, "tree", [10, 10], "oben")).toThrow(/500 Objekte/);
    const lights = plan({ objects: [house()], lights: Array.from({ length: LIMITS.lights - 1 }, (_, i) => room(`l${i}`)) });
    expect(() => addObject(lights, "house", [10, 10], "oben")).toThrow(/1000 Lichter/);
    expect(() => addObject(lights, "hall", [10, 10], "oben")).not.toThrow();
  });
});

describe("moveObject", () => {
  it("rastet auf 1 cm ein und lässt den alten Plan unberührt", () => {
    const s = plan({ objects: [house()] });
    expect(get(moveObject(s, "h", [120.4, 60.6]))).toMatchObject({ x: 120, y: 61 });
    expect(get(s)).toMatchObject({ x: 100, y: 75 });
  });

  it("bleibt mit dem ganzen Umriss auf der Grundfläche, auch gedreht und bei ungeraden Maßen", () => {
    expect(get(moveObject(plan({ objects: [house()] }), "h", [-50, 500]))).toMatchObject({ x: 10, y: 145 });
    expect(get(moveObject(plan({ objects: [house({ rot: 90 })] }), "h", [-50, 500]))).toMatchObject({ x: 5, y: 140 });
    expect(get(moveObject(plan({ objects: [house({ w: 15 })] }), "h", [0, 75])).x).toBe(8); // 7,5 läge neben dem Raster
  });

  it("hält eine Laternengruppe mit allen Masten auf der Grundfläche", () => {
    const s = plan({ objects: [house({ kind: "lampGroup", w: 1, d: 1, points: [[0, 0], [40, 0]] })] });
    expect(get(moveObject(s, "h", [290, 75])).x).toBe(259);
  });

  it("wandert aufs Gelände und zurück", () => {
    const s = plan({ objects: [house()], terrain: [hill("t", square(0, 0, 50), 0, 7), hill("u", square(0, 0, 30), 7, 6)] });
    const up = moveObject(s, "h", [40, 40]), top = moveObject(up, "h", [20, 20]);
    expect([get(up).z, get(top).z, get(moveObject(top, "h", [100, 75])).z]).toEqual([7, 13, 0]);
  });
});

describe("rotateObject", () => {
  it("bleibt über 360° und unter 0° bei 0..359 und rastet auf 15° ein", () => {
    const at = (rot: number, by: number) => get(rotateObject(plan({ objects: [house({ rot })] }), "h", by)).rot;
    expect([at(345, 15), at(0, -15), at(350, 30), at(20, 15), at(0, 720)]).toEqual([0, 345, 15, 30, 0]);
  });

  it("schiebt am Rand zurück auf die Grundfläche", () => {
    expect(get(rotateObject(plan({ objects: [house({ y: 5 })] }), "h", 90))).toMatchObject({ rot: 90, y: 10 });
  });
});

describe("patchObject", () => {
  it("ändert nur das gemeinte Objekt, undefined entfernt den Wert", () => {
    const s = patchObject(plan({ objects: [house(), house({ id: "i" })] }), "h", { name: undefined, color: "#ffffff" });
    expect(get(s)).toMatchObject({ color: "#ffffff" });
    expect("name" in get(s)).toBe(false);
    expect(get(s, "i").name).toBe("Rathaus");
  });

  it("hält ein breiteres Haus auf der Grundfläche und setzt es beim Ebenenwechsel auf deren Gelände", () => {
    const s = plan({ levels: [...EMPTY_SCENERY.levels, { id: "unten", name: "Unten", z: -20 }], objects: [house({ x: 10 })], terrain: [hill("t", square(0, 50, 50), 0, 4, "unten")] });
    expect(get(patchObject(s, "h", { w: 40 })).x).toBe(20);
    expect(get(patchObject(s, "h", { levelId: "unten" })).z).toBe(4);
  });

  it("verteilt Räume neu, deren Etage wegfällt", () => {
    const s = plan({ objects: [house({ floors: 3 })], lights: [room("a", { floor: 0, part: "left" }), room("b", { floor: 2, part: "all" })] });
    expect(patchObject(s, "h", { floors: 2 }).lights).toEqual([room("a", { floor: 0, part: "left" }), room("b")]);
  });
});

describe("copyObject", () => {
  const s = plan({ objects: [house({ name: "Wohnhaus Nr. 5" })], lights: [room("a", { color: "#aabbcc", floor: 1, part: "left", output: { type: "wled", deviceId: "d", leds: [[0, 1]] } }), room("b")] });

  it("nimmt die Räume mit neuen Ids und ohne Anschluss mit und steht daneben", () => {
    const { scenery, id } = copyObject(s, "h");
    const copies = scenery.lights.filter((l) => l.objectId === id);
    expect(copies.map(({ id: _, ...l }) => l)).toEqual([{ objectId: id, name: "a", color: "#aabbcc", floor: 1, part: "left" }, { objectId: id, name: "b" }]);
    expect(new Set(scenery.lights.map((l) => l.id)).size).toBe(4);
    expect(get(scenery, id)).toMatchObject({ name: "Wohnhaus Nr. 6", y: 75, w: 20 });
    expect(get(scenery, id).x).toBeGreaterThanOrEqual(120);
    expect(scenery.lights[0]).toEqual(s.lights[0]);
    expect(() => validateScenery(scenery)).not.toThrow();
  });

  it("weicht am Rand zur anderen Seite aus", () => {
    const { scenery, id } = copyObject(moveObject(s, "h", [290, 75]), "h");
    expect(get(scenery, id).x).toBeLessThanOrEqual(270);
  });
});

it("removeObject nimmt die Lichter mit, fremde bleiben", () => {
  const s = removeObject(plan({ objects: [house(), house({ id: "i" })], lights: [room("a"), { ...room("b"), objectId: "i" }] }), "h");
  expect([s.objects.map((o) => o.id), s.lights.map((l) => l.id)]).toEqual([["i"], ["b"]]);
});

it("setRooms ersetzt nur die Räume dieses Objekts und behält die Reihenfolge der übrigen", () => {
  const s = plan({ objects: [house(), house({ id: "i" })], lights: [room("a"), room("b"), { ...room("c"), objectId: "i" }] });
  expect(setRooms(s, "h", [room("b"), { ...room("n"), objectId: "falsch" }]).lights.map((l) => [l.id, l.objectId])).toEqual([["b", "h"], ["n", "h"], ["c", "i"]]);
  expect(setRooms(s, "h", []).lights.map((l) => l.id)).toEqual(["c"]);
});

describe("surfaceAt", () => {
  const s = plan({
    levels: [...EMPTY_SCENERY.levels, { id: "unten", name: "Unten", z: -20 }],
    terrain: [hill("t", square(0, 0, 50), 0, 7), hill("u", square(0, 0, 30), 7, 6), hill("v", square(60, 0, 20), 5, -5), hill("w", square(0, 0, 50), 0, 3, "unten")],
    objects: [house({ kind: "platform", w: 60, d: 20 }), house({ id: "s", kind: "street", x: 100, y: 100, w: 60, d: 20 })],
  });
  it("liefert die höchste Oberkante unter dem Punkt, je Ebene und ohne Gelände 0", () => {
    expect([surfaceAt(s, "oben", [40, 40]), surfaceAt(s, "oben", [10, 10]), surfaceAt(s, "oben", [70, 10]), surfaceAt(s, "unten", [10, 10]), surfaceAt(s, "oben", [200, 100])]).toEqual([7, 13, 5, 3, 0]);
  });
  it("Straßen und Bahnsteige zählen nicht", () => {
    expect([surfaceAt(s, "oben", [100, 75]), surfaceAt(s, "oben", [100, 100])]).toEqual([0, 0]);
  });
  it("Bögen nach innen gehören nicht dazu", () => {
    const u: Point[] = [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]];
    expect([surfaceAt(plan({ terrain: [hill("t", u, 0, 4)] }), "oben", [15, 20]), surfaceAt(plan({ terrain: [hill("t", u, 0, 4)] }), "oben", [5, 20])]).toEqual([0, 4]);
  });
});

describe("Gelände und Gleise", () => {
  it("neues Gelände hebt, was darauf steht, und Löschen setzt es wieder ab", () => {
    const s = plan({ objects: [house({ x: 25, y: 25 }), house({ id: "lampe", kind: "lampGroup", x: 20, y: 20, z: 1.7 }), house({ id: "fern" })] });
    const { scenery: up, id } = addTerrain(s, "oben", square(0, 0, 50));
    expect(up.objects.map((o) => o.z)).toEqual([5, 6.7, 0]);
    expect(patchTerrain(up, id, { height: 9 }).objects.map((o) => o.z)).toEqual([9, 10.7, 0]);
    expect(removePath(up, id)).toMatchObject({ terrain: [], objects: s.objects });
  });

  it("stapelt Gelände, das ganz auf anderem liegt", () => {
    const { scenery } = addTerrain(plan({ terrain: [hill("t", square(0, 0, 50), 0, 7)] }), "oben", square(5, 5, 20));
    expect(scenery.terrain[1]).toMatchObject({ z: 7, height: 5 });
    expect(() => validateScenery(scenery)).not.toThrow();
  });

  it("legt Gleise an und löscht sie", () => {
    const { scenery, id } = addTrack(plan(), "oben", [[0, 0], [50, 0]], false);
    expect(() => validateScenery(scenery)).not.toThrow();
    expect(removePath(scenery, id).tracks).toEqual([]);
  });

  it("findet Gleise und Gelände unter dem Finger", () => {
    const s = plan({ terrain: [hill("t", square(0, 0, 50), 0, 7), hill("u", square(0, 0, 30), 7, 6)], tracks: [{ id: "g", levelId: "oben", points: [[100, 50], [200, 50], [200, 100]], closed: false }] });
    expect([trackAt(s, "oben", [150, 52], 3), trackAt(s, "oben", [150, 60], 3), trackAt(s, "oben", [150, 75], 3)]).toEqual(["g", undefined, undefined]);
    expect(trackAt({ ...s, tracks: [{ ...s.tracks[0]!, closed: true }] }, "oben", [150, 75], 3)).toBe("g"); // Rückweg zum Anfang
    expect([terrainAt(s, "oben", () => [10, 10]), terrainAt(s, "oben", () => [40, 40]), terrainAt(s, "oben", () => [90, 90])]).toEqual(["u", "t", undefined]);
  });

  it("landing trifft die Fläche, die der schräge Blick zuerst trifft", () => {
    const s = plan({ terrain: [hill("t", square(0, 0, 50), 0, 10)] });
    const ray = (x: number) => (h: number): Point => [x - h, 25]; // je höher die Ebene, desto weiter links trifft er
    expect([landing(s, "oben", ray(55)), landing(s, "oben", ray(80)), landing(s, "oben", ray(55), [20, 0])]).toEqual([[45, 25], [80, 25], [75, 25]]);
    expect(landing(s, "oben", () => undefined)).toBeUndefined();
  });
});

describe("Laternen einer Gruppe", () => {
  it("setzt Masten dorthin, wo getippt wurde, auch in gedrehten Gruppen, und nimmt den letzten wieder weg", () => {
    const s = plan({ objects: [house({ kind: "lampGroup", w: 1, d: 1, rot: 90 })] });
    const two = addPost(s, "h", [100, 95]);
    expect(get(two).points).toEqual([[0, 0], [20, 0]]); // 90° im Uhrzeigersinn: rechts wird vorn
    expect(get(dropPost(two, "h")).points).toEqual([[0, 0]]);
    expect(get(dropPost(dropPost(two, "h"), "h")).points).toEqual([[0, 0]]); // einer bleibt
  });
});

describe("Grundfläche und Ebenen", () => {
  const s = plan({
    objects: [house({ x: 280 }), house({ id: "i", name: undefined, kind: "tree", w: 3, d: 3, x: 290 }), house({ id: "k", name: "Kirche", x: 50 })],
    terrain: [hill("t", square(240, 0, 60), 0, 7)], tracks: [{ id: "g", levelId: "oben", points: [[10, 10], [295, 10]], closed: false }],
  });
  it("nennt, was beim Verkleinern außerhalb läge, und lässt sonst alles stehen", () => {
    const text = boardProblem(s, { w: 260, d: 150 })!;
    for (const part of ["„Rathaus“", "Baum", "Gelände", "Gleis"]) expect(text).toContain(part);
    expect(text).not.toContain("Kirche");
    expect(() => setBoard(s, { w: 260, d: 150 })).toThrow(text);
    expect(setBoard(s, { w: 300, d: 100 })).toMatchObject({ board: { w: 300, d: 100 }, objects: s.objects });
  });
  it("lässt Vergrößern zu, auch wenn schon etwas übersteht", () => {
    expect(boardProblem(plan({ objects: [house({ x: 400 })] }), { w: 320, d: 150 })).toBeUndefined();
  });

  it("löscht nur leere Ebenen und nie die letzte", () => {
    const { scenery, id } = addLevel(s);
    expect(scenery.levels[1]).toMatchObject({ name: "Ebene 2", z: -25 });
    expect(() => validateScenery(scenery)).not.toThrow();
    expect(patchLevel(scenery, id, { z: -30 }).levels[1]!.z).toBe(-30);
    expect(removeLevel(scenery, id).levels).toEqual(s.levels);
    expect(() => removeLevel(scenery, "oben")).toThrow(/nicht leer/);
    expect(() => removeLevel(plan(), "oben")).toThrow(/letzte/);
  });
});

describe("LED-Bereiche", () => {
  it("liest und schreibt „1-3, 7“ mit Nummern ab 0", () => {
    expect(parseLeds("1-3, 7")).toEqual([[1, 3], [7, 7]]);
    expect(parseLeds(" 0 – 4,12 ")).toEqual([[0, 4], [12, 12]]); // Gedankenstrich der Tablet-Tastatur
    expect(formatLeds([[1, 3], [7, 7]])).toBe("1-3, 7");
  });
  it("erklärt, was nicht stimmt", () => {
    expect(() => parseLeds("")).toThrow(/mindestens eine/i);
    expect(() => parseLeds("3-1")).toThrow(/rückwärts/);
    expect(() => parseLeds("1, x")).toThrow(/„x“/);
    expect(() => parseLeds("1200")).toThrow(/1199/);
    expect(() => parseLeds("7, 0-3, 3-5")).toThrow("LED 3 ist doppelt angegeben.");
    const many = (n: number) => Array.from({ length: n }, (_, i) => i * 2).join(",");
    expect(parseLeds(many(64))).toHaveLength(64);
    expect(() => parseLeds(many(65))).toThrow("Höchstens 64 LED-Bereiche je Raum, zusammenhängende LEDs als „1-3“ schreiben.");
  });
  const wled = (id: string, leds: [number, number][], deviceId = "d") => room(id, { output: { type: "wled", deviceId, leds } });
  it("findet doppelt vergebene LEDs und schlägt die nächsten freien vor", () => {
    const s = plan({ objects: [house()], lights: [wled("a", [[0, 3]]), wled("b", [[3, 5]]), wled("c", [[3, 3]], "e")] });
    expect(ledClash(s, s.lights[1]!)).toEqual({ led: 3, light: s.lights[0] });
    expect(ledClash(s, s.lights[2]!)).toBeUndefined();
    expect([nextLed(s, "d"), nextLed(s, "neu")]).toEqual([6, 0]);
  });
});

describe("firstProblem", () => {
  const wled = (leds: [number, number][]) => ({ output: { type: "wled" as const, deviceId: "k3x9ab2c", leds } });
  const devices = [{ id: "k3x9ab2c", name: "Stadt" }];
  const two = (a: Partial<Light>, b: Partial<Light>) => plan({ objects: [house(), house({ id: "i", name: "Bäckerei" })], lights: [{ ...room("a"), name: "Raum 1", ...a }, { ...room("b"), objectId: "i", name: "Raum 1", ...b }] });
  it("findet nichts an einem fertigen Plan", () => {
    expect(firstProblem(two(wled([[0, 1]]), wled([[2, 2]])), devices, {})).toBeUndefined();
    expect(firstProblem(plan({ objects: [house({ name: undefined })] }), devices, {})).toBeUndefined(); // Häuser dürfen namenlos sein
  });
  it("nennt bei doppelter LED beide Häuser und das Gerät mit Namen und zeigt auf den Raum", () => {
    expect(firstProblem(two(wled([[0, 1]]), wled([[1, 1]])), devices, {})).toEqual({ message: "LED 1 an „Stadt“ gehört zu „Raum 1“ (Rathaus) und zu „Raum 1“ (Bäckerei).", objectId: "h", lightId: "a" });
    expect(firstProblem(two(wled([[0, 1]]), wled([[1, 1]])), [], {})?.message).toContain("LED 1 an einem unbekannten Gerät");
  });
  it("nennt das Haus eines Raums ohne Namen", () => {
    expect(firstProblem(two({}, { name: "  " }), devices, {})).toEqual({ message: "Ein Raum in „Bäckerei“ hat noch keinen Namen.", objectId: "i", lightId: "b" });
  });
  it("meldet ein unlesbares LED-Feld, aber nur solange der Raum noch an LEDs hängt", () => {
    const s = two({}, wled([[1, 1]]));
    expect(firstProblem(s, devices, { b: "3-1" })).toEqual({ message: "LEDs von „Raum 1“ (Bäckerei): „3-1“ läuft rückwärts.", objectId: "i", lightId: "b" });
    expect(firstProblem(s, devices, { a: "3-1", weg: "x" })).toBeUndefined();
  });
  it("nennt doppelte LEDs im selben Raum und zu viele Bereiche mit Raum und Haus", () => {
    const at = { objectId: "i", lightId: "b" }, many = Array.from({ length: 65 }, (_, i): [number, number] => [i * 2, i * 2]);
    expect(firstProblem(two({}, wled([[0, 3], [2, 2]])), devices, {})).toEqual({ message: "LEDs von „Raum 1“ (Bäckerei): LED 2 ist doppelt angegeben.", ...at });
    expect(firstProblem(two({}, wled(many)), devices, {})).toMatchObject({ message: expect.stringMatching(/^LEDs von „Raum 1“ \(Bäckerei\): Höchstens 64 LED-Bereiche/), ...at });
  });
  it("nennt eine Ebene ohne Namen mit ihrer Höhe", () => {
    expect(firstProblem(plan({ levels: [...EMPTY_SCENERY.levels, { id: "u", name: "", z: -26 }] }), devices, {})).toEqual({ message: "Die Ebene auf -26 cm hat noch keinen Namen." });
  });
});

describe("Lampen an der Z21", () => {
  const turnout = (address: number) => ({ output: { type: "turnout" as const, address } });
  const ext = (address: number) => ({ output: { type: "ext" as const, address, on: 1, off: 0 } });
  const two = (a: Partial<Light>, b: Partial<Light>) => plan({ objects: [house(), house({ id: "i", name: "Bäckerei" })], lights: [{ ...room("a"), name: "Raum 1", ...a }, { ...room("b"), objectId: "i", name: "Raum 1", ...b }] });
  const problem = (s: Scenery, saved?: Scenery, confirmed: string[] = []) => firstProblem(s, [], {}, { saved, confirmed: new Set(confirmed) });

  it("nennt Haus und Raum bei fehlender oder unmöglicher Adresse", () => {
    expect(problem(two({}, turnout(0)))).toEqual({ message: "„Raum 1“ (Bäckerei): Die Z21-Adresse fehlt.", objectId: "i", lightId: "b" });
    expect(problem(two({}, turnout(16385)))?.message).toBe("„Raum 1“ (Bäckerei): Die Z21-Adresse muss von 1 bis 16384 gehen.");
    expect(problem(two({}, ext(2044)))?.message).toBe("„Raum 1“ (Bäckerei): Die Z21-Adresse muss von 1 bis 2043 gehen.");
    expect([addressProblem(turnout(16384).output), addressProblem(ext(2043).output), addressProblem({ type: "wled", deviceId: "d", leds: [[0, 0]] })]).toEqual([undefined, undefined, undefined]);
  });
  it("nennt bei doppelter Adresse beide Räume mit Haus, Schaltdecoder und DCCext zählen getrennt", () => {
    const s = two(turnout(41), turnout(41));
    expect(problem(s, s)).toEqual({ message: "Die Z21-Adresse 41 gehört zu „Raum 1“ (Rathaus) und zu „Raum 1“ (Bäckerei).", objectId: "h", lightId: "a" });
    expect(addressClash(s, s.lights[1]!)).toBe(s.lights[0]);
    const apart = two(turnout(41), ext(41)), missing = two(turnout(0), turnout(0));
    expect([addressClash(apart, apart.lights[0]!), addressClash(missing, missing.lights[0]!)]).toEqual([undefined, undefined]);
  });
  it("verlangt den Haken für neue und geänderte Adressen, nicht für gespeicherte", () => {
    const saved = two(turnout(41), {}), message = "„Raum 1“ (Rathaus): Bitte bestätigen, dass an Adresse 42 nur diese Lampe hängt.";
    expect(problem(saved, saved)).toBeUndefined();
    expect(problem(two(turnout(42), {}), saved)).toEqual({ message, objectId: "h", lightId: "a" });
    expect(problem(two(turnout(42), {}), saved, ["a turnout:42"])).toBeUndefined();
    expect(problem(two(turnout(41), {}))?.message).toContain("Adresse 41");
    expect(needsConfirm(two(ext(41), {}).lights[0]!, saved)).toBe(true); // andere Anschlussart, anderer Decoder
    expect(needsConfirm(two({ ...turnout(41), name: "Saal" }, {}).lights[0]!, saved)).toBe(false);
  });
  it("behält den Haken für seine Adresse über Rückgängig und Wiederholen, aber nicht für eine andere", () => {
    const saved = two(turnout(41), {}), h = new History(saved), confirmed = ["a turnout:42"];
    h.push(two(turnout(42), {}));
    h.undo(); expect(problem(h.value, saved, confirmed)).toBeUndefined();
    h.redo(); expect(problem(h.value, saved, confirmed)).toBeUndefined();
    h.push(two(turnout(43), {})); expect(problem(h.value, saved, confirmed)?.message).toContain("Adresse 43");
    confirmed.push("a turnout:43"); h.undo();
    expect([h.value.lights[0]!.output, problem(h.value, saved, confirmed)]).toEqual([turnout(42).output, undefined]); // auch der erste Haken gilt noch
  });
});

describe("History", () => {
  it("geht zurück und wieder vor und verwirft Wiederholen nach einer neuen Änderung", () => {
    const h = new History(0);
    expect([h.canUndo, h.canRedo]).toEqual([false, false]);
    h.push(1); h.push(2); h.undo();
    expect([h.value, h.canUndo, h.canRedo]).toEqual([1, true, true]);
    h.redo(); expect(h.value).toBe(2);
    h.undo(); h.push(3);
    expect([h.value, h.canRedo]).toEqual([3, false]);
    h.redo(); expect(h.value).toBe(3);
    h.undo(); h.undo(); h.undo();
    expect(h.value).toBe(0);
  });
  it("merkt sich höchstens 50 Schritte", () => {
    const h = new History(0);
    for (let i = 1; i <= 60; i++) h.push(i);
    let n = 0;
    while (h.canUndo) { h.undo(); n++; }
    expect([n, h.value]).toEqual([50, 10]);
  });
  it("pushOver fasst Tippen in einem Feld zu einem Schritt zusammen, immer ab dem Stand davor", () => {
    const h = new History([1]);
    const add = (n: number) => (v: number[]) => [...v, n];
    expect(pushOver(h, add(2), false)).toBe(true);
    expect(pushOver(h, add(25), true)).toBe(true);
    expect(h.value).toEqual([1, 25]);
    expect(pushOver(h, (v) => v, true)).toBe(false); // wieder wie vorher: kein Schritt
    expect([h.value, h.canUndo]).toEqual([[1], false]);
    expect(pushOver(h, (v) => v, false)).toBe(false);
  });
});

describe("docs/beispiel-licht.json", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../docs/beispiel-licht.json", import.meta.url), "utf8"));
  it("ist gültig, hat 200 Objekte oder mehr und keine Anschlüsse", () => {
    const s = validateScenery(raw);
    expect(s.objects.length).toBeGreaterThanOrEqual(200);
    expect(s.lights.length).toBeGreaterThan(0);
    expect(s.lights.filter((l) => l.output)).toEqual([]);
  });
  it("steht ganz auf der Grundfläche und nichts schwebt oder steckt im Gelände", () => {
    const s = validateScenery(raw);
    for (const o of s.objects) {
      const moved = get(moveObject(s, o.id, [o.x, o.y]), o.id);
      expect([o.id, Math.abs(moved.x - o.x) < 1, Math.abs(moved.y - o.y) < 1]).toEqual([o.id, true, true]);
      if (o.name !== "Bahnsteiglicht") expect([o.id, o.z]).toEqual([o.id, surfaceAt(s, o.levelId, [o.x, o.y])]);
    }
  });
});

describe("Größe vor dem Setzen", () => {
  const s = structuredClone(EMPTY_SCENERY), level = s.levels[0]!.id;
  it("setzt in der gewählten Größe, sonst in der üblichen", () => {
    expect(addObject(s, "house", [100, 50], level, { w: 20, floors: 3, rot: 30 }).scenery.objects[0]).toMatchObject({ w: 20, d: 10, floors: 3, rot: 30 });
    expect(addObject(s, "house", [100, 50], level).scenery.objects[0]).toMatchObject({ w: 12, d: 10, floors: 2, rot: 0 });
  });
  it("zeigt den Umriss dort, wo das Haus dann steht, auch am Rand", () => {
    for (const at of [[100, 50], [1, 1]] as [number, number][]) {
      const o = addObject(s, "house", at, level, { w: 20 }).scenery.objects[0]!, { points, height } = preview(s, "house", at, level, { w: 20 });
      expect(points).toEqual([[o.x - 10, o.y - 5], [o.x + 10, o.y - 5], [o.x + 10, o.y + 5], [o.x - 10, o.y + 5]]);
      expect(height).toBe(o.z);
    }
  });
});
