import { expect, it } from "vitest";
import type { LayoutLiveState, Tile } from "@openstellwerk/protocol";
import { cameraSilent } from "./layout";

it("ein Kamerafeld ohne Meldung sieht nicht aus wie frei", () => {
  const tile = (feedback?: Tile["feedback"]) => ({ id: "t", x: 0, y: 0, kind: "straight", rot: 0, feedback }) as Tile;
  const live = (z?: object) => ({ turnouts: {}, extAccessories: {}, rmbus: [], loconetDetectors: [], canDetectors: [], cameraZones: z ? [{ id: "z", mode: "occupancy", locos: [], ...z }] : [] }) as LayoutLiveState;
  const cam = tile({ bus: "camera", zone: "z" });
  expect([live(), live({}), live({ occupied: true }), live({ occupied: false }), live({ mode: "identity" })].map((l) => cameraSilent(cam, l))).toEqual([true, true, false, false, false]);
  expect([tile(), tile({ bus: "rbus", module: 1, input: 1 })].map((t) => cameraSilent(t, live()))).toEqual([false, false]);
});
