import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SCENERY, validateScenery, type Scenery } from "@openstellwerk/scenery";
import { JsonFile } from "./json-file.js";
import { requiredRole } from "./roles.js";
import { registerSceneryRoutes, SceneryStore } from "./scenery.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "scenery-")); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const withHouse = (rev = 0): Scenery => ({
  ...structuredClone(EMPTY_SCENERY), rev,
  objects: [{ id: "h1", levelId: "oben", kind: "house", name: "Rathaus", x: 50, y: 40, z: 0, rot: 0, w: 20, d: 13, floors: 3 }],
});

describe("SceneryStore", () => {
  it("zählt rev hoch und meldet die Änderung", () => {
    const changed = vi.fn(); const saved = vi.fn();
    const s = new SceneryStore(undefined, changed);
    s.onSaved(saved);
    const out = s.save(withHouse());
    expect(out.rev).toBe(1);
    expect(s.get().rev).toBe(1);
    expect(s.get().objects).toHaveLength(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith(out);
  });

  it("lehnt einen veralteten Stand mit 409 ab und behält den neueren", () => {
    const s = new SceneryStore();
    s.save(withHouse());
    const other = { ...withHouse(0), objects: [] };
    expect(() => s.save(other)).toThrow(/inzwischen geändert/);
    try { s.save(other); } catch (e) { expect((e as { statusCode: number }).statusCode).toBe(409); }
    expect(s.get().objects).toHaveLength(1);
  });

  it("lehnt einen ungültigen Plan mit 400 ab, ohne etwas zu ändern", () => {
    const changed = vi.fn();
    const s = new SceneryStore(undefined, changed);
    try { s.save({ rev: 0 }); throw new Error("nicht geworfen"); } catch (e) { expect((e as { statusCode: number }).statusCode).toBe(400); }
    expect(s.get().rev).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("lässt check ablehnen: nichts wird gespeichert", () => {
    const changed = vi.fn();
    const s = new SceneryStore(undefined, changed);
    s.check = () => { throw Object.assign(new Error("Adresse belegt"), { statusCode: 409 }); };
    expect(() => s.save(withHouse())).toThrow(/Adresse belegt/);
    expect(s.get().rev).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("replaceAll setzt rev auf bisherige + 1, ohne Vergleich, und meldet", () => {
    const changed = vi.fn(); const saved = vi.fn();
    const s = new SceneryStore(undefined, changed);
    s.onSaved(saved);
    s.save(withHouse());
    s.save({ ...withHouse(1) });
    s.check = () => { throw new Error("darf nicht gerufen werden"); };
    s.replaceAll(withHouse(0));
    expect(s.get().rev).toBe(3);
    expect(saved).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("speichert in scenery.json und liest sie wieder", () => {
    const dir = tmp(); const f = path.join(dir, "scenery.json");
    const s = new SceneryStore(f);
    s.save(withHouse());
    JsonFile.flushPending();
    expect(JSON.parse(readFileSync(f, "utf8")).rev).toBe(1);
    expect(new SceneryStore(f).get().objects).toHaveLength(1);
  });

  it("hebt eine beschädigte scenery.json auf", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dir = tmp(); const f = path.join(dir, "scenery.json");
    writeFileSync(f, '{"rev": 4, "board": {"w": 1');
    const s = new SceneryStore(f);
    expect(JsonFile.damagedFiles.has("scenery.json")).toBe(true);
    expect(s.get()).toEqual({ ...EMPTY_SCENERY, rev: expect.any(Number) });
    // Ein Entwurf von früher passt auch nach der Wiederherstellung zu keinem Stand
    s.replaceAll(structuredClone(EMPTY_SCENERY));
    for (let rev = 0; rev < 6; rev++) expect(() => s.save({ ...EMPTY_SCENERY, rev })).toThrow(/inzwischen geändert/);
    log.mockRestore();
  });

  it("hebt eine Datei mit ungültigem Plan auf und startet leer", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dir = tmp(); const f = path.join(dir, "scenery.json");
    writeFileSync(f, JSON.stringify({ rev: 2, board: { w: -1, d: 5 } }));
    expect(new SceneryStore(f).get()).toEqual({ ...EMPTY_SCENERY, rev: expect.any(Number) });
    log.mockRestore();
  });
});

describe("Routen", () => {
  it("lesen und speichern, 409 und 400 mit Meldung", async () => {
    const app = Fastify();
    registerSceneryRoutes(app, new SceneryStore());
    expect((await app.inject({ method: "GET", url: "/api/scenery" })).json()).toEqual(EMPTY_SCENERY);
    const ok = await app.inject({ method: "PUT", url: "/api/scenery", payload: withHouse() });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().rev).toBe(1);
    const stale = await app.inject({ method: "PUT", url: "/api/scenery", payload: withHouse() });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().message).toBe("Der Plan wurde inzwischen geändert. Bitte neu laden; dein Entwurf bleibt so lange offen.");
    const bad = await app.inject({ method: "PUT", url: "/api/scenery", payload: { rev: 1 } });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("lässt Benutzer lesen, aber nicht speichern", () => {
    expect(requiredRole("GET", "/api/scenery")).toBe("user");
    expect(requiredRole("PUT", "/api/scenery")).toBe("admin");
  });

  it("liefert den Beispielplan, ohne ihn zu speichern, und nur Administratoren", async () => {
    const app = Fastify(), store = new SceneryStore();
    registerSceneryRoutes(app, store);
    const res = await app.inject({ method: "GET", url: "/api/scenery/example" });
    expect(res.statusCode).toBe(200);
    expect(validateScenery(res.json()).objects.length).toBeGreaterThanOrEqual(200);
    expect(store.get()).toEqual(EMPTY_SCENERY);
    expect(requiredRole("GET", "/api/scenery/example")).toBe("admin");
    await app.close();
  });
});
