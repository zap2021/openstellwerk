import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INERTIA_SECONDS, isInertia, RampController, type Inertia } from "./ramp.js";

const ADDR = 3;

function setup(opts: { inertia?: Inertia; speed?: number } = {}) {
  const state = { inertia: "inertia" in opts ? opts.inertia : ("reise" as Inertia | undefined), speed: "speed" in opts ? opts.speed : (0 as number | undefined) };
  const sent: number[] = [];
  const send = vi.fn((_a: number, s: number, _f: boolean) => { sent.push(s); state.speed = s; });
  const changed = vi.fn();
  const ramp = new RampController({ send, currentSpeed: () => state.speed, inertia: () => state.inertia, changed });
  return { ramp, send, sent, changed, state };
}

/** Sekunden in Takten (250 ms) vorspulen und die Dauer bis zum Ende der Rampe messen. */
function runToEnd(ramp: RampController, maxSec = 200): number {
  let t = 0;
  while (Object.keys(ramp.targets()).length && t < maxSec) { vi.advanceTimersByTime(250); t += 0.25; }
  return t;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("RampController", () => {
  it("Konstanten und isInertia", () => {
    expect(INERTIA_SECONDS).toEqual({ rangier: 15, reise: 40, gueter: 70 });
    expect(isInertia("reise")).toBe(true);
    expect(isInertia("foo")).toBe(false);
    expect(isInertia(undefined)).toBe(false);
  });

  it("ohne Trägheit sendet request sofort das Ziel", () => {
    const { ramp, send } = setup({ inertia: undefined });
    ramp.request(ADDR, 80, true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 80, true);
    expect(ramp.targets()).toEqual({});
  });

  it("reise: von 0 auf 126 dauert etwa 40–48 s, monoton steigend, endet genau auf 126, sendet nie zweimal dieselbe Stufe nacheinander", () => {
    const { ramp, sent } = setup();
    ramp.request(ADDR, 126, true);
    expect(ramp.targets()).toEqual({ [ADDR]: 126 });
    const t = runToEnd(ramp);
    expect(t).toBeGreaterThanOrEqual(40);
    expect(t).toBeLessThanOrEqual(48);
    expect(sent.at(-1)).toBe(126);
    for (let i = 1; i < sent.length; i++) expect(sent[i]!).toBeGreaterThan(sent[i - 1]!);
    expect(ramp.targets()).toEqual({});
  });

  it("anfahren ist anfangs flacher als später", () => {
    const early = setup();
    early.ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(2000);
    const earlyGain = early.state.speed! - 0;

    const late = setup({ speed: 100 });
    late.ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(2000);
    const lateGain = late.state.speed! - 100;
    expect(earlyGain).toBeLessThan(lateGain);
  });

  it("abbremsen auf 0 dauert etwa die halbe Zeit des Beschleunigens; Abbremsen auf 40 nutzt die normale Rate", () => {
    const up = setup({ speed: 0 });
    up.ramp.request(ADDR, 100, true);
    const tUp = runToEnd(up.ramp);

    const down = setup({ speed: 100 });
    down.ramp.request(ADDR, 0, true);
    const tDown = runToEnd(down.ramp);
    expect(tDown).toBeGreaterThan(tUp * 0.35);
    expect(tDown).toBeLessThan(tUp * 0.65);

    // 100 -> 40 mit normaler Rate: gleiche Rate wie beim Hochfahren in diesem Bereich (rate(s) bei s≈70..100 ≈ 1,2 · base · ...)
    const slow = setup({ speed: 100 });
    slow.ramp.request(ADDR, 40, true);
    vi.advanceTimersByTime(2000);
    const slowDrop = 100 - slow.state.speed!;
    const fast = setup({ speed: 100 });
    fast.ramp.request(ADDR, 0, true);
    vi.advanceTimersByTime(2000);
    const fastDrop = 100 - fast.state.speed!;
    expect(fastDrop).toBeGreaterThan(slowDrop * 1.7);
    expect(fastDrop).toBeLessThan(slowDrop * 2.3);
  });

  it("Zielwechsel mitten in der Rampe setzt von der aktuellen Stufe fort", () => {
    const { ramp, sent } = setup();
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(10_000);
    const mid = sent.at(-1)!;
    expect(mid).toBeGreaterThan(5);
    ramp.request(ADDR, 60, true);
    vi.advanceTimersByTime(250);
    // max. Rate: base·1,5 = 4,725 Stufen/s (reise) → 1,18 je Takt → aufgerundet 2
    expect(Math.abs(sent.at(-1)! - mid)).toBeLessThanOrEqual(2);
    for (let i = 1; i < sent.length; i++) expect(Math.abs(sent[i]! - sent[i - 1]!)).toBeLessThanOrEqual(2);
    runToEnd(ramp);
    expect(sent.at(-1)).toBe(60);
  });

  it("unbekannte aktuelle Geschwindigkeit: sendet direkt", () => {
    const { ramp, send } = setup({ speed: undefined });
    ramp.request(ADDR, 90, true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 90, true);
    expect(ramp.targets()).toEqual({});
  });

  it("Richtungswechsel hebt die Rampe auf und sendet direkt", () => {
    const { ramp, send } = setup();
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(3000);
    send.mockClear();
    ramp.request(ADDR, 50, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 50, false);
    expect(ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("Richtungswechsel ohne laufende Rampe bei Fahrt sendet direkt; im Stand wird angerampt", () => {
    const state = { speed: 60, forward: true };
    const send = vi.fn((_a: number, s: number, f: boolean) => { state.speed = s; state.forward = f; });
    const ramp = new RampController({ send, currentSpeed: () => state.speed, currentForward: () => state.forward, inertia: () => "reise" });
    ramp.request(ADDR, 80, false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 80, false);
    expect(ramp.targets()).toEqual({});

    state.speed = 0;
    send.mockClear();
    ramp.request(ADDR, 80, true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 0, true); // nur die Richtung bei Stufe 0
    expect(ramp.targets()).toEqual({ [ADDR]: 80 });
    ramp.cancelAll();
  });

  it("observe: Echo der eigenen (auch vorletzten) Stufe hebt die Rampe nicht auf", () => {
    const { ramp, sent } = setup({ inertia: "rangier" });
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(3000);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    ramp.observe(ADDR, sent.at(-1)!, true);
    ramp.observe(ADDR, sent.at(-2)!, true); // Echo kommt verzögert
    expect(ramp.targets()).toEqual({ [ADDR]: 126 });
    ramp.cancelAll();
  });

  it("observe: fremde Stufe (Handregler Stopp) hebt die Rampe auf, danach kein send mehr", () => {
    const { ramp, send, sent } = setup({ inertia: "rangier" });
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(3000);
    expect(sent.at(-1)!).toBeGreaterThan(3);
    send.mockClear();
    ramp.observe(ADDR, 0, true);
    expect(ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(send).not.toHaveBeenCalled();
  });

  it("observe: gemeldeter Halt gilt auch in der ersten Anfahrstufe (nicht als altes Echo der Stufe 0)", () => {
    const { ramp, send, sent } = setup({ inertia: "rangier" });
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(250);
    expect(sent.filter((x) => x > 0).length).toBe(1); // erst eine Stufe über 0 gesendet, prevSent ist noch 0
    send.mockClear();
    ramp.observe(ADDR, 0, true);
    expect(ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(send).not.toHaveBeenCalled();
  });

  it("observe: fremder Richtungswechsel hebt die Rampe auf", () => {
    const { ramp, send, sent } = setup({ inertia: "rangier" });
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(3000);
    send.mockClear();
    ramp.observe(ADDR, sent.at(-1)!, false);
    expect(ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(send).not.toHaveBeenCalled();
  });

  it("observe ohne laufende Rampe tut nichts", () => {
    const { ramp, send } = setup();
    ramp.observe(ADDR, 50, false);
    expect(send).not.toHaveBeenCalled();
    expect(ramp.targets()).toEqual({});
  });

  it("Richtungswechsel während einer Rampe bei Stufe 0 startet eine neue Rampe in der neuen Richtung", () => {
    const { ramp, send } = setup({ speed: 0, inertia: "gueter" });
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(250); // pos > 0, aber trunc(pos) === 0
    send.mockClear();
    ramp.request(ADDR, 60, false);
    expect(ramp.targets()).toEqual({ [ADDR]: 60 });
    expect(send.mock.calls.every(([, s]) => s === 0)).toBe(true); // höchstens Richtung bei Stufe 0 setzen
    vi.advanceTimersByTime(3000);
    expect(send.mock.calls.at(-1)![1]).toBeGreaterThan(0);
    expect(send.mock.calls.at(-1)![2]).toBe(false);
    ramp.cancelAll();
  });

  it("Rampe aus dem Stand in neue Richtung setzt die Richtung sofort bei Stufe 0", () => {
    const state = { speed: 0, forward: true };
    const send = vi.fn((_a: number, s: number, f: boolean) => { state.speed = s; state.forward = f; });
    const ramp = new RampController({ send, currentSpeed: () => state.speed, currentForward: () => state.forward, inertia: () => "reise" });
    ramp.request(ADDR, 80, false);
    expect(send).toHaveBeenCalledWith(ADDR, 0, false);
    expect(ramp.targets()).toEqual({ [ADDR]: 80 });
    ramp.observe(ADDR, 0, false); // Echo
    expect(ramp.targets()).toEqual({ [ADDR]: 80 });
    ramp.cancelAll();
  });

  it("Ziel 0 bei Stufe 0 sendet direkt", () => {
    const { ramp, send } = setup({ speed: 0 });
    ramp.request(ADDR, 0, true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(ADDR, 0, true);
    expect(ramp.targets()).toEqual({});
  });

  it("direct und cancel stoppen den Takt, targets() leer, danach kein send mehr", () => {
    const a = setup();
    a.ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(2000);
    a.send.mockClear();
    a.ramp.direct(ADDR, 0, true);
    expect(a.send).toHaveBeenCalledWith(ADDR, 0, true);
    expect(a.ramp.targets()).toEqual({});
    a.send.mockClear();
    vi.advanceTimersByTime(5000);
    expect(a.send).not.toHaveBeenCalled();

    const b = setup();
    b.ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(2000);
    b.ramp.cancel(ADDR);
    b.send.mockClear();
    expect(b.ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(b.send).not.toHaveBeenCalled();

    const c = setup();
    c.ramp.request(ADDR, 126, true);
    c.ramp.request(ADDR + 1, 126, true);
    c.ramp.cancelAll();
    c.send.mockClear();
    expect(c.ramp.targets()).toEqual({});
    vi.advanceTimersByTime(5000);
    expect(c.send).not.toHaveBeenCalled();
  });

  it("send wirft: Rampe endet ohne Ausnahme", () => {
    const { ramp, send, changed } = setup();
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(1000);
    send.mockImplementation(() => { throw new Error("getrennt"); });
    expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
    expect(ramp.targets()).toEqual({});
    const calls = send.mock.calls.length;
    vi.advanceTimersByTime(5000);
    expect(send.mock.calls.length).toBe(calls);
    expect(changed).toHaveBeenCalled();
  });

  it("changed wird bei Start und Ende der Rampe gerufen", () => {
    const { ramp, changed } = setup();
    ramp.request(ADDR, 30, true);
    expect(changed).toHaveBeenCalledTimes(1);
    runToEnd(ramp);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("eigener Takt über den Konstruktor", () => {
    const send = vi.fn();
    const ramp = new RampController({ send, currentSpeed: () => 0, inertia: () => "rangier" }, 100);
    ramp.request(ADDR, 126, true);
    vi.advanceTimersByTime(1000);
    expect(send.mock.calls.length).toBeGreaterThan(0);
    ramp.cancelAll();
  });
});

it("hält verspätete Meldungen eigener Stufen nicht für einen fremden Regler, eine nie gesendete schon", () => {
  vi.useFakeTimers();
  const sent: number[] = [];
  const r = new RampController({ send: (_a, s) => { sent.push(s); }, currentSpeed: () => 100, currentForward: () => true, inertia: () => "rangier" });
  r.request(3, 0, true);
  vi.advanceTimersByTime(1500);
  expect(sent.length).toBeGreaterThan(3);
  r.observe(3, sent[0]!, true); // 1,25 s alt
  expect(r.targets()).toEqual({ 3: 0 });
  r.observe(3, 115, true);
  expect(r.targets()).toEqual({});
  vi.useRealTimers();
});
