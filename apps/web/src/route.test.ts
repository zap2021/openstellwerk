import { describe, expect, it } from "vitest";
import { operatePages } from "./App";
import type { StationState } from "./api";
import { parseRoute, routeHash } from "./route";

describe("route", () => {
  it("reads the area and page from the hash", () => {
    expect(parseRoute("")).toEqual({ area: "operate" });
    expect(parseRoute("#/")).toEqual({ area: "operate" });
    expect(parseRoute("#/irgendwas")).toEqual({ area: "operate" });
    expect(parseRoute("#/verwaltung")).toEqual({ area: "admin" });
    expect(parseRoute("#/verwaltung/cv")).toEqual({ area: "admin", page: "cv" });
    expect(parseRoute("#/anzeige")).toEqual({ area: "display" });
  });
  it("round-trips", () => {
    for (const h of ["#/", "#/verwaltung", "#/verwaltung/backup", "#/anzeige"]) expect(routeHash(parseRoute(h))).toBe(h);
  });
  it("knows the profile page", () => {
    expect(parseRoute("#/profil")).toEqual({ area: "profile" });
    expect(routeHash({ area: "profile" })).toBe("#/profil");
  });
  it("keeps each operating register in its own URL and falls back for unknown pages", () => {
    for (const page of ["drive", "layout", "split", "timetable", "turnouts", "signals", "light"] as const) {
      expect(parseRoute(`#/bedienen/${page}`)).toEqual({ area: "operate", page });
      expect(routeHash({ area: "operate", page })).toBe(`#/bedienen/${page}`);
    }
    expect(parseRoute("#/bedienen/unbekannt")).toEqual({ area: "operate" });
    expect(routeHash({ area: "operate" })).toBe("#/");
  });
});

describe("Register", () => {
  const pages = (o: { connected: boolean; kind?: "z21" | "booster" | "decoder"; tiles?: number }) => operatePages({
    connected: o.connected,
    hw: o.kind && { hwName: "", fwVersion: "", hwType: 0, kind: o.kind },
    layout: { tiles: Array.from({ length: o.tiles ?? 0 }, () => ({})) },
  } as unknown as StationState).map(([id]) => id);

  it("bietet Licht auch ohne Zentrale und am Booster an", () => {
    expect(pages({ connected: false })).toEqual(["light"]);
    expect(pages({ connected: true, kind: "booster" })).toEqual(["light"]);
  });
  it("stellt Licht ans Ende", () => {
    expect(pages({ connected: true, kind: "decoder" })).toEqual(["signals", "light"]);
    expect(pages({ connected: true, kind: "z21" })).toEqual(["drive", "layout", "timetable", "turnouts", "signals", "light"]);
    expect(pages({ connected: true, kind: "z21", tiles: 1 }).at(-1)).toBe("light");
  });
});
