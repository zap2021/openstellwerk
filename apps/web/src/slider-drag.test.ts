import { expect, it } from "vitest";
import { dragStarts, dragValue } from "./slider-drag";

it("Ziehen ändert den Wert um den Weg des Fingers, nicht auf die berührte Stelle", () => {
  expect(dragValue(45, 0, 400, 0, 126)).toBe(45);
  expect(dragValue(45, 100, 400, 0, 126)).toBe(76.5);
  expect(dragValue(45, -400, 400, 0, 126)).toBe(0);
  expect(dragValue(45, 4000, 400, 0, 126)).toBe(126);
  expect(dragValue(45, 10, 0, 0, 126)).toBe(45);
});

it("erst eine deutlich waagerechte Bewegung ist Ziehen; Tippen und Rollen sind es nicht", () => {
  expect(dragStarts(0, 0)).toBe(false);
  expect(dragStarts(4, 0)).toBe(false);
  expect(dragStarts(3, -60)).toBe(false);
  expect(dragStarts(10, 12)).toBe(false);
  expect(dragStarts(-9, 2)).toBe(true);
});
