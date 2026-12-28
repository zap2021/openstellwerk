import { expect, it } from "vitest";
import { crosses, outlineFault, type ZonePoint } from "./zone-shape.js";

it("outlineFault nennt die Art des Fehlers", () => {
  const p = (...points: ZonePoint[]) => outlineFault(points);
  expect(p([0.1, 0.1], [0.9, 0.1], [0.9, 0.9])).toBeUndefined();
  expect(p([0.1, 0.1], [0.9, 0.1], [0.9, 0.1], [0.5, 0.5])).toEqual({ kind: "same", at: 1 });
  expect(p([0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9])).toEqual({ kind: "crosses" });
  expect(crosses([[0, 0], [1, 1]])).toBe(false);
});
