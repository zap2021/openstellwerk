import { expect, it } from "vitest";
import type { Layout } from "@openstellwerk/protocol/layout";
import type { StationState, VisionSource } from "./api";
import { ADMIN_GROUPS, adminPages } from "./admin";
import { cameraNote, detectors, fieldsOf, locoNames, sameZone, staleNote, zoneChoices, zonesKey, zoneWord, type Zone } from "./zones";

const source = (over: Partial<VisionSource> = {}): VisionSource => ({ name: "decke", online: true, cameras: [{ id: "k1", ok: true, ageMs: 100 }], ...over });

it("„Kamerazonen“ steht unter „Anlage“ und geht immer, auch ohne Zentrale", () => {
  const state = (connected: boolean, kind?: string) => ({ connected, hw: kind && { kind } }) as unknown as StationState;
  for (const s of [undefined, state(false), state(true, "booster"), state(true, "z21")]) expect(adminPages(s)).toContain("zones");
  expect(ADMIN_GROUPS.find((g) => g.title === "Anlage")?.pages).toContainEqual(["zones", "Kamerazonen"]);
});

it("zoneWord: ohne Meldung unbekannt, nie frei", () => {
  expect(zoneWord({ occupied: true })).toBe("belegt");
  expect(zoneWord({ occupied: false })).toBe("frei");
  expect(zoneWord({})).toBe("unbekannt");
  expect(zoneWord(undefined)).toBe("unbekannt");
});

it("cameraNote sagt, warum von einer Kamera nichts kommt", () => {
  expect(cameraNote("k1", undefined)).toContain("Noch keine Kamera-Software");
  expect(cameraNote("k1", [source()])).toBeUndefined();
  expect(cameraNote("k2", [source()])).toContain("Keine Kamera-Software wertet");
  expect(cameraNote("k1", [source({ online: false })])).toContain("„decke“ meldet nichts");
  expect(cameraNote("k1", [source({ cameras: [{ id: "k1", ok: false, reason: "Bild zu alt", ageMs: 0 }] })])).toContain("Bild zu alt");
  expect(cameraNote("k1", [source({ problem: "Unbekannte Sitzung" })])).toContain("Unbekannte Sitzung");
  // Eine andere Quelle hat die Kamera übernommen: Es zählt die, die etwas sieht.
  expect(cameraNote("k1", [source({ online: false }), source({ name: "neu" })])).toBeUndefined();
});

const layout = {
  cols: 9, rows: 9, routes: [],
  tiles: [
    { id: "a", x: 0, y: 0, kind: "straight", rot: 0, label: "Gleis 1", feedback: { bus: "camera", zone: "lok" } },
    { id: "b", x: 2, y: 4, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "lok" } },
    { id: "c", x: 3, y: 4, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "belegt" } },
    { id: "d", x: 4, y: 4, kind: "straight", rot: 0 },
  ],
} as Layout;
const live = { cameraZones: [{ id: "lok", mode: "identity", locos: [] }, { id: "belegt", mode: "occupancy", locos: [] }] } as unknown as StationState;

it("detectors zählt „Nur Lok erkennen“ nicht als Melder", () => {
  expect(detectors(layout, { tileIds: ["d"] }, live)).toBe("none");
  expect(detectors(layout, { tileIds: ["a", "b", "d"] }, live)).toBe("identity");
  expect(detectors(layout, { tileIds: ["a", "c"] }, live)).toBe("some");
  // Unbekannte Zone: Der Server wertet sie als Melder ohne Meldung
  expect(detectors(layout, { tileIds: ["a"] }, {} as StationState)).toBe("some");
});

it("fieldsOf nennt die Felder einer Zone wie der Server", () => {
  expect(fieldsOf(layout, "lok")).toEqual(["„Gleis 1“", "Spalte 3, Zeile 5"]);
  expect(fieldsOf(layout, "lok", "a")).toEqual(["Spalte 3, Zeile 5"]);
  expect(fieldsOf(undefined, "lok")).toEqual([]);
});

it("zoneChoices nennt die Kamera nur, wenn es mehrere sind", () => {
  const zone = (id: string, cameraId: string): Zone => ({ id, name: `Gleis ${id}`, cameraId, mode: "occupancy", polygon: [] });
  const cameras = [{ id: "k1", name: "Decke" }, { id: "k2", name: "Wand" }];
  expect(zoneChoices([zone("1", "k1"), zone("2", "k1")], cameras).map((z) => z.label)).toEqual(["Gleis 1", "Gleis 2"]);
  expect(zoneChoices([zone("1", "k1"), zone("2", "k2")], undefined).map((z) => z.label)).toEqual(["Gleis 1", "Gleis 2"]); // Kameras noch nicht geladen
  expect(zoneChoices([zone("1", "k1"), zone("2", "k2")], cameras).map((z) => z.label)).toEqual(["Gleis 1 (Decke)", "Gleis 2 (Wand)"]);
});

it("locoNames: Name mit Adresse, sonst „Lok 7“", () => {
  const garage = [{ address: 23, name: "BR 218" }] as StationState["garage"];
  expect(locoNames([{ address: 23 }, { address: 7 }], garage)).toBe("BR 218 (23), Lok 7");
  expect(locoNames([], garage)).toBe("");
});

it("sameZone vergleicht den Inhalt, nicht die Reihenfolge der Felder", () => {
  const a: Zone = { id: "1", name: "Gleis 1", cameraId: "k", mode: "occupancy", polygon: [[0, 0], [1, 0], [1, 1]] };
  expect(sameZone(a, { polygon: [[0, 0], [1, 0], [1, 1]], mode: "occupancy", cameraId: "k", name: "Gleis 1" })).toBe(true);
  for (const other of [{ name: "x" }, { cameraId: "x" }, { mode: "identity" as const }, { polygon: [[0, 0], [1, 0], [1, 0.9]] as Zone["polygon"] }]) expect(sameZone(a, { ...a, ...other })).toBe(false);
});

it("zonesKey ändert sich mit der Änderungsnummer, auch bei gleichen Zonen", () => {
  const zones = [{ id: "a", mode: "occupancy" }];
  expect(zonesKey({ cameraZones: zones, zonesRev: 1 })).not.toBe(zonesKey({ cameraZones: zones, zonesRev: 2 }));
  expect(zonesKey({ cameraZones: zones })).toBe(zonesKey({ cameraZones: zones }));
  expect(zonesKey(undefined)).toBeTypeOf("string");
});

it("staleNote: Entwurf nur dann als veraltet, wenn die Zone anders oder weg ist", () => {
  const z: Zone = { id: "a", name: "Gleis 1", cameraId: "k1", mode: "occupancy", polygon: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]] };
  expect(staleNote([z], z)).toBeUndefined();
  expect(staleNote([], { ...z, id: undefined })).toBeUndefined(); // neu: nichts zu vergleichen
  expect(staleNote([{ ...z, polygon: [[0.2, 0.2], [0.5, 0.1], [0.5, 0.5]] }], z)).toContain("geändert");
  expect(staleNote([{ ...z, cameraId: "k2" }], z)).toContain("geändert");
  expect(staleNote([], z)).toContain("gelöscht");
});
