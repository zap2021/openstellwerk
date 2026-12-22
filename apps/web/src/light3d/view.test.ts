import { describe, expect, it } from "vitest";
import { shiftInto, topTurn } from "./view";

describe("topTurn", () => {
  const phones = [[375, 667, 311, 377, 276], [360, 640, 296, 350, 262], [390, 745, 326, 455, 318]] as const;
  it("bleibt beim Öffnen und Schließen der Tafel, wie es ist, auch wenn die Bühne dabei breiter als hoch wird", () => {
    for (const [w, h, stageW, closed, open] of phones) {
      const first = topTurn(undefined, { w, h }, { w: stageW, h: closed });
      expect(first.tall).toBe(true);
      const opened = topTurn(first, { w, h }, { w: stageW, h: open });
      expect(opened).toBe(first);
      expect(topTurn(opened, { w, h }, { w: stageW, h: closed })).toBe(first);
    }
  });
  it("steht hochkant, auch wenn die Ansicht erst bei offener Tafel gewählt oder das Gerät dabei zurückgedreht wird", () => {
    expect(topTurn(undefined, { w: 375, h: 667 }, { w: 311, h: 276 }).tall).toBe(true);
    const across = topTurn(undefined, { w: 667, h: 375 }, { w: 603, h: 320 });
    expect(across.tall).toBe(false);
    expect(topTurn(across, { w: 375, h: 667 }, { w: 311, h: 276 }).tall).toBe(true);
  });
  it("dreht sich mit dem Gerät und nutzt eine hohe Bühne im breiten Fenster", () => {
    const first = topTurn(undefined, { w: 375, h: 667 }, { w: 311, h: 377 });
    expect(topTurn(first, { w: 667, h: 375 }, { w: 603, h: 320 }).tall).toBe(false);
    expect(topTurn(undefined, { w: 1180, h: 1100 }, { w: 600, h: 810 }).tall).toBe(true);
  });
});

it("shiftInto schiebt nur so weit wie nötig, zu Großes nur, bis es das Bild füllt", () => {
  expect(shiftInto(50, 90, 300)).toBe(0);
  expect(shiftInto(-20, 30, 300)).toBe(28);
  expect(shiftInto(280, 340, 300)).toBe(-48);
  expect(shiftInto(100, 500, 300)).toBe(-92);
  expect(shiftInto(-300, 100, 300)).toBe(192);
  expect(shiftInto(-100, 400, 300)).toBe(0);
});
