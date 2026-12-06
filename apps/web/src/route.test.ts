import { describe, expect, it } from "vitest";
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
    for (const page of ["drive", "layout", "split", "timetable", "turnouts", "signals"] as const) {
      expect(parseRoute(`#/bedienen/${page}`)).toEqual({ area: "operate", page });
      expect(routeHash({ area: "operate", page })).toBe(`#/bedienen/${page}`);
    }
    expect(parseRoute("#/bedienen/unbekannt")).toEqual({ area: "operate" });
    expect(routeHash({ area: "operate" })).toBe("#/");
  });
});
