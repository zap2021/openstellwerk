import { describe, expect, it } from "vitest";
import { VISION_LIMITS, VisionEval, type Zone } from "./vision-eval.js";

const zone = (id: string, cameraId = "cam", extra: Partial<Zone> = {}): Zone =>
  ({ id, name: id, cameraId, mode: "occupancy", polygon: [[0, 0], [1, 0], [1, 1]], ...extra });

/** Was der Broker zuletzt an config zugestellt hat, je Quelle. */
const inbox = new WeakMap<VisionEval, Map<string, number>>();
/** Holt fällige configs ab und stellt sie ohne Verzögerung zu. */
function deliver(ev: VisionEval, now: number) {
  const box = inbox.get(ev) ?? new Map<string, number>();
  inbox.set(ev, box);
  const due = ev.takeConfigs(now);
  for (const c of due) box.set(c.source, c.revision);
  return due.map((c) => c.source);
}

/** Eine Kamera-Software mit eigener Uhr und laufender Nummer. Vorgabe: ein Report mit Zone „a“. */
class Device {
  seq = 0;
  constructor(readonly ev: VisionEval, readonly name = "decke", readonly session = "s1", readonly cam = "cam", readonly start = 0) {}
  status(now: number, extra: object = {}) {
    const errors = this.ev.status(this.name, { type: "status", online: true, version: 1, software: "test 1", session: this.session, cameras: [this.cam], ...extra }, now);
    deliver(this.ev, now);
    return errors;
  }
  raw(now: number, zones: unknown, extra: object = {}) {
    return { type: "report", session: this.session, seq: ++this.seq, uptimeMs: now - this.start, revision: inbox.get(this.ev)?.get(this.name) ?? 0, cameras: [{ id: this.cam, ok: true, ageMs: 300 }], zones, ...extra };
  }
  report(now: number, zones: unknown, extra: object = {}, retained = false) {
    const codes = this.ev.report(this.name, this.raw(now, zones, extra), retained, now).map((e) => e.code);
    deliver(this.ev, now);
    return codes;
  }
}

/** Leitung mit fester Verzögerung in beide Richtungen: alle `every` ms ein Report, Rückgabe je Report der Zustand von „a“. */
function line(ev: VisionEval, o: { from: number; to: number; up: number; down?: number; every?: number; zones?: unknown; seq?: number; clock?: (t: number) => number }) {
  const queue: { at: number; run: () => void }[] = [];
  let revision = inbox.get(ev)?.get("decke") ?? 0;
  let seq = o.seq ?? 100;
  const states: (boolean | undefined)[] = [];
  const sent: number[] = [];
  for (let t = o.from; t <= o.to; t += 50) {
    for (const m of queue.filter((m) => m.at <= t)) m.run();
    queue.splice(0, queue.length, ...queue.filter((m) => m.at > t));
    for (const c of ev.takeConfigs(t)) { sent.push(t); queue.push({ at: t + (o.down ?? 0), run: () => { revision = c.revision; } }); }
    if ((t - o.from) % (o.every ?? 500) === 0) {
      const raw = { type: "report", session: "s1", seq: ++seq, uptimeMs: (o.clock ?? ((x) => x))(t), revision, cameras: [{ id: "cam", ok: true, ageMs: 100 }], zones: o.zones ?? seen("free") };
      queue.push({ at: t + o.up, run: () => { ev.report("decke", raw, false, t + o.up); } });
    }
    ev.tick(t);
    states.push(ev.zones()[0].occupied);
  }
  return { states, sent };
}

const seen = (state: string, confidence = 0.95, extra: object = {}) => [{ id: "a", state, confidence, basis: "seen", ...extra }];
const occ = (ev: VisionEval, id = "a") => ev.zones().find((z) => z.id === id)?.occupied;
const locos = (ev: VisionEval, id = "a") => ev.zones().find((z) => z.id === id)?.locos;

function setup(zones: Zone[] = [zone("a")]) {
  const ev = new VisionEval(1000);
  ev.setConfig(zones, new Set([3, 23]));
  const dev = new Device(ev);
  dev.status(0);
  return { ev, dev };
}
/** Eingespielte Quelle: Zone „a“ ist ab t = 10 000 frei beziehungsweise belegt, der letzte Report kam bei 10 000. */
function settled(state: "free" | "occupied", zones?: Zone[]) {
  const s = setup(zones);
  for (let t = 0; t <= 10_000; t += 1000) s.dev.report(t, (zones ?? [zone("a")]).map((z) => ({ id: z.id, state, confidence: 0.95, basis: "seen" })));
  expect(occ(s.ev)).toBe(state === "occupied");
  return s;
}

describe("Belegt", () => {
  it("wirkt sofort, bei jeder Sicherheit und jeder Grundlage", () => {
    for (const z of [seen("occupied", 0), seen("occupied", 0.5, { basis: "tracked" }), [{ id: "a", state: "occupied" }]]) {
      const { ev, dev } = setup();
      expect(occ(ev)).toBeUndefined();
      expect(dev.report(0, z)).toEqual([]);
      expect(occ(ev)).toBe(true);
    }
    const { ev, dev } = settled("free");
    dev.report(10_100, seen("occupied", 0));
    expect(occ(ev)).toBe(true);
  });

  it("bleibt bei belegt–frei–belegt im Wechsel von 300 ms", () => {
    const { ev, dev } = settled("occupied");
    for (let i = 1; i <= 40; i++) {
      dev.report(10_000 + i * 300, seen(i % 2 ? "free" : "occupied"));
      ev.tick(10_000 + i * 300 + 150);
      expect(occ(ev)).toBe(true);
    }
  });
});

describe("Frei", () => {
  it("gilt nach 1 s ununterbrochener Meldung, vorher bleibt belegt", () => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, seen("free", 0.9));
    dev.report(11_999, seen("free", 0.9));
    expect(occ(ev)).toBe(true);
    dev.report(12_000, seen("free", 0.9));
    expect(occ(ev)).toBe(false);
  });

  it("entsteht nie durch Zeitablauf, nur durch einen weiteren Report", () => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, seen("free"));
    ev.tick(13_999);
    expect(occ(ev)).toBe(true);
    ev.tick(14_000);
    expect(occ(ev)).toBeUndefined();
  });

  it("verträgt eine Lücke knapp unter 3 s", () => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, seen("free"));
    dev.report(13_999, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("beginnt nach jeder anderen Meldung von vorn", () => {
    for (const other of [seen("occupied"), seen("unknown"), seen("free", 0.899)]) {
      const { ev, dev } = settled("occupied");
      dev.report(11_000, seen("free"));
      dev.report(11_500, other);
      dev.report(12_400, seen("free"));
      expect(occ(ev)).toBe(true);
      dev.report(13_400, seen("free"));
      expect(occ(ev)).toBe(false);
    }
  });

  it("braucht auch auf der Uhr des Geräts 1 s Abstand", () => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, seen("free"));
    dev.report(12_000, seen("free"), { uptimeMs: 11_100 });
    expect(occ(ev)).toBe(true);
    dev.report(12_100, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("braucht auch hier 1 s Abstand: zwei zugleich eintreffende Reports genügen nicht", () => {
    const { ev, dev } = settled("occupied");
    dev.report(12_000, seen("free"), { uptimeMs: 11_000 });
    dev.report(12_000, seen("free"));
    expect(occ(ev)).toBe(true);
  });

  it("beginnt von vorn, wenn dazwischen ein Report verworfen wurde", () => {
    for (const bad of [{ revision: 7 }, { uptimeMs: 1000 }, { cameras: "x" }]) {
      const { ev, dev } = settled("occupied");
      dev.report(11_000, seen("free"));
      expect(dev.report(11_500, seen("occupied"), bad)).toHaveLength(1);
      dev.report(12_000, seen("free"));
      expect(occ(ev)).toBe(true);
    }
  });
});

