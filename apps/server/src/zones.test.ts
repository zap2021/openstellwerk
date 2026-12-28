import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import type { Layout } from "@openstellwerk/protocol";
import { JsonFile } from "./json-file.js";
import { fieldsUsingZone, registerZoneRoutes, ZoneStore, type Zone } from "./zones.js";

const SQUARE: [number, number][] = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]];
const zone = (o: Partial<Zone> = {}) => ({ name: "Gleis 1", cameraId: "cam1", mode: "occupancy" as const, polygon: SQUARE, ...o });
const made = (deps: ConstructorParameters<typeof ZoneStore>[1] = {}, file?: string) =>
  new ZoneStore(file, { cameraExists: (id) => id === "cam1", ...deps });
const msg = (f: () => unknown) => { try { f(); } catch (e) { return (e as Error).message; } return ""; };
const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as { statusCode?: number }).statusCode; } return undefined; };

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "zones-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); JsonFile.damagedFiles.clear(); });

it("legt an, erzeugt eine leere Id selbst und rundet die Punkte auf vier Stellen", () => {
  const s = made();
  const z = s.create(zone({ polygon: [[0.123456, 0.1], [0.4, 0.1], [0.4, 0.4]] }));
  expect(z.id).toMatch(/^[a-z0-9]{8}$/);
  expect(z.polygon[0]).toEqual([0.1235, 0.1]);
  expect(s.create({ ...zone(), id: "" }).id).not.toBe(z.id);
  expect(s.list()).toHaveLength(2);
});

it("nimmt eine mitgegebene Id an, wenn sie gültig und frei ist", () => {
  const s = made();
  expect(s.create({ ...zone(), id: "gleis_1" }).id).toBe("gleis_1");
  expect(code(() => s.create({ ...zone(), id: "gleis_1" }))).toBe(409);
  expect(code(() => s.create({ ...zone(), id: "a b" }))).toBe(400);
  expect(code(() => s.create({ ...zone(), id: "x".repeat(25) }))).toBe(400);
});

it("nimmt als Id beim Anlegen nur Text, damit die Datei lesbar bleibt", async () => {
  const s = made();
  const app = await api(s);
  for (const id of [123, null, true, ["abc"], { a: 1 }]) {
    const res = await app.inject({ method: "POST", url: "/api/zones", payload: { ...zone(), id } });
    expect([id, res.statusCode]).toEqual([id, 400]);
  }
  await app.inject({ method: "POST", url: "/api/zones", payload: { ...zone(), id: "123" } });
  expect(ZoneStore.parse(JSON.parse(JSON.stringify(s.list())))).toHaveLength(1);
  await app.close();
});

it("zählt jede Änderung in rev, aber nur, wenn es Zonen gibt oder gab", () => {
  const file = path.join(tmp(), "zones.json"), s = made({}, file), revs = [s.rev];
  const next = () => { expect(revs).not.toContain(s.rev); revs.push(s.rev); };
  s.replaceAll([]);
  expect(revs).toEqual([0]);
  expect(s.rev).toBe(0);
  const z = s.create(zone()); next();
  s.save({ id: z.id, polygon: [[0, 0], [1, 0], [1, 1]] }); next();
  JsonFile.flushPending();
  s.remove(z.id); next();
  expect(made({}, file).rev).toBeGreaterThan(0); // nach einem Neustart
});

it("ändert, ohne die Id zu ändern; unbekannte Zone gibt 404", () => {
  const s = made();
  const z = s.create(zone());
  const next = s.save({ id: z.id, name: "Neu" });
  expect(next).toEqual({ ...z, name: "Neu" });
  expect(code(() => s.save({ id: "gibtsnicht", name: "x" }))).toBe(404);
});

it("prüft den Namen: 1 bis 40 Zeichen", () => {
  const s = made();
  expect(msg(() => s.create(zone({ name: "  " })))).toMatch(/Name/);
  expect(msg(() => s.create(zone({ name: "x".repeat(41) })))).toMatch(/40/);
  expect(s.create(zone({ name: "x".repeat(40) })).name).toHaveLength(40);
});

