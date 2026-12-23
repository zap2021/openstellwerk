import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Light, Scenery, SceneryObject } from "@openstellwerk/scenery";
import type { LightingView, LightView } from "./api";
import { api } from "./api";
import { LatestPatch, Newest, countText, lightLabel, loadInTime, places, statusText } from "./light-data";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Ladevorgänge, die der Test selbst beendet. */
function loader() {
  const open: { done: (v: string) => void; fail: (e: Error) => void }[] = [];
  const got: string[] = [];
  let started = 0;
  const newest = new Newest<string>(() => { started++; return new Promise((done, fail) => open.push({ done, fail })); }, (v) => got.push(v));
  return { newest, open, got, started: () => started };
}

describe("Newest", () => {
  it("lädt nach drei weiteren Nummern während des Ladens genau einmal nach", async () => {
    const { newest, open, got, started } = loader();
    newest.want(1);
    newest.want(2); newest.want(3); newest.want(4);
    expect(started()).toBe(1); // nie zwei gleichzeitig
    open[0]!.done("alt");
    await tick();
    expect(started()).toBe(2);
    open[1]!.done("neu");
    await tick();
    expect(started()).toBe(2);
    expect(got).toEqual(["alt", "neu"]);
  });
  it("lädt dieselbe Nummer nicht noch einmal und ohne Nummer gar nicht", async () => {
    const { newest, open, started } = loader();
    newest.want(undefined);
    expect(started()).toBe(0);
    newest.want(1); newest.want(1);
    open[0]!.done("a");
    await tick();
    newest.want(1); newest.want(undefined);
    expect(started()).toBe(1);
  });
  it("lädt auch bei einer kleineren Nummer neu (Sicherung zurückgespielt)", async () => {
    const { newest, open, started } = loader();
    newest.want(9);
    open[0]!.done("a");
    await tick();
    newest.want(3);
    expect(started()).toBe(2);
  });
  it("versucht es nach einem Fehler bei der nächsten Nachfrage wieder, nicht in einer Schleife", async () => {
    const { newest, open, got, started } = loader();
    newest.want(1);
    open[0]!.fail(new Error("weg"));
    await tick();
    expect(started()).toBe(1);
    newest.want(1);
    expect(started()).toBe(2);
    open[1]!.done("da");
    await tick();
    expect(got).toEqual(["da"]);
  });
});

const object = (id: string, o: Partial<SceneryObject> = {}): SceneryObject => ({ id, levelId: "oben", kind: "house", x: 0, y: 0, z: 0, rot: 0, w: 10, d: 10, ...o });
const light = (id: string, objectId: string): Light => ({ id, objectId, name: id });
const scenery = (objects: SceneryObject[], lights: Light[]): Scenery => ({ rev: 1, board: { w: 300, d: 150 }, levels: [{ id: "oben", name: "Oben", z: 0 }], terrain: [], tracks: [], objects, lights });
const view = (lights: Record<string, Partial<LightView>>): LightingView =>
  ({ rev: 1, devices: [], lights: Object.fromEntries(Object.entries(lights).map(([id, v]) => [id, { on: false, bri: 80, status: "ok", ...v }])) });