describe("Frei: was die Folge unterbricht", () => {
  it("ein überholter Report, der belegt enthält", () => {
    const { ev, dev } = setup();
    const at = (now: number, seq: number, uptimeMs: number, state: string) => dev.report(now, seen(state), { seq, uptimeMs });
    at(100, 1, 100, "occupied");
    at(600, 2, 600, "free");
    at(1150, 4, 1100, "free");
    expect(at(1200, 3, 1050, "occupied")).toEqual(["bad_message"]);
    at(1650, 5, 1600, "free");
    expect(occ(ev)).toBe(true);
    at(2150, 6, 2100, "free");
    at(2650, 7, 2600, "free");
    expect(occ(ev)).toBe(false);
  });

  it.each<[string, object, boolean]>([
    ["seq gleich", { seq: 12 }, false], ["fremde session", { session: "s0" }, false], ["gespeichert", {}, true],
    ["alte revision", { revision: 7 }, false], ["verspätet", { uptimeMs: 1000 }, false], ["unlesbar", { cameras: "x" }, false],
  ])("jeder verworfene Report: %s", (_, extra, retained) => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, seen("free"));
    dev.report(11_500, seen("occupied"), extra, retained);
    dev.seq = 100;
    dev.report(12_000, seen("free"));
    expect(occ(ev)).toBe(true);
    dev.report(13_000, seen("free")); // erstes Bild, das sicher jünger ist als der verworfene Report
    expect(occ(ev)).toBe(true);
    dev.report(14_000, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("dasselbe Bild zählt nur einmal", () => {
    const { ev, dev } = settled("occupied");
    const at = (t: number, ageMs: number) => dev.report(t, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs }] });
    for (const [t, age] of [[11_000, 100], [11_500, 600], [12_000, 1100], [12_500, 1600]]) at(t, age);
    expect(occ(ev)).toBe(true);
    at(12_600, 701); // Bild 999 ms nach dem ersten
    expect(occ(ev)).toBe(true);
    at(12_700, 800); // 1000 ms
    expect(occ(ev)).toBe(false);
  });

  it("gesunder Betrieb mit schwankendem Bildalter wird in 1 bis 2 s frei", () => {
    for (const ages of [[300, 900], [900, 300], [300, 900, 900, 900, 900], [900, 300, 500, 700], [300, 700, 900, 600]]) {
      const { ev, dev } = settled("occupied");
      let t = 11_000;
      for (let i = 0; occ(ev) !== false && i < 20; i++, t += 500) dev.report(t, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: ages[i % ages.length] }] });
      expect(t - 500 - 11_000).toBeGreaterThanOrEqual(1000);
      expect(t - 500 - 11_000).toBeLessThanOrEqual(2000);
    }
  });

  it("springt die Geräteuhr im Nachweisfenster zurück, beginnt sie neu und hängt nicht", () => {
    const { ev, dev } = setup();
    dev.report(0, seen("occupied"), { uptimeMs: 500_000 });
    dev.report(500, seen("free"), { uptimeMs: 500_500 });
    dev.report(1000, seen("free"), { uptimeMs: 1000 });
    dev.report(1500, seen("free"), { uptimeMs: 1500 });
    expect(occ(ev)).toBe(true);
    dev.report(2000, seen("free"), { uptimeMs: 2000 });
    expect(occ(ev)).toBe(true);
    dev.report(2500, seen("free"), { uptimeMs: 2500 });
    expect(occ(ev)).toBe(false);
  });
});

describe("Falsches „frei“: Codex-Abläufe", () => {
  /** Ankunft, uptimeMs, Bildalter, Meldung */
  type Row = [now: number, uptimeMs: number, ageMs: number, state: string];
  const play = (dev: Device, rows: Row[]) => rows.map(([now, uptimeMs, ageMs, state]) => { dev.report(now, seen(state), { uptimeMs, cameras: [{ id: "cam", ok: true, ageMs }] }); return occ(dev.ev); });

  it("1: freie Bilder von vor der Belegtmeldung machen nichts frei", () => {
    const { dev } = setup();
    expect(play(dev, [[1500, 1500, 0, "occupied"], [1600, 1600, 1500, "free"], [2100, 2100, 1500, "free"], [2600, 2600, 1500, "free"]])).toEqual([true, true, true, true]);
    // Ab hier sind die Bilder jünger als das mit dem Zug.
    expect(play(dev, [[3100, 3100, 1500, "free"], [3600, 3600, 1500, "free"], [4100, 4100, 1500, "free"]])).toEqual([true, true, false]);
  });

  it("1: das gilt auch für unsichere Bilder und für Bilder aus verworfenen oder verlorenen Reports", () => {
    const late: Row[] = [[1600, 1600, 1500, "free"], [2100, 2100, 1500, "free"], [2600, 2600, 1500, "free"]];
    const unsure = setup();
    play(unsure.dev, [[500, 500, 0, "unknown"], [1500, 1500, 0, "unknown"], ...late]);
    expect(occ(unsure.ev)).toBeUndefined();
    for (const lose of [(d: Device) => { d.seq++; }, (d: Device) => { d.report(1500, seen("occupied"), { revision: 7 }); }, (d: Device) => { d.report(1500, null); }]) {
      const { ev, dev } = setup();
      dev.report(500, seen("unknown"));
      lose(dev);
      play(dev, late);
      expect(occ(ev)).toBeUndefined();
    }
  });

  it("2: nach dem Letzten Willen zählt kein Report auf die alte revision", () => {
    const { ev, dev } = setup();
    dev.report(0, seen("occupied"));
    ev.status("decke", { online: false }, 1200);
    expect(occ(ev)).toBeUndefined();
    const rest = [dev.raw(1250, seen("free"), { uptimeMs: 100 }), dev.raw(2250, seen("free"), { uptimeMs: 1100 })];
    for (const [i, raw] of rest.entries()) {
      expect(ev.takeConfigs(1200 + i * 1000)).toEqual([]); // erst nach neuem Status
      expect(ev.report("decke", raw, false, 1250 + i * 1000)).toMatchObject([{ code: "bad_message", message: expect.stringMatching(/zuerst ihren Status/) }]);
      expect(occ(ev)).toBeUndefined();
    }
    // Neuer Status: gleiche Sitzung, die Zählung geht weiter, aber nur mit der danach vergebenen revision.
    const old = dev.raw(0, []).revision;
    dev.status(3000);
    expect(dev.report(3100, seen("free"), { revision: old })).toEqual(["stale_revision"]);
    expect(occ(ev)).toBeUndefined();
    for (const t of [3600, 4100, 4600, 5100]) dev.report(t, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("3: eine Lücke in seq unterbricht die Folge, bevor der überholte Report kommt", () => {
    const { ev, dev } = setup();
    const at = (now: number, seq: number, state: string) => { dev.report(now, seen(state), { seq }); return occ(ev); };
    expect([at(0, 1, "free"), at(1000, 3, "free"), at(1050, 2, "occupied")]).toEqual([undefined, undefined, undefined]);
    expect([at(1500, 4, "free"), at(2000, 5, "free"), at(2500, 6, "free")]).toEqual([undefined, undefined, false]);
  });

  it("3: eine schon freie Zone bleibt bei einer Lücke frei, eine belegte belegt", () => {
    for (const state of ["free", "occupied"] as const) {
      const { ev, dev } = settled(state);
      dev.seq += 3;
      dev.report(10_500, seen(state));
      expect(occ(ev)).toBe(state === "occupied");
    }
  });

  it("wird bei zufällig schwankendem Bildalter (300 bis 900 ms) weiter in 1 bis 2 s frei", () => {
    let x = 1;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    for (let n = 0; n < 500; n++) {
      const { ev, dev } = settled("occupied");
      let t = 11_000;
      for (; occ(ev) !== false && t < 20_000; t += 500) dev.report(t, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 300 + 600 * random() }] });
      expect(t - 500 - 11_000).toBeGreaterThanOrEqual(1000);
      expect(t - 500 - 11_000).toBeLessThanOrEqual(2000);
    }
  });
});