it("prüft das Vieleck: 3 bis 20 Punkte, je 0 bis 1", () => {
  const s = made();
  expect(msg(() => s.create(zone({ polygon: [[0, 0], [1, 1]] })))).toMatch(/3 bis 20/);
  const many = Array.from({ length: 21 }, (_, i) => [0.5 + 0.4 * Math.cos(i), 0.5 + 0.4 * Math.sin(i)] as [number, number]);
  expect(msg(() => s.create(zone({ polygon: many })))).toMatch(/3 bis 20/);
  const circle20 = Array.from({ length: 20 }, (_, i) => [0.5 + 0.4 * Math.cos((i * Math.PI) / 10), 0.5 + 0.4 * Math.sin((i * Math.PI) / 10)] as [number, number]);
  expect(s.create(zone({ polygon: circle20 })).polygon).toHaveLength(20);
  for (const bad of [[[-0.1, 0], [1, 0], [1, 1]], [[0, 0], [1.01, 0], [1, 1]], [[0, 0], [NaN, 0], [1, 1]], [[0, 0], [1, 0], ["a", 1]], [[0, 0], [1, 0], [1]], "x"]) {
    expect(msg(() => s.create(zone({ polygon: bad as never })))).toMatch(/Punkt|Vieleck|Ecken/);
  }
  expect(s.create(zone({ polygon: [[0, 0], [1, 0], [1, 1]] })).polygon).toHaveLength(3);
});

it("lehnt ein Vieleck ab, das sich kreuzt oder keine Fläche hat", () => {
  const s = made();
  expect(msg(() => s.create(zone({ polygon: [[0.1, 0.1], [0.4, 0.4], [0.4, 0.1], [0.1, 0.4]] })))).toMatch(/kreuzt/);
  expect(msg(() => s.create(zone({ polygon: [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]] })))).toMatch(/Fläche|kreuzt/);
  expect(msg(() => s.create(zone({ polygon: [[0.1, 0.1], [0.1, 0.1], [0.3, 0.3]] })))).toMatch(/aufeinander/);
  // Spitze, die auf der eigenen Kante zurückläuft
  expect(msg(() => s.create(zone({ polygon: [[0.1, 0.1], [0.5, 0.1], [0.3, 0.1], [0.3, 0.5]] })))).toMatch(/kreuzt/);
  // Ecke berührt eine fremde Kante
  expect(msg(() => s.create(zone({ polygon: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.3, 0.1], [0.1, 0.5]] })))).toMatch(/kreuzt/);
  // nicht konvex, aber gültig
  expect(s.create(zone({ polygon: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.3, 0.3], [0.1, 0.5]] })).polygon).toHaveLength(5);
});

it("prüft Modus und Kamera beim Anlegen und Ändern", () => {
  const s = made();
  expect(msg(() => s.create(zone({ mode: "x" as never })))).toMatch(/Modus/);
  expect(msg(() => s.create(zone({ cameraId: "weg" })))).toMatch(/Kamera/);
  const z = s.create(zone({ mode: "identity" }));
  expect(z.mode).toBe("identity");
  expect(msg(() => s.save({ id: z.id, cameraId: "weg" }))).toMatch(/Kamera/);
});

it("erlaubt höchstens 100 Zonen", () => {
  const s = made();
  for (let i = 0; i < 100; i++) s.create(zone({ name: `Z${i}` }));
  expect(msg(() => s.create(zone()))).toMatch(/100/);
});

it("löscht nur, was nicht im Gleisbild steht, und nennt die Felder", () => {
  const s = made({ usedBy: (id) => (id === "gleis1" ? ["Gleis A", "Spalte 3, Zeile 2"] : []) });
  s.create({ ...zone(), id: "gleis1" });
  s.create({ ...zone(), id: "frei" });
  expect(code(() => s.remove("gleis1"))).toBe(409);
  expect(msg(() => s.remove("gleis1"))).toMatch(/Gleis A.*Spalte 3, Zeile 2/);
  s.remove("frei");
  expect(s.list().map((z) => z.id)).toEqual(["gleis1"]);
  expect(code(() => s.remove("frei"))).toBe(404);
});

it("ändert, legt an und löscht nichts, solange eine Fahrstraße angefordert ist", () => {
  let busy: string | undefined;
  const s = made({ busyReason: () => busy });
  const z = s.create(zone());
  busy = "Es sind noch Fahrstraßen angefordert; zuerst auflösen";
  expect(code(() => s.save({ id: z.id, name: "x" }))).toBe(409);
  expect(code(() => s.create(zone()))).toBe(409);
  expect(code(() => s.remove(z.id))).toBe(409);
  expect(code(() => s.replaceAll([]))).toBe(409);
  busy = undefined;
  expect(s.save({ id: z.id, name: "x" }).name).toBe("x");
});

it("meldet jede Änderung an die Zuhörer", () => {
  const s = made();
  const f = vi.fn();
  s.onSaved(f);
  const z = s.create(zone());
  s.save({ id: z.id, name: "x" });
  s.remove(z.id);
  s.replaceAll([]);
  expect(f).toHaveBeenCalledTimes(4);
  expect(() => s.create(zone({ name: "" }))).toThrow();
  expect(f).toHaveBeenCalledTimes(4);
});

