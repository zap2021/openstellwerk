import { expect, it } from "vitest";
import { zoomStep } from "./zoom-bar";

it("zoomStep springt zur nächsten Stufe, auch von einem Wert dazwischen, und endet am Rand", () => {
  const steps = [1, 1.5, 2, 4];
  expect(zoomStep(steps, 1, 1)).toBe(1.5);
  expect(zoomStep(steps, 1.7, 1)).toBe(2);
  expect(zoomStep(steps, 1.7, -1)).toBe(1.5);
  expect(zoomStep(steps, 1.49, 1)).toBe(2); // gerundet schon auf 150 %
  expect(zoomStep(steps, 4, 1)).toBeUndefined();
  expect(zoomStep(steps, 1, -1)).toBeUndefined();
});