describe("Zweite Prüfung: jede Frist hängt an der Bildzeit", () => {
  type Row = [now: number, ageMs: number, state: string];
  const play = (dev: Device, rows: Row[], extra: object = {}) => rows.map(([now, ageMs, state]) => { dev.report(now, seen(state), { cameras: [{ id: "cam", ok: true, ageMs }], ...extra }); return occ(dev.ev); });
  const steady = (dev: Device, from: number, to: number, state: string, ageMs = 300) => { for (let t = from; t <= to; t += 500) play(dev, [[t, ageMs, state]]); };

  it("A: zu alte freie Bilder halten die Frist einer freien Zone nicht auf", () => {
    const { ev, dev } = settled("free");
    expect(play(dev, [[10_500, 0, "unknown"], [11_000, 1000, "free"]])).toEqual([false, false]);
    ev.tick(11_499);
    expect(occ(ev)).toBe(false);
    expect(play(dev, [[11_500, 0, "unknown"], [12_000, 1000, "free"], [12_500, 0, "unknown"]])).toEqual([undefined, undefined, undefined]);
  });

  it("A: ein jüngeres freies Bild beendet die Frist wie bisher", () => {
    const { ev, dev } = settled("free");
    play(dev, [[10_500, 300, "unknown"], [11_000, 300, "free"]]);
    ev.tick(12_000);
    expect(occ(ev)).toBe(false);
  });

  it("frei gilt höchstens 3 s nach dem letzten Bild, das es belegt: verlorene Reports ohne Ende halten nichts frei", () => {
    const { ev, dev } = settled("free");
    for (let t = 10_500; t < 13_000; t += 500) { dev.seq++; play(dev, [[t, 300, "free"]]); expect(occ(ev)).toBe(false); }
    ev.tick(12_999);
    expect(occ(ev)).toBe(false);
    dev.seq++;
    expect(play(dev, [[13_000, 300, "free"]])).toEqual([undefined]);
  });

  it.each(["neue Sitzung", "Letzter Wille", "3 s Schweigen", "Uhr sprang vor"])("B: frei nur aus Bildern nach dem neuen Nachweis: %s", (why) => {
    const { ev, dev } = settled("occupied", [zone("a"), zone("b")]);
    const both = (state: string) => [...seen(state), { ...seen(state)[0], id: "b" }];
    dev.report(11_500, both("occupied"), { cameras: [{ id: "cam", ok: true, ageMs: 0 }] });
    let next = dev, start = 11_600, ahead = 0;
    if (why === "neue Sitzung") { next = new Device(ev, "decke", "s2"); next.status(11_600); }
    if (why === "Letzter Wille") { dev.status(11_600, { online: false }); dev.status(11_600); }
    if (why === "3 s Schweigen") { start = 14_500; ev.tick(start); dev.status(start); start += 100; }
    if (why === "Uhr sprang vor") { ahead = 60_000; dev.report(11_550, [], { uptimeMs: 71_550, cameras: [] }); }
    // Aus dem Puffer der Kamera: Alle Bilder sind älter als das mit den Zügen.
    const old = start + 1000 - 11_500;
    for (const t of [start, start + 500, start + 1000]) {
      next.report(t, both("free"), { uptimeMs: t + ahead, cameras: [{ id: "cam", ok: true, ageMs: Math.min(2000, old) }] });
      expect(ev.zones().map((z) => z.occupied)).not.toContain(false);
    }
    for (let t = start + 1500; t <= start + 3000; t += 500) next.report(t, both("free"), { uptimeMs: t + ahead });
    expect(ev.zones().map((z) => z.occupied)).toEqual([false, false]);
  });

  it("B: das gilt für jede neue revision, denn frei zählen nur Bilder nach ihrem ersten Report", () => {
    const { ev, dev } = settled("occupied");
    play(dev, [[11_000, 300, "free"], [11_500, 300, "free"]]);
    ev.setConfig([zone("a", "cam", { polygon: [[0, 0], [1, 0], [0, 1]] })], new Set());
    deliver(ev, 11_600);
    expect(play(dev, [[11_700, 1500, "free"], [12_200, 1500, "free"], [12_700, 1500, "free"], [13_200, 1500, "free"]])).toEqual([undefined, undefined, undefined, undefined]);
    expect(play(dev, [[13_700, 1500, "free"], [14_200, 1500, "free"], [14_700, 1500, "free"]])).toEqual([undefined, undefined, false]);
  });

  it("B: gesunder Start: frei nach der Sekunde und einem Bildalter", () => {
    for (const [ageMs, want] of [[100, 1500], [300, 1500], [900, 2000], [2000, 3500]] as const) {
      const { ev, dev } = setup();
      let t = 0;
      for (; occ(ev) !== false && t < 9000; t += 500) play(dev, [[t, ageMs, "free"]]);
      expect([ageMs, t - 500]).toEqual([ageMs, want]);
    }
  });

  it("nach 5 s Schweigen geht die neue config erst hinaus, wenn wieder jemand meldet: frei nach 2 s statt 10", () => {
    const { ev, dev } = settled("free");
    for (let t = 10_250; t < 15_000; t += 250) expect(deliver(ev, t)).toEqual([]);
    dev.report(15_000, seen("free")); // nennt noch die alte revision und löst die neue aus
    steady(dev, 15_100, 16_600, "free");
    expect(occ(ev)).toBe(false);
  });

  it("eine Zone, die im Report oder deren Bild fehlte, wird erst durch jüngere Bilder frei", () => {
    for (const [zones, extra] of [[[], {}], [seen("free"), { cameras: [] }], [seen("occupied"), { cameras: [{ id: "cam", ok: false }] }], [seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2500 }] }]] as const) {
      const { ev, dev } = settled("free");
      dev.report(10_500, zones, extra);
      expect(play(dev, [[10_600, 1500, "free"], [11_100, 1500, "free"], [11_600, 1500, "free"], [11_900, 1500, "free"]])).toEqual([undefined, undefined, undefined, undefined]);
      steady(dev, 12_400, 13_400, "free");
      expect(occ(ev)).toBe(false);
    }
  });

  it("übernimmt eine Quelle die Kamera, zählen nur Bilder, die sie danach aufnahm", () => {
    const { ev, dev } = settled("free");
    const two = new Device(ev, "wand", "w1");
    two.status(10_000);
    dev.report(10_500, seen("occupied"), { cameras: [{ id: "cam", ok: true, ageMs: 0 }] });
    const old = (t: number) => two.report(t, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2000 }], uptimeMs: t - 1500 });
    two.report(10_600, [], { cameras: [] });
    for (const t of [13_500, 14_000, 14_500]) { old(t); expect(occ(ev)).toBeUndefined(); }
    // Ein gelöschter Zugang gibt seine Kamera auch nicht früher her.
    const gone = settled("occupied"), heir = new Device(gone.ev, "wand", "w1");
    heir.status(10_000);
    gone.ev.remove("decke");
    expect(heir.report(10_100, seen("free"))).toEqual(["camera_taken"]);
    for (let t = 13_000; t <= 14_500; t += 500) heir.report(t, seen("free"));
    expect(occ(gone.ev)).toBe(false);
  });
});

