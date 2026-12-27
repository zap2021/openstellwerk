import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanCvList, cleanCvValues, CvProfileStore, writePlan } from "./cv-profiles.js";
import { JsonFile } from "./json-file.js";

const file = () => path.join(mkdtempSync(path.join(tmpdir(), "cv-")), "cv-profiles.json");

describe("CV-Liste", () => {
  it("sortiert und entfernt Doppelte", () => expect(cleanCvList([3, 1, 3])).toEqual([1, 3]));
  it("lehnt Unbrauchbares ab", () => {
    expect(() => cleanCvList([300])).toThrow("CV 257 bis 512");
    for (const bad of [[], [0], [1025], [1.5], "3", undefined]) expect(() => cleanCvList(bad)).toThrow();
    expect(() => cleanCvList(Array.from({ length: 301 }, (_, i) => i + 513))).toThrow("300");
  });
  it("prüft Werte", () => {
    expect(cleanCvValues({ 3: 20 })).toEqual({ 3: 20 });
    for (const bad of [{ 3: 256 }, { 3: -1 }, { 3: "5" }, { 300: 1 }, {}, [1], null]) expect(() => cleanCvValues(bad)).toThrow();
  });
});

describe("Schreibplan", () => {
  const saved = { 1: 3, 3: 20, 4: 15, 8: 145, 17: 192, 29: 14 };
  const now = { 1: 4, 3: 5, 4: 15, 8: 151, 17: 193, 29: 6 };
  const all = [1, 3, 4, 8, 17, 29];
  it("schreibt nur Abweichungen und nie die Adresse von selbst", () => {
    expect(writePlan(saved, now, all, false)).toEqual([{ cv: 3, value: 20 }]);
  });
  it("schreibt die Adresse auf Wunsch zuletzt, CV 29 ganz am Ende", () => {
    expect(writePlan(saved, now, all, true).map((w) => w.cv)).toEqual([3, 1, 17, 29]);
  });
  it("stellt CV 19 und 29 nach einer neuen Adresse wieder her, abgewählte mit dem Wert aus dem Decoder", () => {
    expect(writePlan({ 1: 24, 19: 0, 29: 14 }, { 1: 3, 19: 0, 29: 6 }, [1], true)).toEqual([{ cv: 1, value: 24 }, { cv: 19, value: 0 }, { cv: 29, value: 6 }]);
    expect(writePlan({ 1: 24, 29: 14 }, { 1: 3, 19: 0, 29: 6 }, [1, 29], true).at(-1)).toEqual({ cv: 29, value: 14 });
  });
  it("schreibt weder Reset, Sperre noch Seitenwahl", () => {
    const s = { 7: 1, 8: 1, 15: 1, 16: 1, 31: 1, 32: 1 }, n = { 7: 2, 8: 2, 15: 2, 16: 2, 31: 2, 32: 2 };
    expect(writePlan(s, n, [7, 8, 15, 16, 31, 32], true)).toEqual([]);
  });
  it("schreibt nichts, was nicht gesichert oder nicht gelesen ist", () => {
    expect(writePlan({ 3: 20 }, { 4: 1 }, [3, 4], false)).toEqual([]);
  });
});

describe("CV-Speicher", () => {
  it("übersteht einen Neustart und ergänzt einen Teilbereich", () => {
    const f = file();
    const a = new CvProfileStore(f);
    a.save(24, { 3: 20, 4: 15 });
    a.save(24, { 4: 16, 33: 1 });
    JsonFile.flushPending();
    const b = new CvProfileStore(f);
    expect(b.get(24)!.values).toEqual({ 3: 20, 4: 16, 33: 1 });
    expect(b.remove(24)).toBe(true);
    expect(b.get(24)).toBeUndefined();
  });
  it("lehnt ungültige Stände ab", () => {
    expect(() => CvProfileStore.parseAll({ "3": { values: { "3": 256 }, savedAt: 1 } })).toThrow();
    expect(() => CvProfileStore.parseAll({ "0": { values: { "3": 1 }, savedAt: 1 } })).toThrow();
  });
  it("überschreibt eine beschädigte Datei nicht stillschweigend", () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ "3": { values: { "3": 999 } } }));
    expect(new CvProfileStore(f).all()).toEqual({});
    expect(JsonFile.damagedFiles.has(path.basename(f))).toBe(true);
    expect(readFileSync(f, "utf8")).toContain("999");
  });
});
