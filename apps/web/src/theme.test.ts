import { afterEach, describe, expect, it, vi } from "vitest";
import { saveGlass, storedGlass } from "./theme";

const browser = (start: Record<string, string> = {}) => {
  const data = new Map(Object.entries(start));
  const dataset: Record<string, string> = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  vi.stubGlobal("document", { documentElement: { dataset } });
  return dataset;
};

describe("Glasdesign", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ist ohne eigene Wahl eingeschaltet", () => {
    browser();
    expect(storedGlass()).toBe(true);
  });

  it("merkt sich das Ausschalten und das erneute Einschalten", () => {
    const dataset = browser();
    saveGlass(false);
    expect(storedGlass()).toBe(false);
    expect("glass" in dataset).toBe(false);
    saveGlass(true);
    expect(storedGlass()).toBe(true);
    expect("glass" in dataset).toBe(true);
  });

  it("ist auch bei gesperrtem Speicher eingeschaltet", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("gesperrt"); } });
    expect(storedGlass()).toBe(true);
  });
});
