import { describe, expect, it } from "vitest";
import { ZoneStore } from "../../server/src/zones.js";
import { crosses, fitRect, hitPoint, insertAfter, mouseReleased, pinchPhase, reveal, scrollFor, shapeProblem, toRelative, zoneLabel, type P } from "./zone-shape";

const rect = { left: 100, top: 50, width: 400, height: 200 };

describe("toRelative", () => {
  it("rechnet Bildschirm in Anteile des Bildes um", () => {
    expect(toRelative({ x: 100, y: 50 }, rect)).toEqual([0, 0]);
    expect(toRelative({ x: 300, y: 100 }, rect)).toEqual([0.5, 0.25]);
  });
  it("begrenzt Punkte außerhalb auf 0 bis 1 und rundet wie der Server auf vier Stellen", () => {
    expect(toRelative({ x: -20, y: 900 }, rect)).toEqual([0, 1]);
    expect(toRelative({ x: 100 + 400 / 3, y: 50 }, rect)).toEqual([0.3333, 0]);
  });
  it("lässt den Rand neben dem Bild außen vor (object-fit: contain)", () => {
    // Bild 4:3 in einem Kasten 2:1: links und rechts bleibt je 66,7 px frei
    const picture = fitRect(rect, { width: 800, height: 600 });
    expect(picture.width).toBeCloseTo(266.667, 2);
    expect(picture.left).toBeCloseTo(166.667, 2);
    expect(toRelative({ x: 300, y: 150 }, picture)).toEqual([0.5, 0.5]);
    expect(toRelative({ x: 110, y: 150 }, picture)).toEqual([0, 0.5]);
    // Breites Bild: Rand oben und unten
    expect(fitRect(rect, { width: 400, height: 100 })).toEqual({ left: 100, top: 100, width: 400, height: 100 });
  });
});

describe("hitPoint", () => {
  const points: P[] = [[10, 10], [30, 10], [100, 100]];
  it("nimmt den nächsten Punkt im Umkreis", () => {
    expect(hitPoint(points, [22, 10], 22)).toBe(1);
    expect(hitPoint(points, [100, 78], 22)).toBe(2);
  });
  it("trifft sonst nichts", () => {
    expect(hitPoint(points, [60, 60], 22)).toBeUndefined();
    expect(hitPoint([], [0, 0], 22)).toBeUndefined();
  });
});

describe("crosses", () => {
  it("erkennt die Schleife, nicht aber Vielecke mit Einbuchtung", () => {
    expect(crosses([[0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]])).toBe(true);
    expect(crosses([[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]])).toBe(false);
    expect(crosses([[0.1, 0.1], [0.5, 0.4], [0.9, 0.1], [0.5, 0.9]])).toBe(false);
  });
  it("zählt Berühren und Zurücklaufen mit", () => {
    expect(crosses([[0, 0], [1, 0], [1, 1], [0.5, 0], [0, 1]])).toBe(true);
    expect(crosses([[0, 0], [0.8, 0], [0.4, 0], [0.4, 0.5]])).toBe(true);
  });
  it("bleibt bei weniger als drei Ecken still", () => {
    expect(crosses([[0, 0], [1, 1]])).toBe(false);
  });
});

it("shapeProblem lässt genau das zu, was der Server annimmt", () => {
  let seed = 7, bad = 0;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 4000; i++) {
    // Grobes Raster, damit auch Berühren, gleiche Ecken und Flächen ohne Inhalt vorkommen
    const polygon = Array.from({ length: 1 + next(7) }, (): P => [next(6) / 5, next(6) / 5]);
    let server = true;
    try { ZoneStore.parse([{ id: "z", name: "Z", cameraId: "k", mode: "occupancy", polygon }]); } catch { server = false; }
    expect(shapeProblem(polygon) === undefined, JSON.stringify(polygon)).toBe(server);
    if (!server) bad++;
  }
  expect(bad).toBeGreaterThan(200);
  expect(bad).toBeLessThan(3800);
  expect(shapeProblem(Array.from({ length: 21 }, (_, i): P => [i / 21, (i / 21) ** 2]))).toContain("20");
});

it("insertAfter setzt die neue Ecke hinter die gewählte, sonst ans Ende", () => {
  const points: P[] = [[0, 0], [1, 0], [1, 1]];
  expect(insertAfter(points, 0, [0.5, 0.1])).toEqual({ points: [[0, 0], [0.5, 0.1], [1, 0], [1, 1]], at: 1 });
  expect(insertAfter(points, undefined, [0, 1])).toEqual({ points: [...points, [0, 1]], at: 3 });
  expect(insertAfter([], undefined, [0, 1])).toEqual({ points: [[0, 1]], at: 0 });
});

describe("Zoom", () => {
  it("toRelative bleibt richtig, wenn das vergrößerte Bild verschoben ist", () => {
    // Bild 400 x 200 auf 800 %, um 1200 und 640 gerollt
    expect(toRelative({ x: 300, y: 210 }, { left: 100 - 1200, top: 50 - 640, width: 3200, height: 1600 })).toEqual([0.4375, 0.5]);
  });
  it("scrollFor hält die Stelle des Bildes unter dem Finger fest", () => {
    expect(scrollFor(0.5, 3200, 400, 100)).toBe(1500);
    // Bild schmaler als der Rahmen: Es steht in der Mitte, zu rollen gibt es nichts
    expect(scrollFor(0.5, 200, 400, 200)).toBe(0);
  });
  it("reveal rollt nur so weit wie nötig", () => {
    expect(reveal(200, 0, 400, 30)).toBe(0);
    expect(reveal(390, 0, 400, 30)).toBe(20);
    expect(reveal(100, 300, 400, 30)).toBe(70);
  });
  it("zoneLabel kürzt nach Platz", () => {
    expect(zoneLabel("Gleis 1", "frei", 200, 20)).toBe("Gleis 1: frei");
    expect(zoneLabel("Gleis 1", "frei", 60, 20)).toBe("frei");
    expect(zoneLabel("Gleis 1", "frei", 200, 9)).toBe("");
    expect(zoneLabel("Gleis 1", "unbekannt", 30, 20)).toBe("");
  });
});

describe("Gesten", () => {
  it("mouseReleased: nur die Maus ohne Taste", () => {
    expect(mouseReleased({ pointerType: "mouse", buttons: 0 })).toBe(true);
    expect(mouseReleased({ pointerType: "mouse", buttons: 1 })).toBe(false);
    expect(mouseReleased({ pointerType: "touch", buttons: 0 })).toBe(false);
  });
  it("pinchPhase: mit zwei Fingern neu ansetzen, mit weniger enden, mit mehr stillhalten", () => {
    expect(pinchPhase(1, 2)).toBe("start");
    expect(pinchPhase(3, 2)).toBe("start");
    expect(pinchPhase(2, 3)).toBe("keep");
    expect(pinchPhase(3, 4)).toBe("keep");
    expect(pinchPhase(2, 1)).toBe("end");
    expect(pinchPhase(1, 0)).toBe("end");
  });
});
