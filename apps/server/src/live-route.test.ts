import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { tileState, type Layout } from "@openstellwerk/protocol";
import { findWays, wayKey } from "@openstellwerk/protocol/route-finder";
import { Z21Simulator } from "@openstellwerk/simulator";
import { movesSomething } from "./command-gate.js";
import { registerLayoutRoutes, SignalBox } from "./layout.js";
import { requiredRole } from "./roles.js";
import { Station } from "./station.js";

const raw = JSON.parse(readFileSync(new URL("../../../docs/beispiel-rundkurs.json", import.meta.url), "utf8"));
const layout: Layout = raw.layout ?? raw;
const without = (...ids: string[]): Layout => ({ ...layout, tiles: layout.tiles.map((t) => (layout.blocks!.some((b) => ids.includes(b.id) && b.tileIds.includes(t.id)) ? { ...t, feedback: undefined } : t)) });
const sim = new Z21Simulator();
const station = new Station();
const box = new SignalBox(station, undefined, 5, 50);
const app = Fastify();
const until = async (cond: () => boolean, ms = 4000) => { for (let i = 0; i < ms / 10 && !cond(); i++) await new Promise((r) => setTimeout(r, 10)); expect(cond()).toBe(true); };
const post = async (url: string, payload: object = {}) => { const r = await app.inject({ method: "POST", url, payload }); return Object.assign(r.json(), { code: r.statusCode }) as { code: number; id: string; secured: boolean; byHand: string[]; message: string }; };
const live = () => station.snapshot().liveRoutes ?? [];
const state = (id: string) => tileState(box.get().tiles.find((t) => t.id === id)!, station.snapshot());
const occupy = (id: string, on: boolean) => { const f = layout.tiles.find((t) => layout.blocks!.find((b) => b.id === id)!.tileIds.includes(t.id) && t.feedback)!.feedback!; if (f.bus === "rbus") sim.extras.setRmBus(f.module, f.input, on); };
const seen = (id: string, on: boolean) => { const f = layout.tiles.find((t) => layout.blocks!.find((b) => b.id === id)!.tileIds.includes(t.id) && t.feedback)!.feedback!; return f.bus === "rbus" && station.snapshot().rmbus.find((m) => m.module === f.module)?.inputs[f.input - 1] === on; };

beforeAll(async () => {
  await sim.listen(21561, "127.0.0.1");
  registerLayoutRoutes(app, box);
  await app.ready();
  await station.connect("127.0.0.1", 21561);
  station.setPower(true);
  await until(() => station.powered);
});
beforeEach(async () => {
  for (const r of box.routeStates()) box.releaseRoute(r.routeId, true);
  for (const b of layout.blocks!) occupy(b.id, false);
  box.save(layout);
  await until(() => layout.blocks!.every((b) => seen(b.id, false)));
});
afterAll(async () => { station.client.disconnect(); sim.close(); await app.close(); });

it("mit Meldern läuft der Weg durch die Sicherung: stellen, verriegeln, Signal zuletzt, von selbst auflösen", async () => {
  const names: string[] = [];
  box.onEnded((e) => names.push(`${box.route(e.routeId)?.name}: ${e.reason}`));
  occupy("ost", true);
  await until(() => seen("ost", true));
  const r = await post("/api/live-routes", { from: "ost", to: "g2" });
  expect(r).toMatchObject({ code: 200, secured: true, byHand: [] });
  await until(() => box.routeStates()[0]?.status === "set");
  expect([state("w1"), state("sO")]).toEqual([1, 1]);
  expect(live()).toMatchObject([{ id: r.id, name: "Strecke Ost nach Gleis 2", from: "ost", to: "g2", secured: true }]);
  expect(box.get().routes).toHaveLength(6); // steht nicht im Gleisbild
  expect((await app.inject({ method: "POST", url: "/api/layout/tile/w1/set", payload: { state: 0 } })).json().message).toContain("Strecke Ost nach Gleis 2");
  expect((await post("/api/live-routes", { from: "ost", to: "g1" })).message).toContain("gehört zur Fahrstraße „Strecke Ost nach Gleis 2“");
  expect(live()).toHaveLength(1); // die abgelehnte bleibt nicht zurück
  occupy("g2", true);
  await until(() => box.routeStates()[0]?.status === "running");
  occupy("ost", false);
  await until(() => box.routeStates().length === 0);
  expect(live()).toEqual([]);
  expect(names).toEqual(["Strecke Ost nach Gleis 2: completed"]);
  expect(state("sO")).toBe(0);
});

