import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { requiredRole } from "./roles.js";
import { registerUsageRoutes, UsageStore } from "./usage.js";

const DAY = 86_400_000;
const noon = new Date(2026, 11, 30, 12).getTime();
const stop = { view: "split", key: "stopp", n: 2, scrolled: 1 };

it("ist ab Werk aus und zählt dann nichts", () => {
  const u = new UsageStore();
  u.add("handy", [stop]);
  expect(u.view()).toEqual({ enabled: false, days: {} });
});

it("summiert je Tag, Gerät, Ansicht und Element", () => {
  let now = noon;
  const u = new UsageStore(undefined, () => now);
  u.setEnabled(true);
  u.add("handy", [stop]);
  u.add("handy", [stop, { view: "split", key: "regler", n: 1, slips: 1 }]);
  u.add("pc", [stop]);
  now += DAY;
  u.add("handy", [stop]);
  expect(u.view().days).toEqual({
    "2026-12-30": { "handy/split/stopp": [4, 2, 0], "handy/split/regler": [1, 0, 1], "pc/split/stopp": [2, 1, 0] },
    "2026-12-31": { "handy/split/stopp": [2, 1, 0] },
  });
});

it("nimmt weder freie Texte noch unmögliche Zahlen an", () => {
  const u = new UsageStore(undefined, () => noon);
  u.setEnabled(true);
  u.add("handy", [
    { view: "split", key: "BR 218", n: 1 }, { view: "a/b", key: "stopp", n: 1 }, { view: "split", key: "__proto__", n: 1 }, { view: "split", key: "x".repeat(41), n: 1 },
    { view: "split", key: "stopp", n: -1 }, { view: "split", key: "stopp", n: 1.5 }, { view: "split", key: "stopp", n: 1e9 }, null, "x",
    { view: "split", key: "stopp", n: 1, scrolled: 5, slips: "9" },
  ]);
  u.add("Omas Tablet", [stop]);
  u.add("pc", "kaputt");
  expect(u.view().days).toEqual({ "2026-12-30": { "handy/split/stopp": [1, 1, 0] } });
});

it("begrenzt die Zahl verschiedener Einträge je Tag", () => {
  const u = new UsageStore(undefined, () => noon);
  u.setEnabled(true);
  for (let i = 0; i < 20; i++) u.add("pc", Array.from({ length: 100 }, (_, k) => ({ view: "split", key: `k${i}-${k}`, n: 1 })));
  expect(Object.keys(u.view().days["2026-12-30"]!)).toHaveLength(1000);
});

it("vergisst nach 90 Tagen, auch ausgeschaltet", () => {
  let now = noon;
  const u = new UsageStore(undefined, () => now);
  u.setEnabled(true);
  u.add("pc", [stop]);
  u.setEnabled(false);
  now += 89 * DAY;
  expect(Object.keys(u.view().days)).toEqual(["2026-12-30"]);
  now += DAY;
  expect(u.view().days).toEqual({});
});

it("merkt sich Schalter und Summen und verkraftet eine unbrauchbare Datei", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "openstellwerk-usage-"));
  try {
    const file = path.join(dir, "usage.json");
    const u = new UsageStore(file, () => noon);
    u.setEnabled(true);
    expect(JSON.parse(readFileSync(file, "utf8")).enabled).toBe(true); // sofort, nicht erst nach Minuten
    u.add("pc", [stop]);
    expect(JSON.parse(readFileSync(file, "utf8")).days).toEqual({}); // SD-Karte schonen
    u.flush();
    expect(new UsageStore(file, () => noon).view()).toEqual(u.view());
    writeFileSync(file, JSON.stringify({ enabled: true, days: { "2026-12-30": { "pc/split/stopp": [1, 0, 0], "pc/split/Oma Erna": [1, 0, 0], "pc/split/x": "viel" }, gestern: {} } }));
    expect(new UsageStore(file, () => noon).view().days).toEqual({ "2026-12-30": { "pc/split/stopp": [1, 0, 0] } });
    writeFileSync(file, "[]");
    expect(new UsageStore(file, () => noon).view()).toEqual({ enabled: false, days: {} });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("Routen: melden dürfen alle Angemeldeten, ansehen und ändern nur Admins; die Demo zählt nicht", async () => {
  expect(requiredRole("POST", "/api/usage")).toBe("user");
  for (const m of ["GET", "PUT", "DELETE"]) expect(requiredRole(m, "/api/usage")).toBe("admin");
  let demo = false, told = 0;
  const u = new UsageStore(undefined, () => noon);
  const app = Fastify();
  registerUsageRoutes(app, u, { demo: () => demo, changed: () => { told++; } });
  const send = () => app.inject({ method: "POST", url: "/api/usage", payload: { device: "pc", items: [stop] } });
  expect((await app.inject({ method: "PUT", url: "/api/usage", payload: { enabled: "ja" } })).statusCode).toBe(400);
  expect((await app.inject({ method: "PUT", url: "/api/usage", payload: { enabled: true } })).json().enabled).toBe(true);
  expect(told).toBe(1);
  await send(); demo = true; await send();
  expect((await app.inject({ method: "GET", url: "/api/usage" })).json().days["2026-12-30"]).toEqual({ "pc/split/stopp": [2, 1, 0] });
  expect((await app.inject({ method: "DELETE", url: "/api/usage" })).json()).toEqual({ enabled: true, days: {} });
  await app.close();
});