describe("Bestätigte Lokadresse", () => {
  const named = (confidence = 0.9) => seen("occupied", 1, { locos: [{ address: 3, confidence }] });
  const sure = (ev: VisionEval) => ev.zones()[0]!.locos.find((l) => l.address === 3)?.sure;
  /** Ab 11 000 alle 500 ms genannt. */
  const run = (dev: Device, from: number, to: number) => { for (let t = from; t <= to; t += 500) dev.report(t, named()); };

  it("G: braucht einen gültigen Report mindestens 2 s nach dem ersten, vorher und durch Warten nie", () => {
    const { ev, dev } = settled("occupied");
    dev.report(11_000, named());
    for (const t of [12_000, 13_000, 13_999]) { ev.tick(t); expect(locos(ev)).toEqual([{ address: 3, direction: "unknown" }]); }
    ev.tick(13_999);
    run(dev, 13_000, 13_000);
    expect(locos(ev)).toEqual([{ address: 3, direction: "unknown", sure: true }]);
    const two = settled("occupied");
    run(two.dev, 11_000, 12_500);
    expect(sure(two.ev)).toBeUndefined();
    two.dev.report(12_999, named());
    expect(sure(two.ev)).toBeUndefined();
    two.dev.report(13_000, named());
    expect(sure(two.ev)).toBe(true);
  });

  it.each<[string, (d: Device, t: number) => void]>([
    ["Report ohne sie", (d, t) => d.report(t, seen("occupied"))],
    ["zu unsicher", (d, t) => d.report(t, named(0.79))],
    ["frei", (d, t) => d.report(t, seen("free"))],
    ["frei aus einem alten Bild", (d, t) => d.report(t, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2000 }] })],
    ["unbekannt", (d, t) => d.report(t, seen("unknown"))],
    ["Lücke in seq", (d, t) => { d.seq++; d.report(t, named()); }],
    ["verworfener Report", (d, t) => d.report(t, named(), { revision: 7 })],
    ["unlesbarer Report", (d, t) => d.report(t, null)],
    ["neue Lokliste ohne sie", (d) => { d.ev.setConfig([zone("a")], new Set([23])); d.ev.setConfig([zone("a")], new Set([3, 23])); deliver(d.ev, 12_500); }],
  ])("G: beginnt neu bei: %s", (_, disturb) => {
    for (const from of [11_500, 9_000]) { // noch nicht und schon bestätigt
      const { ev, dev } = settled("occupied");
      run(dev, 10_500, from === 9000 ? 13_000 : 12_000);
      expect(sure(ev)).toBe(from === 9000 ? true : undefined);
      const t = from === 9000 ? 13_500 : 12_500;
      disturb(dev, t);
      expect(sure(ev)).toBeUndefined();
      run(dev, t + 500, t + 1500);
      expect(sure(ev)).toBeUndefined();
      run(dev, t + 2000, t + 2500);
      expect(sure(ev)).toBe(true);
    }
  });

  it("G: beginnt mit jeder neuen config neu, schon vor dem nächsten Report", () => {
    for (const change of [(e: VisionEval) => e.setConfig([zone("a"), zone("b")], new Set([3, 23])), (e: VisionEval) => e.renew()]) {
      const { ev, dev } = settled("occupied");
      run(dev, 10_500, 13_000);
      expect(sure(ev)).toBe(true);
      change(ev);
      expect(occ(ev)).toBe(true);
      expect(sure(ev)).toBeUndefined();
    }
  });

  it("G: ein stehendes Bild, ein Stau und Reports ohne Nachweis bestätigen nichts", () => {
    const frozen = settled("occupied");
    for (let i = 0; i <= 4; i++) frozen.dev.report(11_000 + i * 500, named(), { cameras: [{ id: "cam", ok: true, ageMs: i * 500 }] });
    expect(sure(frozen.ev)).toBeUndefined();
    const burst = settled("occupied");
    for (let i = 0; i <= 4; i++) burst.dev.report(13_000 + i, named(), { uptimeMs: 11_000 + i * 500 });
    expect(sure(burst.ev)).toBeUndefined();
    const { ev, dev } = setup();
    run(dev, 2500, 4500);
    expect(locos(ev)).toEqual([{ address: 3, direction: "unknown" }]);
  });

  it("G: die Anzeige behält die Adresse, solange die Zone belegt bleibt", () => {
    const { ev, dev } = settled("occupied");
    run(dev, 11_000, 13_000);
    dev.report(13_500, seen("free"));
    expect(ev.zones()[0]).toEqual({ id: "a", mode: "occupancy", occupied: true, locos: [{ address: 3, direction: "unknown" }] });
  });
});

describe("Merkt kurze Ausfälle", () => {
  it("nennt Zonen, die unbekannt wurden, auch wenn sie es schon nicht mehr sind", () => {
    const { ev, dev } = settled("occupied");
    dev.report(10_100, []);
    dev.report(10_110, seen("occupied"));
    expect(occ(ev)).toBe(true);
    expect([...ev.lost]).toEqual(["a"]);
    ev.lost.clear();
    ev.setConfig([zone("a", "cam", { polygon: [[0, 0], [1, 0], [0, 1]] })], new Set());
    expect([...ev.lost]).toEqual(["a"]);
  });
  it("aber keine, die nie bekannt waren", () => {
    const { ev, dev } = setup();
    dev.report(0, []);
    ev.gone("decke");
    expect(ev.lost.size).toBe(0);
  });
});

describe("Texte der Kamera-Software", () => {
  const camera = (reason: unknown) => {
    const { ev, dev } = setup();
    dev.report(0, seen("free"), { cameras: [{ id: "cam", ok: false, reason }] });
    return ev.sources(0)[0]!.cameras[0]!.reason;
  };
  it("nennt nur bekannte Gründe, alles andere nie wörtlich", () => {
    expect(["no_image", "dark", "moved", undefined].map(camera)).toEqual(["kein Bild", "zu dunkel", "Kamera verstellt", undefined]);
    for (const r of ["rtsp://admin:geheim@192.168.1.9/", "zu dunkel", "", 5, {}, "toString"]) expect(camera(r)).toBe("unbekannter Grund");
  });
  it("kürzt software auf 60 druckbare Zeichen und lässt Adressen weg", () => {
    const software = (v: unknown) => { const { ev, dev } = setup(); dev.status(0, { software: v }); return ev.sources(0)[0]!.software; };
    expect(software("kamera-melder 0.1.0 für Neuffen")).toBe("kamera-melder 0.1.0 für Neuffen");
    expect(software(`a\u0000b\u202ec\n${"x".repeat(100)}`)).toBe(`abc${"x".repeat(57)}`);
    for (const v of ["rtsp://admin:geheim@h", `${"x".repeat(70)}://`, "a:\u0000//b", "\n", 5]) expect(software(v)).toBeUndefined();
  });
  it("nimmt als ID nur, was eine sein kann", () => {
    const { ev, dev } = setup();
    expect(dev.report(0, [{ id: "rtsp://a:b@c", state: "free" }])).toEqual(["bad_message"]);
    dev.report(1000, seen("free"), { cameras: [{ id: "a:b@c", ok: true, ageMs: 0 }] });
    expect(JSON.stringify(ev.sources(1000))).not.toMatch(/@/);
  });
});

it("nennt als Halter einer Kamera nur, wer sie gerade gültig meldet", () => {
  const { ev, dev } = settled("occupied");
  expect(ev.holder("cam")).toBe("decke");
  expect(ev.holder("andere")).toBeUndefined();
  ev.tick(13_000);
  expect(ev.holder("cam")).toBeUndefined();
  const two = new Device(ev, "wand", "w1");
  two.status(13_100);
  two.report(13_200, seen("occupied"));
  dev.status(13_300);
  expect(ev.holder("cam")).toBe("wand");
  two.report(13_400, seen("occupied"), { cameras: [{ id: "cam", ok: false }] });
  expect(ev.holder("cam")).toBeUndefined();
});

