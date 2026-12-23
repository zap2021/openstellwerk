import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, sendEmergencyStop } from "./api";
import { Trailing, isCommand, learnClock, resetClock, stamp } from "./command";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetClock(); });

describe("Trailing (Fahrregler)", () => {
  it("sendet den letzten Wert auch, wenn der Finger liegen bleibt", () => {
    const sent: number[] = [];
    const t = new Trailing<number>((v) => sent.push(v), 100, () => Date.now());
    t.push(100); t.push(71); t.push(20); t.push(0);
    expect(sent).toEqual([100]);
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual([100, 0]);
  });
  it("sendet beim Loslassen sofort und nach dem Verwerfen nichts mehr", () => {
    const sent: number[] = [];
    const t = new Trailing<number>((v) => sent.push(v), 100, () => Date.now());
    t.push(1); t.push(2); t.flush();
    expect(sent).toEqual([1, 2]);
    t.push(3); t.cancel();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([1, 2]);
  });
});

describe("Stempel", () => {
  it("zählt hoch und schätzt die Serverzeit nach dem schnellsten Herzschlag", () => {
    expect(stamp()).toBeUndefined();
    learnClock({ epoch: "e", at: 5000 }, 1000); // 4000 voraus
    learnClock({ epoch: "e", at: 6000 }, 5000); // kam 3 s verspätet an
    const [a, b] = [stamp(7000)!.split("."), stamp(7000)!.split(".")];
    expect(a.slice(2)).toEqual(["e", "11000"]);
    expect(Number(b[1])).toBe(Number(a[1]) + 1);
    learnClock({ epoch: "neu", at: 10 }, 8000);
    expect(stamp(8005)).toMatch(/\.neu\.15$/);
  });
  it("gilt für Bedienbefehle, nicht für lange Vorgänge", () => {
    for (const u of ["/api/estop", "/api/loco/3/drive", "/api/power", "/api/layout/route/r1/run", "/api/journeys", "/api/lights/l1", "/api/lights", "/api/lighting/off", "/api/scenery/objects/h1/lights"]) expect(isCommand("POST", u), u).toBe(true);
    for (const u of ["/api/connect", "/api/update/install", "/api/backup/restore", "/api/garage/scan", "/api/login", "/api/light-devices/test", "/api/light-devices/d1/identify"]) expect(isCommand("POST", u), u).toBe(false);
  });
});

describe("Befehle ohne Antwort", () => {
  const hang = () => vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_, reject) => { init!.signal!.addEventListener("abort", () => reject(new DOMException("x", "AbortError"))); }));
  it("melden nach vier Sekunden einen Fehler", async () => {
    vi.stubGlobal("fetch", hang());
    const p = expect(api("POST", "/api/loco/3/drive", { speed: 1 })).rejects.toThrow(/antwortet nicht/);
    await vi.advanceTimersByTimeAsync(4000);
    await p;
  });
  it("Nothalt wird wiederholt, bis er ankommt", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("x")).mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", f);
    const p = sendEmergencyStop();
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    expect(f).toHaveBeenCalledTimes(2);
  });
});