it("speichert in zones.json und lädt sie wieder, auch wenn die Kamera fehlt", () => {
  const file = path.join(tmp(), "zones.json");
  const s = made({}, file);
  const z = s.create(zone());
  JsonFile.flushPending();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([z]);
  const again = new ZoneStore(file, { cameraExists: () => false });
  expect(again.list()).toEqual([z]);
});

it("markiert eine Datei mit fehlerhaftem Eintrag als beschädigt und lädt nichts", () => {
  const file = path.join(tmp(), "zones.json");
  writeFileSync(file, JSON.stringify([{ id: "a", ...zone() }, { id: "b", ...zone({ polygon: [[0, 0]] }) }]));
  const s = made({}, file);
  expect(s.list()).toEqual([]);
  expect(JsonFile.damagedFiles.has("zones.json")).toBe(true);
});

it("parse prüft doppelte Ids und nennt die Nummer des Eintrags", () => {
  const ok = { id: "a", ...zone() };
  expect(ZoneStore.parse([ok])).toHaveLength(1);
  expect(msg(() => ZoneStore.parse([ok, ok]))).toMatch(/Zone 2.*Id/);
  expect(msg(() => ZoneStore.parse({}))).toMatch(/Liste/);
  expect(msg(() => ZoneStore.parse([{ ...ok, id: "" }]))).toMatch(/Zone 1.*Id/);
  expect(msg(() => ZoneStore.parse(Array.from({ length: 101 }, (_, i) => ({ ...ok, id: `z${i}` }))))).toMatch(/100/);
});

it("checkCameras nennt die Zone, deren Kamera fehlt", () => {
  const zs = ZoneStore.parse([{ id: "a", ...zone({ name: "Gleis 7" }) }]);
  expect(() => ZoneStore.checkCameras(zs, new Set(["cam1"]))).not.toThrow();
  expect(msg(() => ZoneStore.checkCameras(zs, new Set()))).toMatch(/Gleis 7/);
});

it("fieldsUsingZone nennt die Bezeichnung, sonst Spalte und Zeile", () => {
  const layout = {
    cols: 8, rows: 4,
    tiles: [
      { id: "a", x: 0, y: 0, kind: "straight", rot: 0, label: "Gleis A", feedback: { bus: "camera", zone: "z1" } },
      { id: "b", x: 2, y: 1, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "z1" } },
      { id: "c", x: 3, y: 1, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "z2" } },
      { id: "d", x: 4, y: 1, kind: "straight", rot: 0 },
    ],
  } as unknown as Layout;
  expect(fieldsUsingZone(layout, "z1")).toEqual(["Gleis A", "Spalte 3, Zeile 2"]);
  expect(fieldsUsingZone(layout, "nix")).toEqual([]);
});

async function api(store: ZoneStore) {
  const app = Fastify();
  registerZoneRoutes(app, store);
  await app.ready();
  return app;
}

it("Routen: GET, POST, PUT, DELETE", async () => {
  const app = await api(made());
  const post = await app.inject({ method: "POST", url: "/api/zones", payload: zone() });
  expect(post.statusCode).toBe(200);
  const z = post.json() as Zone;
  expect((await app.inject({ method: "GET", url: "/api/zones" })).json()).toEqual([z]);
  const put = await app.inject({ method: "PUT", url: `/api/zones/${z.id}`, payload: { name: "Neu", id: "anderer" } });
  expect(put.json()).toEqual({ ...z, name: "Neu" });
  expect((await app.inject({ method: "PUT", url: "/api/zones/nix", payload: { name: "x" } })).statusCode).toBe(404);
  expect((await app.inject({ method: "POST", url: "/api/zones", payload: zone({ cameraId: "weg" }) })).statusCode).toBe(400);
  expect((await app.inject({ method: "DELETE", url: `/api/zones/${z.id}` })).json()).toEqual({ ok: true });
  expect((await app.inject({ method: "GET", url: "/api/zones" })).json()).toEqual([]);
  await app.close();
});

it("Routen: Löschen einer verwendeten Zone gibt 409 mit den Feldern", async () => {
  const app = await api(made({ usedBy: () => ["Gleis A"] }));
  const z = (await app.inject({ method: "POST", url: "/api/zones", payload: zone() })).json() as Zone;
  const res = await app.inject({ method: "DELETE", url: `/api/zones/${z.id}` });
  expect(res.statusCode).toBe(409);
  expect(res.json().message).toMatch(/Gleis A/);
  await app.close();
});
