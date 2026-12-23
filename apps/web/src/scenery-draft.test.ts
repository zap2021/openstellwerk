import { describe, expect, it, vi } from "vitest";
import { EMPTY_SCENERY, type Light, type Point, type Scenery } from "@openstellwerk/scenery";
import { onNewer, packDraft, refusal, restoreDraft, keptDraft } from "./scenery-draft";

const plan = (rev: number, w = 300, lights: Partial<Light>[] = []): Scenery => ({
  ...structuredClone(EMPTY_SCENERY), rev, board: { w, d: 150 },
  objects: lights.length ? [{ id: "h", levelId: "oben", kind: "house", x: 50, y: 50, z: 0, rot: 0, w: 12, d: 10 }] : [],
  lights: lights.map((l, i) => ({ id: `l${i}`, objectId: "h", name: `Raum ${i}`, ...l })),
});
const points: Point[] = [[10, 10], [20, 10]];
const drawing = { tool: "track" as const, levelId: "oben", points };

describe("onNewer: ein anderer Stand kommt vom Server", () => {
  const at = (o: Partial<Parameters<typeof onNewer>[0]>) => onNewer({ latest: plan(5, 310), baseRev: 4, draft: plan(4), dirty: false, drawing: false, saving: false, ...o });
  it("übernimmt ihn still, wenn nichts offen ist", () => expect(at({})).toBe("adopt"));
  it("fragt bei geändertem Plan", () => expect(at({ dirty: true })).toBe("conflict"));
  it("fragt auch, wenn auf dem unveränderten Plan nur Punkte gesetzt sind", () => expect(at({ drawing: true })).toBe("conflict"));
  it("übernimmt ihn, sobald das Zeichnen ohne Ergebnis endet", () => expect(at({ drawing: false })).toBe("adopt"));
  it("wartet das eigene Speichern ab und lässt gleiche oder ältere Stände liegen", () => {
    expect([at({ saving: true, dirty: true }), at({ latest: plan(4) }), at({ latest: plan(3), dirty: true })]).toEqual(["keep", "keep", "keep"]);
  });
  it("erkennt den eigenen Entwurf wieder, wenn nur die Antwort verloren ging", () => {
    expect(at({ draft: plan(4, 310), dirty: true })).toBe("own");
    expect(at({ draft: plan(4, 310), dirty: true, drawing: true })).toBe("own");
  });
  it("ein unfertiger Entwurf ist ein Konflikt, kein Fehler", () => {
    expect(at({ draft: plan(4, 310, [{ name: "" }]), dirty: true })).toBe("conflict");
  });
});

it("refusal: nur 409 mit neuerem Stand ist ein Konflikt", () => {
  expect([refusal(409, 5, 4), refusal(409, 4, 4), refusal(400, 5, 4), refusal(401, undefined, 4), refusal(undefined, undefined, 4)]).toEqual(["conflict", "error", "error", "error", "error"]);
});

describe("Entwurf aufheben und wiederherstellen", () => {
  it("bringt Plan, Stand und angefangene Zeichnung zurück", () => {
    const kept = packDraft("u1", 4, plan(4, 320), drawing);
    expect(restoreDraft(kept, "u1", plan(4))).toEqual({ rev: 4, plan: plan(4, 320), drawing });
    expect(restoreDraft(packDraft("u1", 4, plan(4), drawing), "u1", plan(4))).toMatchObject({ drawing });
  });
  it("mit veraltetem Stand läuft er in dieselbe Auswahl, statt zu überschreiben", () => {
    const back = restoreDraft(packDraft("u1", 4, plan(4, 320)), "u1", plan(6, 310))!;
    expect(back.rev).toBe(4);
    expect(onNewer({ latest: plan(6, 310), baseRev: back.rev, draft: back.plan, dirty: true, drawing: false, saving: false })).toBe("conflict");
  });
  it("gibt ihn keinem anderen Benutzer", () => {
    expect(restoreDraft(packDraft("u1", 4, plan(4, 320)), "u2", plan(4))).toBeUndefined();
    expect(restoreDraft(packDraft("u1", 4, plan(4, 320)), "", plan(4))).toBeUndefined();
    expect(restoreDraft(packDraft("", 4, plan(4, 320)), "", plan(4))).toBeDefined(); // ohne Konten
  });
  it("ignoriert Beschädigtes und Fremdes", () => {
    const bad = (v: unknown) => restoreDraft(JSON.stringify(v), "u1", plan(4));
    expect(restoreDraft(null, "u1", plan(4))).toBeUndefined();
    expect(restoreDraft('{"user":"u1","re', "u1", plan(4))).toBeUndefined();
    expect([bad(null), bad([]), bad({ user: "u1" }), bad({ user: "u1", rev: "4", plan: plan(4, 320) }), bad({ user: "u1", rev: 4, plan: { ...plan(4), objects: 3 } }),
      bad({ user: "u1", rev: 4, plan: plan(4, 300, [{ output: { type: "wled", deviceId: "d", leds: "1-3" } as never }]) })]).toEqual(Array(6).fill(undefined));
  });
  it("behält auch einen unfertigen Entwurf: leere Namen, doppelte LED", () => {
    const leds = { output: { type: "wled" as const, deviceId: "d", leds: [[0, 1]] as [number, number][] } };
    const draft = { ...plan(4, 300, [{ name: "", ...leds }, leds]), levels: [{ id: "oben", name: "", z: 0 }] };
    expect(restoreDraft(packDraft("u1", 4, draft), "u1", plan(4))?.plan).toEqual(draft);
  });
  it("behält auch fehlende und doppelte Z21-Adressen", () => {
    const at = (address: number) => ({ output: { type: "turnout" as const, address } });
    const draft = plan(4, 300, [at(0), at(41), at(41), { output: { type: "ext", address: 99999, on: 1, off: 0 } }]);
    expect(restoreDraft(packDraft("u1", 4, draft), "u1", plan(4))?.plan).toEqual(draft);
    expect(restoreDraft(packDraft("u1", 4, plan(4, 300, [at("5" as never)])), "u1", plan(4))).toBeUndefined();
  });
  it("lässt eine beschädigte Zeichnung weg und behält den Plan", () => {
    const kept = JSON.stringify({ user: "u1", rev: 4, plan: plan(4, 320), drawing: { tool: "track", levelId: "weg", points } });
    expect(restoreDraft(kept, "u1", plan(4))).toEqual({ rev: 4, plan: plan(4, 320) });
  });
  it("meldet nichts, wenn der Entwurf schon gespeichert ist", () => {
    expect(restoreDraft(packDraft("u1", 4, plan(4, 320)), "u1", plan(5, 320))).toBeUndefined();
  });
});

it("hebt je Konto einen eigenen Entwurf auf", () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  keptDraft.write("a", "von A");
  keptDraft.write("b", "von B");
  keptDraft.drop("b");
  expect([keptDraft.read("a"), keptDraft.read("b")]).toEqual(["von A", null]);
  vi.unstubAllGlobals();
});
