import { BufferGeometry, InstancedMesh, Mesh, Raycaster, Vector3, type Object3D } from "three";
import { describe, expect, it } from "vitest";
import type { Light, Scenery, SceneryObject } from "@openstellwerk/scenery";
import type { LightView } from "../api";
import { buildScenery, groundPoint, pickObject } from "./build";
import { daylightAt, paneLight } from "./looks";

const obj = (o: Partial<SceneryObject>): SceneryObject => ({ id: "h", levelId: "oben", kind: "house", x: 150, y: 75, z: 0, rot: 0, w: 15, d: 11, floors: 3, ...o });
const room = (id: string, o: Partial<Light> = {}): Light => ({ id, objectId: "h", name: id, ...o });
const plan = (o: Partial<Scenery>): Scenery => ({ rev: 1, board: { w: 300, d: 150 }, levels: [{ id: "oben", name: "Oben", z: 0 }], terrain: [], tracks: [], objects: [], lights: [], ...o });
const worldOf = (o: Object3D) => o.getWorldPosition(new Vector3());
/** Senkrecht von oben auf den Punkt x, y des Plans (Grundfläche 300 × 150). */
const above = (x: number, y: number) => new Raycaster(new Vector3(x - 150, 900, y - 75), new Vector3(0, -1, 0));

describe("buildScenery", () => {
  it("gibt bei 5 Räumen auf 3 Etagen jedem Raum mindestens ein Fenster und kein Fenster zwei Räumen", () => {
    const b = buildScenery(plan({ objects: [obj({})], lights: ["a", "b", "c", "d", "e"].map((id) => room(id)) }));
    const all = [...b.panes.values()].flat();
    expect([...b.panes.keys()]).toEqual(["a", "b", "c", "d", "e"]);
    for (const list of b.panes.values()) expect(list.length).toBeGreaterThan(0);
    expect(new Set(all).size).toBe(all.length);
  });

  it("setzt einen Raum über den Etagen des Hauses in die oberste Etage", () => {
    const b = buildScenery(plan({ objects: [obj({ floors: 2 })], lights: [room("a", { floor: 7, part: "left" }), room("b", { floor: 1, part: "left" })] }));
    expect(b.panes.get("a")!.length).toBeGreaterThan(0);
    expect(b.panes.get("a")).toEqual(b.panes.get("b"));
  });

  it("lässt sich mehr Räume als Fenster ein Fenster teilen", () => {
    const b = buildScenery(plan({ objects: [obj({ floors: 1 })], lights: ["a", "b", "c"].map((id) => room(id)) }));
    expect(b.panes.get("c")!.length).toBeGreaterThan(0);
    expect(b.panes.get("a")).toEqual(b.panes.get("c"));
  });

  it("dreht mit rot: 90 im Uhrzeigersinn: was rechts war, zeigt nach vorn", () => {
    const b = buildScenery(plan({ objects: [obj({ rot: 90 })] }));
    const right = b.objects.get("h")!.localToWorld(new Vector3(1, 0, 0)).sub(worldOf(b.objects.get("h")!));
    expect(right.x).toBeCloseTo(0);
    expect(right.z).toBeCloseTo(1);
  });

  it("stellt ein Objekt über der Grundfläche an dieselbe Stelle, Höhe aus Ebene und Objekt", () => {
    const b = buildScenery(plan({ levels: [{ id: "oben", name: "Oben", z: 5 }], objects: [obj({ x: 20, y: 30, z: 7 })] }));
    expect(worldOf(b.objects.get("h")!).toArray()).toEqual([-130, 12, -45]);
    expect(pickObject(b, above(20, 30))).toBe("h");
    expect(pickObject(b, above(60, 30))).toBeUndefined();
  });

  it("macht aus einer Laternengruppe mit 7 Punkten 7 Leuchten eines Lichts", () => {
    const points = Array.from({ length: 7 }, (_, i) => [i * 10, 0] as [number, number]);
    const b = buildScenery(plan({ objects: [obj({ kind: "lampGroup", x: 20, y: 60, points })], lights: [room("a")] }));
    const lamps = b.panes.get("a")!;
    expect(lamps).toHaveLength(7);
    expect(lamps.map((m) => Math.round(worldOf(m).x + 150))).toEqual([20, 30, 40, 50, 60, 70, 80]);
    expect(pickObject(b, above(50, 60))).toBe("h");
  });

  it("bündelt Bäume und findet trotzdem den angetippten", () => {
    const b = buildScenery(plan({ objects: [obj({ id: "t1", kind: "tree", x: 40, w: 6, d: 6 }), obj({ id: "t2", kind: "tree", x: 80, w: 6, d: 6, points: [[0, 0], [20, 0]] })] }));
    const instanced: InstancedMesh[] = [];
    b.root.traverse((o) => { if (o instanceof InstancedMesh) instanced.push(o); });
    expect(instanced.map((m) => m.count)).toEqual([3, 3]);
    expect(pickObject(b, above(41, 75))).toBe("t1");
    expect(pickObject(b, above(101, 75))).toBe("t2");
    // Beim Schalten zählen nur Objekte mit Licht: der Baum steht nicht im Weg
    expect(pickObject(b, above(41, 75), (id) => id !== "t1")).toBeUndefined();
  });

  it("lässt eine unsichtbare Ebene nicht antippen, eine verdeckte auch nicht", () => {
    const b = buildScenery(plan({ levels: [{ id: "oben", name: "Oben", z: 0 }, { id: "unten", name: "Unten", z: -40 }], objects: [obj({}), obj({ id: "tief", levelId: "unten", x: 60 })] }));
    expect(pickObject(b, above(150, 75))).toBe("h");
    expect(pickObject(b, above(60, 75))).toBeUndefined();
    b.levels.get("oben")!.visible = false;
    expect(pickObject(b, above(150, 75))).toBeUndefined();
    expect(pickObject(b, above(60, 75))).toBe("tief");
  });

  it("gibt mit dispose() jede Geometrie genau einmal frei", () => {
    const b = buildScenery(plan({
      terrain: [{ id: "g", levelId: "oben", points: [[0, 0], [100, 0], [0, 60]], z: 0, height: 7 }],
      tracks: [{ id: "s", levelId: "oben", points: [[20, 100], [150, 120], [280, 100]], closed: true }],
      objects: [obj({}), obj({ id: "k", kind: "church", x: 200 }), obj({ id: "l", kind: "lampGroup", x: 60, points: [[0, 0], [9, 0]] }), obj({ id: "t", kind: "tree", x: 90, w: 6, d: 6 }), obj({ id: "p", kind: "platform", x: 220 }), obj({ id: "w", kind: "street", x: 250 })],
      lights: [room("a"), room("b", { objectId: "k" }), room("c", { objectId: "l" })],
    }));
    const freed = new Map<BufferGeometry, number>();
    b.root.traverse((o) => { const g = (o as Mesh).geometry; if (g && !freed.has(g)) { freed.set(g, 0); g.addEventListener("dispose", () => freed.set(g, freed.get(g)! + 1)); } });
    expect(freed.size).toBeGreaterThan(8);
    b.dispose();
    expect([...freed.values()].every((n) => n === 1)).toBe(true);
  });

  it("verkraftet Gleise und Gelände, die keine Form ergeben, ohne ungültige Punkte", () => {
    const b = buildScenery(plan({
      terrain: [{ id: "g", levelId: "oben", points: [[10, 10], [10, 10], [10, 10]], z: 0, height: 0 }, { id: "g2", levelId: "oben", points: [[10, 10], [50, 10], [50, 50]], z: 9, height: -4 }],
      tracks: [{ id: "a", levelId: "oben", points: [[5, 5], [5, 5]], closed: false }, { id: "b", levelId: "oben", points: [[5, 5], [90, 5]], closed: true }],
    }));
    let numbers = 0;
    b.root.traverse((o) => { const p = (o as Mesh).geometry?.getAttribute("position"); if (p) for (const v of p.array) { numbers++; if (!Number.isFinite(v)) throw new Error(`ungültig in ${o.type}`); } });
    expect(numbers).toBeGreaterThan(0);
  });
});