describe("places", () => {
  it("nennt nur Objekte mit Lichtern, nach Name, und zählt gewünschte und bestätigte Lichter getrennt", () => {
    const s = scenery(
      [object("r", { name: "Rathaus" }), object("t", { kind: "tree", name: "Ahorn" }), object("a", { name: "Ärztehaus" }), object("h10", { name: "Haus 10" }), object("h2", { name: "Haus 2" })],
      [light("r1", "r"), light("r2", "r"), light("r3", "r"), light("a1", "a"), light("x", "h10"), light("y", "h2")],
    );
    const got = places(s, view({ r1: { on: true }, r2: { on: true, status: "offline" }, r3: {}, a1: {}, x: {}, y: {} }));
    expect(got.map((p) => p.object.name)).toEqual(["Ärztehaus", "Haus 2", "Haus 10", "Rathaus"]);
    expect(got[3]).toMatchObject({ on: 2, lit: 1, lights: [{ light: { id: "r1" } }, { light: { id: "r2" } }, { light: { id: "r3" } }] });
  });
  it("meldet nicht erreichbare, gestörte und doppelt belegte Lichter als Problem, nicht angeschlossene nicht", () => {
    const problem = (v: Partial<LightView>) => places(scenery([object("r")], [light("a", "r"), light("b", "r")]), view({ a: {}, b: v }))[0]!.problem;
    expect(problem({ status: "offline" })).toBe("nicht erreichbar");
    expect(problem({ status: "error", message: "Das Gerät hat nur 60 LEDs" })).toBe("Das Gerät hat nur 60 LEDs");
    expect(problem({ status: "conflict" })).toBe("Adresse belegt");
    expect(problem({ status: "none" })).toBeUndefined();
    expect(problem({ status: "ok" })).toBeUndefined();
  });
  it("lässt Lichter aus, deren Zustand noch nicht geladen ist", () => {
    const s = scenery([object("r"), object("n")], [light("a", "r"), light("neu", "r"), light("neu2", "n")]);
    expect(places(s, view({ a: { on: true } }))).toMatchObject([{ object: { id: "r" }, on: 1, lights: [{ light: { id: "a" } }] }]);
  });
});

describe("Zählung am Haus", () => {
  const house = (...views: Partial<LightView>[]) => places(
    scenery([object("r")], views.map((_, i) => light(`l${i}`, "r"))), view(Object.fromEntries(views.map((v, i) => [`l${i}`, v]))))[0]!;
  it("zählt nur bestätigte Räume als an und nennt die übrigen gewünschten", () => {
    const p = house({ on: true }, { on: true }, { on: true, status: "offline" }, {}, { status: "offline" });
    expect(p).toMatchObject({ on: 3, lit: 2 });
    expect(countText(p)).toBe("2 von 5 an, 1 soll an");
  });
  it("bleibt kurz, wenn alles bestätigt ist", () => {
    expect(countText(house({ on: true }, {}))).toBe("1 von 2 an");
    expect(countText(house({}, { status: "offline" }))).toBe("0 von 2 an");
  });
  it("lässt ein Haus ohne bestätigten Raum nicht leuchten", () => {
    for (const status of ["none", "offline", "error", "conflict"] as const) {
      const p = house({ on: true, status });
      expect(p.lit, status).toBe(0);
      expect(countText(p)).toBe("0 von 1 an, 1 soll an");
    }
  });
});

describe("LatestPatch", () => {
  type Patch = { on?: boolean; bri?: number };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  /** Anfragen, die der Test selbst beantwortet. */
  function sender() {
    const sent: { patch: Patch; at: number; done: () => void; fail: () => void }[] = [];
    const queue = new LatestPatch<Patch>(100, () => Date.now());
    const send = (patch: Patch) => new Promise<void>((done, fail) => { sent.push({ patch, at: Date.now(), done, fail: () => fail(new Error("weg")) }); });
    return { sent, push: (p: Patch) => queue.push(p, send) };
  }

  it("LED suchen: bei langsamer Anfrage wartet nur die zuletzt gewählte LED und geht danach allein raus", async () => {
    const sent: { led: number; done: () => void }[] = [];
    const queue = new LatestPatch<{ led: number }>(0, () => Date.now());
    const send = ({ led }: { led: number }) => new Promise<void>((done) => sent.push({ led, done }));
    for (const led of [1, 2, 3, 4]) queue.push({ led }, send);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent.map((s) => s.led)).toEqual([1]);
    sent[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.led)).toEqual([1, 4]);
  });

  it("schickt bei langsamer erster Anfrage nach zehn Werten genau zwei, die zweite mit dem letzten Wert", async () => {
    const { sent, push } = sender();
    for (let bri = 1; bri <= 10; bri++) { push({ bri }); await vi.advanceTimersByTimeAsync(50); }
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent.map((s) => s.patch)).toEqual([{ bri: 1 }]); // nie zwei gleichzeitig
    sent[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.patch)).toEqual([{ bri: 1 }, { bri: 10 }]);
    sent[1]!.done();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(2);
  });
  it("verliert weder Schalten noch Helligkeit, wenn beides wartet", async () => {
    const { sent, push } = sender();
    push({ bri: 50 });
    push({ on: true }); push({ bri: 60 }); push({ on: false }); push({ bri: 70 });
    sent[0]!.done();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.map((s) => s.patch)).toEqual([{ bri: 50 }, { on: false, bri: 70 }]);
  });
  it("hält 100 ms Abstand, auch wenn der Server sofort antwortet", async () => {
    const { sent, push } = sender();
    push({ bri: 1 });
    sent[0]!.done();
    await vi.advanceTimersByTimeAsync(10);
    push({ bri: 2 }); push({ bri: 3 });
    await vi.advanceTimersByTimeAsync(89);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.map((s) => s.patch)).toEqual([{ bri: 1 }, { bri: 3 }]);
    expect(sent[1]!.at - sent[0]!.at).toBe(100);
  });
  it("schickt nach einem Fehler den wartenden und jeden neuen Wert", async () => {
    const { sent, push } = sender();
    push({ bri: 1 }); push({ bri: 2 });
    sent[0]!.fail();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent.at(-1)!.patch).toEqual({ bri: 2 });
    sent[1]!.fail();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(2); // der gescheiterte Wert wird nicht wiederholt
    push({ bri: 3 });
    expect(sent.at(-1)!.patch).toEqual({ bri: 3 });
  });
});

