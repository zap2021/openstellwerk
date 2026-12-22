import { describe, expect, it } from "vitest";
import { outputKey, roomSlots } from "./index.js";

describe("roomSlots", () => {
  it("verteilt von unten, zwei je Etage", () => expect(roomSlots(2, [{}, {}, {}, {}])).toEqual([{ floor: 0, part: "left" }, { floor: 0, part: "right" }, { floor: 1, part: "left" }, { floor: 1, part: "right" }]));
  it("gibt einem übrigen Raum die ganze Etage", () => expect(roomSlots(2, [{}, {}, {}])[2]).toEqual({ floor: 1, part: "all" }));
  it("lässt festgelegte Räume stehen und füllt die Lücken", () => expect(roomSlots(2, [{}, { floor: 0, part: "left" }])).toEqual([{ floor: 0, part: "right" }, { floor: 0, part: "left" }]));
  it("teilt bei zu vielen Räumen Fenster, statt Räume zu verlieren", () => expect(roomSlots(1, [{}, {}, {}])[2]).toEqual({ floor: 0, part: "left" }));
  it("gibt einem einzigen Raum die ganze unterste Etage", () => expect(roomSlots(3, [{}])).toEqual([{ floor: 0, part: "all" }]));
  it("behandelt eine festgelegte Etage ohne Teil als ganze Etage", () => expect(roomSlots(2, [{ floor: 0 }, {}])).toEqual([{ floor: 0, part: "all" }, { floor: 1, part: "all" }]));
});

describe("outputKey", () => {
  it("benennt Z21-Ausgänge und lässt WLED offen", () => {
    expect(outputKey({ type: "turnout", address: 41 })).toBe("turnout:41");
    expect(outputKey({ type: "ext", address: 7, on: 1, off: 0 })).toBe("ext:7");
    expect(outputKey({ type: "wled", deviceId: "d", leds: [[0, 1]] })).toBeUndefined();
  });
});
