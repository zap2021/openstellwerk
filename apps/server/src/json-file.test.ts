import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { CalibrationStore } from "./calibration.js";
import { CameraStore } from "./cameras.js";
import { Garage } from "./garage.js";
import { EventLog } from "./history.js";
import { JsonFile } from "./json-file.js";
import { UserStore } from "./users.js";

const dir = mkdtempSync(path.join(tmpdir(), "json-file-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("JsonFile.flushPending", () => {
  it("writes waiting files now", () => {
    const f = new JsonFile<{ a: number }>(path.join(dir, "ok.json"), { delayMs: 60_000 });
    f.write(() => ({ a: 1 }));
    JsonFile.flushPending();
    expect(JSON.parse(readFileSync(path.join(dir, "ok.json"), "utf8"))).toEqual({ a: 1 });
    JsonFile.flushPending(); // nothing waiting any more: no error, no second write
  });

  it("reports a file that cannot be written instead of staying silent", () => {
    writeFileSync(path.join(dir, "blocker"), "x"); // a file where the directory should be
    const f = new JsonFile<number>(path.join(dir, "blocker", "x.json"), { delayMs: 60_000 });
    f.write(() => 1);
    expect(() => JsonFile.flushPending()).toThrow(/Nicht gespeichert: x\.json/);
    rmSync(path.join(dir, "blocker"));
    JsonFile.flushPending(); // the write stayed scheduled and now succeeds
    expect(JSON.parse(readFileSync(path.join(dir, "blocker", "x.json"), "utf8"))).toBe(1);
  });

  it("still logs a failing delayed write instead of throwing out of the timer", () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    writeFileSync(path.join(dir, "blocker2"), "x");
    new JsonFile<number>(path.join(dir, "blocker2", "y.json"), { delayMs: 10 }).write(() => 1);
    vi.advanceTimersByTime(20);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("could not save y.json"), expect.any(String));
    log.mockRestore();
    vi.useRealTimers();
    rmSync(path.join(dir, "blocker2"));
    JsonFile.flushPending(); // clean up the waiting set for the following tests
  });
});

it("versucht es nach einem Schreibfehler von selbst wieder und nennt die Datei so lange", () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  writeFileSync(path.join(dir, "voll"), "x");
  const f = new JsonFile<number>(path.join(dir, "voll", "z.json"), { delayMs: 10 });
  f.write(() => 7);
  vi.advanceTimersByTime(20);
  expect([...JsonFile.failingFiles]).toContain("z.json");
  rmSync(path.join(dir, "voll"));
  vi.advanceTimersByTime(JsonFile.retryMs + 20);
  expect(JSON.parse(readFileSync(path.join(dir, "voll", "z.json"), "utf8"))).toBe(7);
  expect([...JsonFile.failingFiles]).not.toContain("z.json");
  log.mockRestore();
  vi.useRealTimers();
});

describe("beschädigte Dateien", () => {
  const copies = (name: string) => readdirSync(dir).filter((f) => f.startsWith(`${name}.invalid-`));
  it("bleiben liegen und werden erst vor dem ersten Schreiben aufbewahrt", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const file = path.join(dir, "kaputt.json");
    writeFileSync(file, '[{"address": 3, "na');
    const f = new JsonFile<number[]>(file, { delayMs: 60_000 });
    expect(f.read()).toBeUndefined();
    expect(f.damaged).toBe(true);
    expect(JsonFile.damagedFiles.has("kaputt.json")).toBe(true);
    expect(copies("kaputt.json")).toHaveLength(0);
    f.write(() => [1]); f.flush();
    f.write(() => [2]); f.flush();
    expect(copies("kaputt.json")).toHaveLength(1);
    expect(readFileSync(path.join(dir, copies("kaputt.json")[0]!), "utf8")).toBe('[{"address": 3, "na');
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([2]);
    log.mockRestore();
  });
  it("gilt für jeden Speicher, auch bei lesbarem, aber falschem Inhalt", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = (n: string) => path.join(dir, n);
    writeFileSync(p("g.json"), "{kaputt"); new Garage(p("g.json")).upsert(3, { source: "manual" });
    writeFileSync(p("c.json"), '{"a":1}'); new CameraStore(p("c.json")).save({ name: "x", url: "http://192.168.0.9/x.jpg", kind: "snapshot" } as never);
    writeFileSync(p("k.json"), '{"abc":{}}'); new CalibrationStore(p("k.json")).setPoint(3, 87, { step: 20, cmPerSec: 5 });
    writeFileSync(p("h.json"), "{}"); new EventLog(p("h.json")).add("system", "x");
    JsonFile.flushPending();
    for (const n of ["g.json", "c.json", "k.json", "h.json"]) expect(copies(n), n).toHaveLength(1);
    writeFileSync(p("u.json"), '[{"id":"x"}]');
    expect(new UserStore(p("u.json")).damaged).toBe(true);
    expect(new UserStore(p("fehlt.json")).damaged).toBe(false);
    log.mockRestore();
  });
});