describe("Texte am Licht", () => {
  const v = (o: Partial<LightView>): LightView => ({ on: true, bri: 80, status: "ok", ...o });
  it("sagt „an“ nur, wenn das Gerät es bestätigt", () => {
    expect(lightLabel(v({}))).toBe("an");
    for (const status of ["none", "offline", "conflict", "error"] as const) expect(lightLabel(v({ status }))).toBe("soll an");
    expect(lightLabel(v({ on: false }))).toBe("aus");
    expect(lightLabel(v({ on: false, status: "offline" }))).toBe("aus");
  });
  it("nennt den Grund", () => {
    expect(statusText(v({}))).toBeUndefined();
    expect(statusText(v({ status: "none" }))).toBe("nicht angeschlossen");
    expect(statusText(v({ status: "offline", message: "Gleisspannung aus" }))).toBe("Gleisspannung aus");
    expect(statusText(v({ status: "offline" }))).toBe("nicht erreichbar");
    expect(statusText(v({ status: "error" }))).toBe("gestört");
  });
});

describe("Laden vom Server", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Antwortet nie; endet nur durch Abbrechen. */
  const hanging = () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_ok, fail) => {
      signals.push(init.signal!);
      init.signal!.addEventListener("abort", () => fail(new DOMException("weg", "AbortError")));
    }));
    return signals;
  };

  it("bricht eine hängende Anfrage nach der Zeitgrenze wirklich ab", async () => {
    const signals = hanging();
    await expect(loadInTime("/api/scenery", undefined, 20)).rejects.toThrow("Der Server antwortet nicht.");
    expect(signals.map((s) => s.aborted)).toEqual([true]);
  });

  it("bricht beim Verlassen der Seite ab", async () => {
    const signals = hanging(), page = new AbortController();
    const load = loadInTime("/api/scenery", page.signal, 60_000);
    page.abort();
    await expect(load).rejects.toThrow();
    expect(signals[0]!.aborted).toBe(true);
  });

  it("nimmt eine abgeschnittene Antwort nicht als leeren Plan", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"rev":3,"lig', { status: 200 }));
    await expect(api("GET", "/api/scenery")).rejects.toThrow(/nicht vollständig/);
  });
});

it("sagt, was noch nicht bestätigt ist", () => {
  const view = (on: boolean): LightView => ({ on, bri: 80, status: "pending" });
  expect([lightLabel(view(true)), lightLabel(view(false)), statusText(view(true))]).toEqual(["soll an", "soll aus", undefined]);
});