describe("Unsicher", () => {
  it.each([["unknown", seen("unknown")], ["free unter 0,9", seen("free", 0.899)], ["free ohne Sicherheit", [{ id: "a", state: "free", basis: "seen" }]],
    ["free nicht gesehen", seen("free", 1, { basis: "tracked" })], ["free ohne Grundlage", [{ id: "a", state: "free", confidence: 1 }]]])("%s wird nach 1 s unbekannt, auch ohne weiteren Report", (_, z) => {
    for (const state of ["free", "occupied"] as const) {
      const { ev, dev } = settled(state);
      dev.report(11_000, z);
      ev.tick(11_999);
      expect(occ(ev)).toBe(state === "occupied");
      ev.tick(12_000);
      expect(occ(ev)).toBeUndefined();
      expect(locos(ev)).toEqual([]);
    }
  });

  it("bleibt beim alten Zustand, wenn es kürzer dauert", () => {
    const { ev, dev } = settled("free");
    dev.report(11_000, seen("unknown"));
    dev.report(11_900, seen("free"));
    ev.tick(12_500);
    expect(occ(ev)).toBe(false);
  });
});

describe("Sofort unbekannt", () => {
  it.each([
    ["Zone fehlt", [], {}],
    ["Kamera fehlt", seen("free"), { cameras: [] }],
    ["Kamera ohne Bild", seen("free"), { cameras: [{ id: "cam", ok: false, reason: "kein Bild" }] }],
    ["Kamera ohne Bild, Zone belegt", seen("occupied"), { cameras: [{ id: "cam", ok: false, ageMs: 10 }] }],
    ["Bild 2001 ms alt", seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2001 }] }],
  ])("%s", (_, z, extra) => {
    const { ev, dev } = settled("free");
    expect(dev.report(10_100, z, extra)).toEqual([]);
    expect(occ(ev)).toBeUndefined();
  });

  it("Bild 2000 ms alt gilt noch", () => {
    const { ev, dev } = settled("free");
    dev.report(10_100, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2000 }] });
    expect(occ(ev)).toBe(false);
  });

  it("Zone neu oder geändert; die übrigen und eine nur umbenannte bleiben", () => {
    const { ev } = settled("free", [zone("a"), zone("b"), zone("c"), zone("d"), zone("e")]);
    ev.setConfig([zone("a"), zone("b", "cam", { polygon: [[0, 0], [1, 0], [0, 1]] }), zone("c", "cam", { mode: "identity" }), zone("d", "cam2"), zone("e", "cam", { name: "Neu" }), zone("f")], new Set());
    expect(ev.zones().map((z) => z.occupied)).toEqual([false, undefined, undefined, undefined, false, undefined]);
    expect(ev.zones()[2].mode).toBe("identity");
    ev.setConfig([], new Set());
    expect(ev.zones()).toEqual([]);
  });

  it("merkt eine Änderung auch am selben Objekt", () => {
    const z = zone("a");
    const { ev } = settled("free", [z]);
    z.polygon[0][0] = 0.5;
    ev.setConfig([z], new Set());
    expect(occ(ev)).toBeUndefined();
  });
});

describe("Ausfall der Quelle", () => {
  it("3 s ohne gültigen Report, ohne Letzten Willen", () => {
    const { ev } = settled("free");
    ev.tick(12_999);
    expect(occ(ev)).toBe(false);
    ev.tick(13_000);
    expect(occ(ev)).toBeUndefined();
  });

  it("verworfene Reports und status zählen nicht als gültig", () => {
    const { ev, dev } = settled("free");
    for (let t = 10_500; t < 13_000; t += 500) {
      dev.report(t, seen("free"), { revision: 9 });
      dev.status(t);
    }
    ev.tick(13_000);
    expect(occ(ev)).toBeUndefined();
  });

  it("Letzter Wille und gone wirken sofort, auf alle Zonen der Quelle und nur auf diese", () => {
    for (const end of [(d: Device) => d.status(10_100, { online: false }), (d: Device) => d.status(10_100, { online: false, version: 9, session: 5 }), (d: Device) => d.ev.gone("decke")]) {
      const { ev, dev } = setup([zone("a"), zone("b"), zone("x", "cam2")]);
      const other = new Device(ev, "wand", "w1", "cam2");
      other.status(0);
      for (let t = 0; t <= 10_000; t += 1000) {
        dev.report(t, [...seen("free"), { id: "b", state: "occupied" }]);
        other.report(t, [{ id: "x", state: "free", confidence: 1, basis: "seen" }]);
      }
      expect(ev.zones().map((z) => z.occupied)).toEqual([false, true, false]);
      end(dev);
      expect(ev.zones().map((z) => z.occupied)).toEqual([undefined, undefined, false]);
      expect(ev.sources(10_100).map((s) => s.online)).toEqual([false, true]);
    }
  });

  it("ein Letzter Wille ohne jedes weitere Feld zählt auch", () => {
    const { ev } = settled("free");
    expect(ev.status("decke", { online: false }, 10_100)).toEqual([]);
    expect(occ(ev)).toBeUndefined();
  });

  it("neue session: unbekannt, alte Reports gelten nicht mehr, seq beginnt neu", () => {
    const { ev, dev } = settled("free");
    const neu = new Device(ev, "decke", "s2", "cam", 10_000);
    expect(neu.status(10_100)).toEqual([]);
    expect(occ(ev)).toBeUndefined();
    expect(dev.report(10_200, seen("occupied"))).toEqual(["bad_message"]);
    expect(occ(ev)).toBeUndefined();
    expect(neu.report(10_300, seen("occupied"))).toEqual([]);
    expect(occ(ev)).toBe(true);
  });

  it("neue session: der Uhrenbezug der alten gilt nicht mehr", () => {
    const { ev } = settled("free");
    const neu = new Device(ev, "decke", "s2", "cam", 10_000);
    neu.status(10_100);
    expect(neu.report(12_500, seen("occupied"))).toEqual([]);
    expect(occ(ev)).toBe(true);
  });

  it("gleiche session erneut: Zustand und seq bleiben", () => {
    const { ev, dev } = settled("free");
    dev.status(10_100);
    expect(occ(ev)).toBe(false);
    dev.seq -= 1;
    expect(dev.report(10_200, seen("occupied"))).toEqual(["bad_message"]);
    expect(occ(ev)).toBe(false);
  });

  it("status allein macht nichts belegt oder frei", () => {
    const { ev, dev } = setup();
    for (let t = 0; t < 20_000; t += 500) { dev.status(t, { zones: seen("free") }); ev.tick(t); }
    expect(occ(ev)).toBeUndefined();
  });

  it("status in fremder Version: Fehler, Reports gelten nicht", () => {
    const { ev, dev } = settled("free");
    expect(dev.status(10_100, { version: 2 }).map((e) => e.code)).toEqual(["unsupported_version"]);
    expect(occ(ev)).toBeUndefined();
    expect(dev.report(10_200, seen("occupied"))).toEqual(["bad_message"]);
  });
});

it("entfernt eine Quelle ganz: Zonen unbekannt, nichts mehr in der Ansicht", () => {
  const { ev } = settled("free");
  ev.remove(ev.sources(0)[0]!.name);
  expect(occ(ev)).toBeUndefined();
  expect(ev.sources(0)).toEqual([]);
  ev.remove("gibtsnicht");
});

