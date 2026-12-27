import { describe, expect, it } from "vitest";
import { cvRows, parseCvRanges } from "./cv-values";

describe("CV-Werte", () => {
  it("versteht Bereiche und Einzelwerte", () => {
    expect(parseCvRanges("33-36, 112")).toEqual([33, 34, 35, 36, 112]);
    expect(parseCvRanges(" 5 3;3 ")).toEqual([3, 5]);
    expect(parseCvRanges("")).toEqual([]);
  });
  it("lehnt Unsinn und die Seiten-CVs ab", () => {
    for (const bad of ["40-33", "250-260", "0", "1025", "abc", "3-"]) expect(parseCvRanges(bad), bad).toBeUndefined();
  });
  it("vergleicht gesichert und gelesen", () => {
    expect(cvRows({ 3: 20, 4: 15 }, { 3: 5, 5: 200 })).toMatchObject([
      { cv: 3, name: "Anfahrverzögerung", saved: 20, read: 5, differs: true }, { cv: 4, saved: 15, differs: false }, { cv: 5, read: 200, differs: false },
    ]);
  });
  it("kennt Adresse und unveränderliche CVs", () => {
    expect(cvRows({ 1: 3, 3: 1, 8: 145 }, {}).map((r) => r.kind)).toEqual(["address", "plain", "fixed"]);
  });
});
