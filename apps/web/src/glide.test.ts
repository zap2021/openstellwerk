import { describe, expect, it } from "vitest";
import { Glide } from "./glide";

describe("weiche Anzeige", () => {
  it("gleitet bei einem einzelnen Sprung ohne Überschwingen zum Ziel und steht dann", () => {
    const g = new Glide(0);
    g.aim(80, 1000);
    const seen = [0, 50, 100, 200, 259].map((t) => g.at(1000 + t));
    expect(seen[0]).toBe(0);
    for (let i = 1; i < seen.length; i++) { expect(seen[i]).toBeGreaterThan(seen[i - 1]); expect(seen[i]).toBeLessThan(80); }
    expect(g.at(1260)).toBe(80);
    expect(g.done(1260)).toBe(true);
  });

  it("läuft über die Schritte einer Rampe gleichmäßig weiter, ohne Halt und ohne Sprung", () => {
    const g = new Glide(10);
    const pos: number[] = [];
    for (let i = 1; i <= 12; i++) {
      g.aim(10 + 2 * i, i * 250);
      for (let t = 0; t < 250; t += 10) pos.push(g.at(i * 250 + t));
    }
    const steps = pos.slice(75).map((p, i) => p - pos[74 + i]);
    // 2 Stufen je 250 ms sind 0,08 je 10 ms
    for (const s of steps) { expect(s).toBeGreaterThan(0.05); expect(s).toBeLessThan(0.11); }
  });

  it("zeigt einen Halt auch nach langsamen Schritten zügig", () => {
    const g = new Glide(3);
    g.aim(4, 1000);
    g.aim(5, 2200);
    g.aim(0, 3400);
    expect(g.at(3660)).toBe(0);
  });

  it("setzt ohne Bewegung", () => {
    const g = new Glide(0);
    g.aim(50, 0);
    g.set(20);
    expect(g.at(1)).toBe(20);
    expect(g.done(1)).toBe(true);
  });
});