describe("Lokadressen", () => {
  it("nur ab 0,8 und aus der Lokliste, sonst belegt ohne Adresse", () => {
    const { ev, dev } = setup();
    dev.report(0, seen("occupied", 1, { locos: [{ address: 23, direction: "forward", confidence: 0.8 }, { address: 3, confidence: 0.799 }] }));
    expect(ev.zones()).toEqual([{ id: "a", mode: "occupancy", occupied: true, locos: [{ address: 23, direction: "forward" }] }]);
    expect(dev.report(1000, seen("occupied", 1, { locos: [{ address: 99, confidence: 1 }] }))).toEqual(["unknown_loco"]);
    expect(ev.zones()[0]).toMatchObject({ occupied: true, locos: [] });
  });

  it("bleiben in allen gemeldeten Zonen und unabhängig von der Reihenfolge gleich", () => {
    const { ev, dev } = setup([zone("a"), zone("b")]);
    const l = [{ address: 23, confidence: 1 }, { address: 3, confidence: 1, direction: "backward" }];
    dev.report(0, [{ id: "a", state: "occupied", locos: l }, { id: "b", state: "occupied", locos: [...l].reverse() }]);
    expect(locos(ev, "a")).toEqual([{ address: 3, direction: "backward" }, { address: 23, direction: "unknown" }]);
    expect(locos(ev, "b")).toEqual(locos(ev, "a"));
  });

  it("geänderte Lokliste lässt Zustände stehen; gelöschte Loks verschwinden", () => {
    const { ev, dev } = setup();
    dev.report(0, seen("occupied", 1, { locos: [{ address: 23, confidence: 1 }] }));
    ev.setConfig([zone("a")], new Set([3]));
    expect(ev.zones()[0]).toMatchObject({ occupied: true, locos: [] });
    expect(dev.report(1000, seen("free"))).toEqual(["stale_revision"]);
    deliver(ev, 1000);
    expect(dev.report(2000, seen("occupied"))).toEqual([]);
  });

  it("identity-Zonen werden ebenso ausgewertet und tragen ihre Art", () => {
    const { ev, dev } = setup([zone("a", "cam", { mode: "identity" })]);
    dev.report(0, seen("occupied", 1, { locos: [{ address: 23, confidence: 1 }] }));
    expect(ev.zones()[0]).toMatchObject({ mode: "identity", occupied: true, locos: [{ address: 23 }] });
  });
});

describe("Verworfene Reports", () => {
  it("seq gleich oder kleiner", () => {
    const { ev, dev } = settled("free");
    for (const back of [1, 2]) {
      dev.seq -= back;
      expect(dev.report(10_100 + back * 1000, seen("occupied"))).toEqual(["bad_message"]);
      expect(occ(ev)).toBe(false);
    }
  });

  it("alte und künftige revision", () => {
    const { ev, dev } = settled("free");
    expect(dev.report(10_100, seen("occupied"), { revision: 0 })).toEqual(["stale_revision"]);
    expect(dev.report(11_200, seen("occupied"), { revision: 2 })).toEqual(["stale_revision"]);
    expect(occ(ev)).toBe(false);
  });

  it("gespeicherte Zustellung bleibt ganz ohne Wirkung", () => {
    const { ev, dev } = settled("free");
    expect(dev.report(10_100, seen("occupied"), {}, true)).toEqual([]);
    expect(occ(ev)).toBe(false);
    dev.seq--;
    expect(dev.report(10_200, seen("occupied"))).toEqual([]);
    expect(occ(ev)).toBe(true);
  });

  it("ohne vorherigen status", () => {
    const ev = new VisionEval(1000);
    ev.setConfig([zone("a")], new Set());
    expect(new Device(ev).report(0, seen("occupied"))).toEqual(["bad_message"]);
    expect(occ(ev)).toBeUndefined();
  });

  it("mehr als 2 s Verspätung; genau 2 s gilt noch", () => {
    const { ev, dev } = settled("free");
    // Seit dem letzten Report vor 2 s ist der Bezug um 0,2 ms gestiegen.
    expect(dev.report(12_000, seen("occupied"), { uptimeMs: 9_999 })).toEqual(["late_report"]);
    expect(occ(ev)).toBe(false);
    expect(dev.report(12_100, seen("occupied"), { uptimeMs: 10_100 })).toEqual([]);
    expect(occ(ev)).toBe(true);
  });

  it("fünf gestaute Reports mit frei nach 5 s Pause machen nichts frei", () => {
    for (const before of ["free", "occupied"] as const) {
      const { ev, dev } = settled(before);
      const codes = [11, 12, 13, 14, 15].flatMap((s) => dev.report(15_000 + s, seen("free"), { uptimeMs: s * 1000 }));
      expect(codes).toEqual(["late_report"]);
      ev.tick(17_900);
      expect(occ(ev)).toBeUndefined();
    }
  });

  it("12 h mit 50 ppm Gangunterschied ergeben kein late_report", () => {
    for (const rate of [1 - 50e-6, 1 + 50e-6]) {
      const { ev, dev } = setup();
      for (let t = 0; t <= 12 * 3600_000; t += 1000) {
        const codes = dev.report(t, seen("free"), { uptimeMs: t * rate });
        if (codes.length) throw new Error(`${t}: ${codes}`);
      }
      expect(occ(ev)).toBe(false);
    }
  });

  it("größerer Gangunterschied führt zu einem neuen Nachweis, nicht zum Ausfall", () => {
    const { ev } = setup();
    const { states, sent } = line(ev, { from: 0, to: 4 * 3600_000, up: 100, down: 100, clock: (t) => t * (1 - 500e-6) });
    expect(sent.length).toBeGreaterThan(0);
    expect(states.slice(-200)).toContain(false);
  });

  it("nach langer Pause mit Gangunterschied geht es weiter", () => {
    const { ev, dev } = settled("free");
    const t0 = 24 * 3600_000;
    for (let t = t0; t <= t0 + 4000; t += 1000) expect(dev.report(t, seen("free"), { uptimeMs: t * (1 - 50e-6) })).toEqual(t === t0 ? ["late_report"] : []);
    expect(occ(ev)).toBe(false);
  });

  it("eine Stunde gleichbleibender Stau wird nicht zur Gewohnheit", () => {
    const { ev } = settled("free");
    const { states } = line(ev, { from: 10_500, to: 3 * 3600_000, up: 5000 });
    expect(states.slice(60)).not.toContain(false);
  });
});

