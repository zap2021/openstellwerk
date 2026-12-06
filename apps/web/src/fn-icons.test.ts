import { describe, expect, it } from "vitest";
import { LOCO_PRESETS } from "./loco-presets";
import { FN_ICON_IDS, fnIconFor, guessFnIcon, isFnIcon } from "./fn-icons";

describe("Funktionssymbole", () => {
  it("schlägt für jeden Funktionsnamen der Vorlagen ein Symbol vor", () => {
    const names = new Set(LOCO_PRESETS.flatMap((p) => Object.values(p.functions)));
    const without = [...names].filter((n) => !guessFnIcon(n));
    expect(without).toEqual([]);
  });
  it("trifft die wichtigen Fälle", () => {
    expect(guessFnIcon("Licht")).toBe("headlight");
    expect(guessFnIcon("Spitzenlicht")).toBe("headlight");
    expect(guessFnIcon("Führerstandslicht")).toBe("bulb");
    expect(guessFnIcon("Horn hoch")).toBe("horn");
    expect(guessFnIcon("Schaffnerpfiff")).toBe("whistle");
    expect(guessFnIcon("Bremswiderstandslüfter")).toBe("fan");
    expect(guessFnIcon("Handbremse")).toBe("handbrake");
    expect(guessFnIcon("Wasserpumpe")).toBe("pump");
    expect(guessFnIcon("Zugbel. Lok zieht")).toBe("pull");
    expect(guessFnIcon("Rangierpfiff")).toBe("whistle");
    expect(guessFnIcon("Rangierlicht + -gang")).toBe("shunt");
  });
  it("gibt für unbekannte oder leere Namen keinen Vorschlag", () => {
    expect(guessFnIcon("")).toBeUndefined();
    expect(guessFnIcon(undefined)).toBeUndefined();
    expect(guessFnIcon("Xyzzy")).toBeUndefined();
  });
  it("eigene Wahl hat Vorrang, none schaltet aus, Unbekanntes fällt auf den Vorschlag zurück", () => {
    expect(fnIconFor("bell", "Licht")).toBe("bell");
    expect(fnIconFor("none", "Licht")).toBeUndefined();
    expect(fnIconFor("gibtsnicht", "Licht")).toBe("headlight");
    expect(fnIconFor(undefined, "Licht")).toBe("headlight");
  });
  it("kennt seine Symbole", () => {
    expect(FN_ICON_IDS.length).toBeGreaterThan(30);
    expect(isFnIcon("horn")).toBe(true);
    expect(isFnIcon("nope")).toBe(false);
  });
});