it("ein belegter Block verhindert den Weg, auch ohne vollständige Melder", async () => {
  occupy("g2", true);
  await until(() => seen("g2", true));
  expect(await post("/api/live-routes", { from: "ost", to: "g2" })).toMatchObject({ code: 409, message: "Block „Gleis 2“ ist besetzt" });
  box.save(without("ost"));
  await until(() => seen("g2", true));
  expect(await post("/api/live-routes", { from: "ost", to: "g2" })).toMatchObject({ code: 409, message: "Block „Gleis 2“ ist besetzt" });
  expect(live()).toEqual([]);
});

it("ohne Melder werden nur die Weichen gestellt; der neueste Weg gilt, Aufheben ändert keine Weiche", async () => {
  box.save(without("ost", "g1", "g2", "west", "nord"));
  const a = await post("/api/live-routes", { from: "ost", to: "g2" });
  expect(a).toMatchObject({ code: 200, secured: false });
  await until(() => state("w1") === 1 && !station.snapshot().routeRun?.running);
  expect(box.routeStates()).toEqual([]);
  const b = await post("/api/live-routes", { from: "ost", to: "g1" });
  await until(() => state("w1") === 0 && !station.snapshot().routeRun?.running);
  expect(live().map((l) => l.id)).toEqual([b.id]);
  expect((await post(`/api/live-routes/${a.id}/clear`)).code).toBe(404);
  expect((await post(`/api/live-routes/${b.id}/clear`)).code).toBe(200);
  expect(live()).toEqual([]);
  expect(state("w1")).toBe(0);
});

it("der Weg ohne Sicherung respektiert, was eine gesicherte Fahrstraße hält", async () => {
  box.save({ ...without("west"), routes: layout.routes.filter((r) => r.id && r.from === "ost") });
  await until(() => seen("g1", false) && seen("ost", false));
  const held = box.get().routes.find((r) => r.to === "g1")!;
  expect(box.tryRequestRoute(held.id)).toEqual({ ok: true });
  const r = await post("/api/live-routes", { from: "g1", to: "west" });
  expect(r).toMatchObject({ code: 409, message: "Block „Gleis 1“ gehört zu einer gesicherten Fahrstraße" });
});

it("stellt den gewählten von mehreren Wegen und lehnt einen veralteten ab", async () => {
  const { ways } = findWays(layout, "west", "ost");
  expect(ways.length).toBeGreaterThan(1);
  const second = ways.findIndex((w) => w.blocks.includes("g2"));
  expect(await post("/api/live-routes", { from: "west", to: "ost", way: wayKey(ways[second]!) })).toMatchObject({ code: 200, secured: true });
  await until(() => state("w1") === 1 && state("w2") === 1);
  expect(await post("/api/live-routes", { from: "west", to: "ost", way: "gibtsnicht" })).toMatchObject({ code: 409, message: expect.stringContaining("neu wählen") });
});

it("sagt klar, warum es nicht geht", async () => {
  expect((await post("/api/live-routes", { from: "ost" })).code).toBe(400);
  expect((await post("/api/live-routes", { from: "ost", to: "x" })).code).toBe(404);
  expect((await post("/api/live-routes/x/clear")).code).toBe(404);
  const dumb = without("ost", "g1", "g2", "west", "nord");
  box.save({ ...dumb, tiles: dumb.tiles.map((t) => (t.id === "w1" ? { ...t, address: undefined } : t)) });
  expect((await post("/api/live-routes", { from: "ost", to: "g2" })).message).toContain("keine verknüpften Felder");
  expect((await post("/api/live-routes", { from: "west", to: "nord" })).message).toContain("keine Weiche");
});

it("dürfen alle, die Fahrstraßen stellen dürfen; verspätete Befehle verfallen", () => {
  expect([requiredRole("POST", "/api/live-routes"), requiredRole("POST", "/api/live-routes/live-1/clear")]).toEqual(["user", "user"]);
  expect([movesSomething("POST", "/api/live-routes", {}), movesSomething("POST", "/api/live-routes/:id/clear", {})]).toEqual([true, false]);
});
