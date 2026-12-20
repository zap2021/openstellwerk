import { describe, expect, it } from "vitest";
import { bytes, duration, level } from "./system-status";

describe("Systemstatus-Anzeige", () => {
  it("formatiert Byte wie ein Mensch", () => {
    expect(bytes(512 * 1024 ** 2)).toBe("512 MiB");
    expect(bytes(7.6 * 1024 ** 3)).toBe("7,6 GiB");
    expect(bytes(32e9, 1000)).toBe("32 GB");
    expect(bytes(500)).toBe("500 Byte");
  });
  it("formatiert Laufzeiten", () => {
    expect(duration(20)).toBe("unter 1 Min.");
    expect(duration(40 * 60)).toBe("40 Min.");
    expect(duration(3 * 3600 + 5 * 60)).toBe("3 Std. 5 Min.");
    expect(duration(2 * 86400 + 4 * 3600)).toBe("2 Tg. 4 Std.");
  });
  it("stuft die Auslastung in Stufen ein", () => {
    expect([0, 69.9, 70, 89.9, 90, 100].map(level)).toEqual(["ok", "ok", "warn", "warn", "crit", "crit"]);
  });
});