describe("Nachweis der Pünktlichkeit über die revision", () => {
  it("gleichbleibender Rückstand von 5 s ab Sitzungsbeginn macht nie frei, belegt gilt trotzdem", () => {
    for (const [up, down] of [[5000, 0], [2500, 2500], [0, 5000], [2050, 0]]) {
      const { ev } = setup();
      ev.renew();
      const { states, sent } = line(ev, { from: 0, to: 600_000, up, down });
      expect(states).not.toContain(false);
      const gaps = sent.slice(1).map((t, i) => t - sent[i]);
      expect(gaps.slice(0, 5)).toEqual([5000, 10_000, 20_000, 30_000, 30_000]);
      expect(ev.sources(600_000)[0].problem).toBeTruthy();
    }
    const { ev } = setup();
    expect(line(ev, { from: 0, to: 60_000, up: 5000, zones: seen("occupied") }).states).toContain(true);
  });

  it("entsteht der Rückstand erst im Betrieb, wird auch belegt verworfen: unbekannt", () => {
    const { ev } = settled("occupied");
    const { states } = line(ev, { from: 10_500, to: 120_000, up: 5000, zones: seen("occupied") });
    expect(new Set(states.slice(60))).toEqual(new Set([undefined]));
  });

  it("Rückstand 1 s: frei möglich, und keine weitere revision", () => {
    const { ev } = setup();
    ev.renew();
    const { states, sent } = line(ev, { from: 0, to: 600_000, up: 1000, down: 100 });
    expect(states.at(-1)).toBe(false);
    expect(states.indexOf(false) * 50).toBeLessThanOrEqual(4000);
    expect(states.slice(states.indexOf(false))).not.toContain(undefined);
    expect(sent).toEqual([0]);
  });

  it("Grenze: genau 2000 ms nach dem Senden gilt noch, 2001 nicht", () => {
    for (const [first, want] of [[2000, false], [2001, undefined]] as const) {
      const { ev, dev } = setup();
      for (const t of [first, first + 1000, first + 2000]) dev.report(t, seen("free"));
      expect(occ(ev)).toBe(want);
    }
  });

  it("nach dem Nachweis zählt jede Verspätung ab dem Senden der config", () => {
    const { ev, dev } = setup();
    dev.report(1500, seen("free"), { uptimeMs: 100 }); // höchstens 1500 ms alt
    expect(dev.report(2700, seen("occupied"), { uptimeMs: 600 })).toEqual(["late_report"]);
    expect(dev.report(2800, seen("free"), { uptimeMs: 1200 })).toEqual([]);
  });

  it("ohne Nachweis gibt es nur belegt oder unbekannt", () => {
    const { ev, dev } = setup();
    dev.report(2500, seen("occupied"));
    expect(occ(ev)).toBe(true);
    expect(ev.sources(2500)[0].problem).toMatch(/rechtzeitig/);
    dev.report(3000, seen("free"));
    expect(occ(ev)).toBeUndefined();
  });

  it("Ruhezustand mit stehender Uhr heilt ohne Neustart der Software", () => {
    const { ev } = settled("free");
    ev.tick(3_600_000);
    expect(occ(ev)).toBeUndefined();
    const { states, sent } = line(ev, { from: 3_600_000, to: 3_610_000, up: 100, down: 100, clock: (t) => t - 3_590_000 });
    expect(states.at(-1)).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("springt die Uhr des Geräts vor, braucht es einen neuen Nachweis", () => {
    const { ev, dev } = settled("free");
    ev.report("decke", dev.raw(11_000, seen("free"), { uptimeMs: 60_000 }), false, 11_000);
    expect(occ(ev)).toBeUndefined();
    expect(deliver(ev, 11_000)).toEqual(["decke"]);
    dev.report(11_500, seen("free"), { uptimeMs: 60_500 });
    dev.report(12_500, seen("free"), { uptimeMs: 61_500 });
    expect(occ(ev)).toBeUndefined(); // erst Bilder nach dem Nachweis zählen
    dev.report(13_500, seen("free"), { uptimeMs: 62_500 });
    expect(occ(ev)).toBe(false);
  });

  it("nach 3 s Schweigen wird neu nachgewiesen", () => {
    const { ev, dev } = settled("free");
    dev.report(20_000, seen("free"));
    dev.report(20_500, seen("free"));
    expect(occ(ev)).toBeUndefined();
    dev.report(21_500, seen("free"));
    expect(occ(ev)).toBeUndefined();
    dev.report(22_500, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("neue revision ohne neue Zonen: der Zustand hält, bis die Software nachzieht, höchstens 3 s", () => {
    const { ev, dev } = settled("free");
    ev.renew();
    for (const t of [10_500, 11_500, 12_500]) expect(ev.report("decke", dev.raw(t, seen("free")), false, t).map((e) => e.code)).toEqual(["stale_revision"]);
    expect(ev.sources(12_500)[0].problem).toBeUndefined();
    ev.tick(12_999);
    expect(occ(ev)).toBe(false);
    ev.tick(13_000);
    expect(occ(ev)).toBeUndefined();
  });
});

describe("Vergabe der revision", () => {
  it("steigt streng ab dem Startwert, je Quelle eine eigene, nur aus Anlass", () => {
    const ev = new VisionEval(1000);
    ev.setConfig([zone("a")], new Set());
    expect(ev.takeConfigs(0)).toEqual([]);
    const [one, two] = [new Device(ev), new Device(ev, "wand", "w1", "cam2")];
    const online = (d: Device, session = d.session) => ev.status(d.name, { type: "status", online: true, version: 1, session }, 0);
    online(one); online(two);
    expect(ev.takeConfigs(0)).toEqual([{ source: "decke", revision: 1001 }, { source: "wand", revision: 1002 }]);
    expect(ev.takeConfigs(100_000)).toEqual([]); // niemand meldet, also nichts nachzuweisen
    online(one);
    expect(ev.takeConfigs(100_000)).toEqual([]);
    online(one, "s2");
    expect(ev.takeConfigs(100_000)).toEqual([{ source: "decke", revision: 1003 }]);
    ev.setConfig([], new Set());
    expect(ev.takeConfigs(100_000).map((c) => c.revision)).toEqual([1004, 1005]);
  });

  it("die revision einer anderen Quelle gilt nicht", () => {
    const { ev, dev } = setup();
    const two = new Device(ev, "wand", "w1", "cam2");
    two.status(0);
    expect(dev.report(0, seen("free"), { revision: two.raw(0, []).revision })).toEqual(["stale_revision"]);
  });
});

describe("Vorgegebener Abstand", () => {
  it("bei 500 ms macht ein einzelner unsicherer Report nichts unbekannt", () => {
    expect(VISION_LIMITS.reportMs).toBe(500);
    const { ev, dev } = settled("free");
    for (let i = 1; i <= 40; i++) {
      const t = 10_000 + i * VISION_LIMITS.reportMs;
      dev.report(t, seen(i % 4 ? "free" : "unknown"));
      ev.tick(t + 490);
      expect(occ(ev)).toBe(false);
    }
  });
});

describe("Zwei Quellen", () => {
  it("dieselbe Kamera: camera_taken, nach 3 s Schweigen der ersten übernimmt die zweite", () => {
    const { ev, dev } = settled("occupied");
    const two = new Device(ev, "wand", "w1");
    two.status(10_000);
    for (const t of [10_000, 11_000, 12_000, 12_999]) {
      const codes = two.report(t, seen("free"));
      expect(codes).toEqual(t === 12_999 ? [] : ["camera_taken"]); // höchstens einmal je Sekunde
      expect(occ(ev)).toBe(true);
    }
    expect(two.report(13_000, seen("free"))).toEqual([]);
    expect(occ(ev)).toBeUndefined();
    two.report(14_000, seen("free")); // erstes Bild nach der Übernahme
    expect(occ(ev)).toBeUndefined();
    two.report(15_000, seen("free"));
    expect(occ(ev)).toBe(false);
    expect(dev.report(15_100, seen("occupied"))).toEqual(["camera_taken"]);
    expect(occ(ev)).toBe(false);
  });

  it("Meldungen der zweiten stören die erste nicht", () => {
    const { ev, dev } = settled("free");
    const two = new Device(ev, "wand", "w1");
    two.status(10_000);
    two.report(10_100, seen("occupied"));
    two.report(10_200, [], { cameras: [] });
    two.status(10_300, { online: false });
    ev.gone("wand");
    expect(occ(ev)).toBe(false);
    dev.report(11_000, seen("free"));
    expect(occ(ev)).toBe(false);
  });

  it("gibt die erste die Kamera ab, übernimmt die zweite nach 3 s", () => {
    const { ev, dev } = settled("occupied");
    const two = new Device(ev, "wand", "w1");
    two.status(10_000);
    dev.report(11_000, [], { cameras: [] });
    expect(two.report(12_999, seen("occupied"))).toEqual(["camera_taken"]);
    dev.report(12_999, [], { cameras: [] });
    two.report(13_000, seen("occupied"));
    expect(occ(ev)).toBe(true);
    dev.report(13_100, [], { cameras: [] });
    expect(occ(ev)).toBe(true);
  });
});

describe("Unbrauchbare Eingaben", () => {
  const { dev: d } = setup();
  const good = { ...d.raw(0, seen("free")), seq: 1000 };
  const z = (extra: object) => ({ ...good, zones: [{ ...seen("free")[0], ...extra }] });
  const bad: [string, unknown][] = [
    ["null", null], ["undefined", undefined], ["Zahl", 5], ["Text", "NaN"], ["Liste", []], ["leer", {}],
    ["anderer Typ", { ...good, type: "status" }], ["session", { ...good, session: 7 }], ["seq", { ...good, seq: 1.5 }], ["seq Text", { ...good, seq: "12" }],
    ["uptimeMs NaN", { ...good, uptimeMs: NaN }], ["uptimeMs negativ", { ...good, uptimeMs: -1 }], ["uptimeMs unendlich", { ...good, uptimeMs: Infinity }],
    ["revision", { ...good, revision: null }], ["zones fehlt", { ...good, zones: undefined }], ["cameras fehlt", { ...good, cameras: undefined }],
    ["10 000 Zonen", { ...good, zones: Array.from({ length: 10_000 }, (_, i) => ({ id: `z${i}`, state: "free", confidence: 1, basis: "seen" })) }],
    ["10 000 Kameras", { ...good, cameras: Array.from({ length: 10_000 }, (_, i) => ({ id: `c${i}`, ok: true, ageMs: 0 })) }],
    ["Zone doppelt", { ...good, zones: [...seen("free"), ...seen("occupied")] }], ["Zone null", { ...good, zones: [null] }],
    ["Kamera doppelt", { ...good, cameras: [good.cameras[0], good.cameras[0]] }], ["Kamera ohne Alter", { ...good, cameras: [{ id: "cam", ok: true }] }],
    ["Alter negativ", { ...good, cameras: [{ id: "cam", ok: true, ageMs: -5 }] }], ["ok als Text", { ...good, cameras: [{ id: "cam", ok: "true", ageMs: 5 }] }],
    ["confidence 2", z({ confidence: 2 })], ["confidence NaN", z({ confidence: NaN })], ["confidence Text", z({ confidence: "1" })],
    ["state", z({ state: "FREE" })], ["basis", z({ basis: 1 })], ["id lang", z({ id: "x".repeat(5000) })],
    ["address 0", z({ state: "occupied", locos: [{ address: 0, confidence: 1 }] })], ["locos Text", z({ state: "occupied", locos: "23" })],
    ["viele Loks", z({ state: "occupied", locos: Array(1000).fill({ address: 3, confidence: 1 }) })],
    ["direction", z({ state: "occupied", locos: [{ address: 3, confidence: 1, direction: "up" }] })],
  ];

  it.each(bad)("report: %s", (_, raw) => {
    const { ev, dev } = setup();
    for (let t = 0; t <= 8000; t += 1000) {
      const errors = ev.report(dev.name, raw, false, t);
      expect(errors.map((e) => e.code)).toEqual(["bad_message"]);
      expect(errors[0].message.length).toBeLessThanOrEqual(200);
      expect(ev.zones()).toEqual([{ id: "a", mode: "occupancy", locos: [] }]);
    }
    const s = settled("occupied");
    s.ev.report("decke", raw, false, 10_100);
    expect(occ(s.ev)).toBe(true);
  });

  it.each([null, 3, "NaN", [], {}, { type: "status" }, { type: "status", online: true, version: 1 }, { type: "status", online: true, version: 1, session: "x".repeat(1000) }])("status: %j", (raw) => {
    const { ev } = settled("free");
    expect(ev.status("decke", raw, 10_100).map((e) => e.code)).toEqual(["bad_message"]);
    expect(occ(ev)).toBe(false);
  });

  it("unbekannte Zone: Hinweis, der Rest gilt", () => {
    const { ev, dev } = setup();
    expect(dev.report(0, [...seen("occupied"), { id: "weg", state: "occupied" }])).toEqual(["unknown_zone"]);
    expect(occ(ev)).toBe(true);
  });

  it("vehicles wird nicht gelesen", () => {
    for (const vehicles of ["quatsch", Array.from({ length: 10_000 }, () => ({ track: "x" })), null]) {
      const { ev, dev } = setup();
      for (let t = 0; t <= 3000; t += 1000) expect(dev.report(t, seen("free"), { vehicles })).toEqual([]);
      expect(occ(ev)).toBe(false);
    }
    const { ev, dev } = setup();
    const raw = Object.defineProperty(dev.raw(0, seen("occupied")), "vehicles", { enumerable: true, get() { throw new Error("gelesen"); } });
    expect(ev.report("decke", raw, false, 0)).toEqual([]);
  });
});

describe("Grenzen", () => {
  it("je Quelle und Code höchstens ein Fehler je Sekunde", () => {
    const { ev, dev } = setup();
    const at = (t: number) => ev.report("decke", null, false, t).length;
    expect([at(0), at(1), at(999), at(1000), at(1500)]).toEqual([1, 0, 0, 1, 0]);
    expect(dev.report(1600, [{ id: "weg", state: "free" }, { id: "fort", state: "free" }], { seq: 5 })).toEqual(["unknown_zone"]);
    expect(ev.report("wand", null, false, 1600)).toHaveLength(1);
  });

  it("die Zahl der Quellen wächst nicht; verstummte machen Platz", () => {
    const { ev, dev } = settled("free");
    for (let i = 0; i < 1000; i++) new Device(ev, `q${i}`).status(10_000);
    expect(ev.sources(10_000)).toHaveLength(50);
    expect(ev.sources(10_000)[0].name).toBe("decke");
    dev.report(12_900, seen("free"));
    new Device(ev, "neu").status(13_000);
    const names = ev.sources(13_000).map((s) => s.name);
    expect(names).toHaveLength(50);
    expect(names).toContain("neu");
    expect(names).toContain("decke");
    expect(occ(ev)).toBe(false);
  });

  it("Texte sind begrenzt", () => {
    const { ev, dev } = setup();
    dev.status(0, { software: "x".repeat(10_000) });
    dev.report(0, seen("free"), { cameras: [{ id: "cam", ok: false, reason: "y".repeat(10_000) }] });
    expect(JSON.stringify(ev.sources(0)).length).toBeLessThan(500);
  });
});

describe("Ansicht der Quellen", () => {
  it("nennt Kameras, Alter und das letzte Problem", () => {
    const { ev, dev } = setup();
    expect(ev.sources(0)).toEqual([{ name: "decke", online: true, software: "test 1", cameras: [] }]);
    dev.report(1000, seen("free"));
    expect(ev.sources(1500)).toEqual([{ name: "decke", online: true, software: "test 1", cameras: [{ id: "cam", ok: true, ageMs: 800 }], lastReportAt: 1000 }]);
    dev.report(2000, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: 2500 }] });
    expect(ev.sources(2000)[0].cameras).toEqual([{ id: "cam", ok: false, reason: "Bild zu alt", ageMs: 2500 }]);
    dev.report(2100, seen("free"), { revision: 4 });
    expect(ev.sources(2100)[0].problem).toMatch(/alten Stand/);
    dev.report(2200, seen("free"));
    expect(ev.sources(2200)[0].problem).toBeUndefined();
  });

  it("nach 3 s Schweigen nicht mehr online, auch ohne Letzten Willen", () => {
    const { ev } = settled("free");
    expect(ev.sources(12_999)[0].online).toBe(true);
    expect(ev.sources(13_000)[0]).toMatchObject({ online: false, problem: expect.stringMatching(/keine gültige Meldung/) });
  });
});

describe("Zwei Kameras einer Quelle, fehlende Zonen", () => {
  it("eine hinzukommende Kamera stört die Zonen der anderen nicht, auch bei Bildern an der Altersgrenze", () => {
    const { ev, dev } = setup([zone("a"), zone("b", "cam2", { mode: "identity" })]);
    const old = (id: string) => ({ id, ok: true, ageMs: 2000 });
    let was: boolean | undefined;
    for (let t = 0; t <= 20_000; t += 500) {
      const both = t >= 12_000;
      dev.report(t, [...seen("free"), ...(both ? [{ id: "b", state: "free", confidence: 0.95, basis: "seen" }] : [])], { cameras: [old("cam"), ...(both ? [old("cam2")] : [])] });
      ev.tick(t + 499);
      if (was === false) expect(occ(ev)).toBe(false);
      was = occ(ev);
      if (both && t < 14_500) expect(occ(ev, "b")).toBeUndefined(); // für sie zählen nur Bilder ab jetzt
    }
    expect([occ(ev), occ(ev, "b")]).toEqual([false, false]);
  });

  it("nach einem Report ohne die Zone machen Bilder von vorher nichts frei", () => {
    const { ev, dev } = settled("occupied");
    dev.report(12_000, [], { cameras: [{ id: "cam", ok: true, ageMs: 2000 }] });
    for (const [t, image] of [[12_300, 10_900], [12_800, 11_400], [13_300, 11_900]]) dev.report(t!, seen("free"), { cameras: [{ id: "cam", ok: true, ageMs: t! - image! }] });
    expect(occ(ev)).toBeUndefined();
  });
});