it("groundPoint rechnet den Strahl auf die Ebene in Plan-Maße um", () => {
  const { ray } = new Raycaster(new Vector3(-100, 50, -50), new Vector3(0, -1, 0));
  expect(groundPoint(ray, { w: 300, d: 150 }, -20)).toEqual([50, 25]);
  // Blick nach oben trifft die Ebene nicht
  expect(groundPoint(new Raycaster(new Vector3(0, 50, 0), new Vector3(0, 1, 0)).ray, { w: 300, d: 150 }, 0)).toBeUndefined();
});

describe("Licht im Fenster", () => {
  const v = (o: Partial<LightView>): LightView => ({ on: true, bri: 80, status: "ok", ...o });
  it("leuchtet bestätigt und als Vorschau ohne Anschluss, nie bei gestörtem Gerät", () => {
    expect(paneLight([v({})])).toEqual({ color: "#ffc46b", bri: 80 });
    expect(paneLight([v({ status: "none", color: "#ff0000" })])).toEqual({ color: "#ff0000", bri: 80 });
    for (const status of ["offline", "error", "conflict"] as const) for (const on of [true, false]) expect(paneLight([v({ status, on })])).toBe("lost");
    expect(paneLight([v({ on: false })])).toBe("off");
    expect(paneLight([])).toBe("off");
  });
  it("leuchtet geteilt, sobald einer der Räume leuchtet", () => {
    expect(paneLight([v({ on: false }), v({ status: "offline" }), v({ bri: 30 })])).toEqual({ color: "#ffc46b", bri: 30 });
    expect(paneLight([v({ on: false }), v({ status: "offline" })])).toBe("lost");
  });
});

it("Tageslicht: 5:30 bis 7:30 heller, 17:30 bis 20:30 dunkler", () => {
  const at = (h: number, m = 0) => daylightAt(h * 60 + m);
  expect([at(3), at(5, 30), at(6, 30), at(7, 30), at(12), at(17, 30), at(19), at(20, 30), at(23)]).toEqual([0, 0, 0.5, 1, 1, 1, 0.5, 0, 0]);
});
