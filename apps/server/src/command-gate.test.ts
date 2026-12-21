import { describe, expect, it } from "vitest";
import { CommandGate, movesSomething, parseStamp } from "./command-gate.js";

describe("CommandGate", () => {
  const stamp = (g: CommandGate, seq: number, at: number, client = "a") => parseStamp(`${client}.${seq}.${g.epoch}.${at}`)!;
  it("liest die Kopfzeile und verwirft Unsinn", () => {
    expect(parseStamp("a1.7.ff.1234")).toEqual({ client: "a1", seq: 7, epoch: "ff", at: 1234 });
    for (const bad of [undefined, "", "a.b.c.d", "a.1.x", "a.1.x.2.3", ["a.1.x.2"]]) expect(parseStamp(bad)).toBeUndefined();
  });
  it("erkennt verspätete Befehle und solche von vor einem Neustart", () => {
    let t = 10_000;
    const g = new CommandGate(3000, () => t);
    expect(g.late(stamp(g, 1, 9_000))).toBe(false);
    t = 12_001;
    expect(g.late(stamp(g, 1, 9_000))).toBe(true);
    expect(g.late(parseStamp("a.1.anderer-lauf.12000")!)).toBe(true);
  });
  it("lässt je Seite und Lok nur neuere Befehle zu", () => {
    const g = new CommandGate();
    expect(g.overtaken(stamp(g, 5, 0), 3)).toBe(false); // Stopp
    expect(g.overtaken(stamp(g, 4, 0), 3)).toBe(true); // +10, früher gedrückt
    expect(g.overtaken(stamp(g, 4, 0), 8)).toBe(false); // andere Lok
    expect(g.overtaken(stamp(g, 1, 0, "b"), 3)).toBe(false); // anderes Gerät
    expect(g.overtaken(stamp(g, 6, 0), 3)).toBe(false);
  });
});

describe("movesSomething", () => {
  it("hält Stopp, Nothalt und Ausschalten nie auf", () => {
    expect(movesSomething("POST", "/api/loco/:addr/drive", { speed: 40 })).toBe(true);
    expect(movesSomething("POST", "/api/power", { on: true })).toBe(true);
    expect(movesSomething("POST", "/api/journeys", {})).toBe(true);
    for (const [r, b] of [["/api/loco/:addr/drive", { speed: 0 }], ["/api/power", { on: false }], ["/api/estop", undefined], ["/api/loco/:addr/stop", {}], ["/api/loco/:addr/estop", undefined], ["/api/journeys/:id/cancel", undefined], ["/api/interlocking/:id/release", {}]] as const) {
      expect(movesSomething("POST", r, b), r).toBe(false);
    }
  });
});
