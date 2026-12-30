import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { deviceOf, isSwitchBack, labelOf, summarize, UsageCounter, viewOf } from "./usage";

it("zählt je Ansicht und Element und gibt den Stand einmal heraus", () => {
  const c = new UsageCounter();
  c.use("split", "stopp", {}, 0);
  c.use("split", "stopp", { scrolled: true }, 10);
  c.use("drive", "stopp", {}, 20);
  expect(c.take()).toEqual([{ view: "split", key: "stopp", n: 2, scrolled: 1, slips: 0 }, { view: "drive", key: "stopp", n: 1, scrolled: 0, slips: 0 }]);
  expect(c.take()).toEqual([]);
});

it("legt nicht angekommene Zahlen zurück", () => {
  const c = new UsageCounter();
  c.use("split", "stopp", {}, 0);
  const lost = c.take();
  c.use("split", "stopp", { scrolled: true }, 10);
  c.putBack(lost);
  expect(c.take()).toEqual([{ view: "split", key: "stopp", n: 2, scrolled: 1, slips: 0 }]);
});

const slips = (...uses: [key: string, at: number, o?: { id?: string; jump?: number }][]) => {
  const c = new UsageCounter();
  for (const [key, at, o] of uses) c.use("split", key, o ?? {}, at);
  return Object.fromEntries(c.take().filter((i) => i.slips).map((i) => [i.key, i.slips]));
};

it("großer Reglersprung und gleich danach angehalten: vermutlich ein Fehlgriff", () => {
  for (const stop of ["stopp", "lok-nothalt", "nothalt"]) expect(slips(["regler", 0, { jump: 69 }], [stop, 2000])).toEqual({ regler: 1 });
  expect(slips(["regler", 0, { jump: 69 }], ["stopp", 4000])).toEqual({});
  expect(slips(["regler", 0, { jump: 10 }], ["stopp", 1000])).toEqual({});
  expect(slips(["regler", 0, { jump: -69 }], ["stopp", 1000])).toEqual({}); // gebremst, dann angehalten
});

it("dieselbe Weiche zurück, Richtung zurück, andere Lok, andere Seite: jeweils nur sofort danach", () => {
  expect(slips(["weiche", 0, { id: "a" }], ["weiche", 1500, { id: "a" }])).toEqual({ weiche: 1 });
  expect(slips(["weiche", 0, { id: "a" }], ["weiche", 1500, { id: "b" }])).toEqual({});
  expect(slips(["weiche", 0], ["weiche", 1500])).toEqual({}); // Dreiwegweiche schaltet reihum
  expect(slips(["richtung", 0, { id: "vor" }], ["richtung", 1000, { id: "zurueck" }])).toEqual({ richtung: 1 });
  expect(slips(["richtung", 0, { id: "vor" }], ["richtung", 1000, { id: "vor" }])).toEqual({});
  expect(slips(["lok-wahl", 0, { id: "3" }], ["lok-wahl", 1000, { id: "12" }])).toEqual({ "lok-wahl": 1 });
  expect(slips(["seite-turnouts", 0], ["seite-layout", 1000])).toEqual({ "seite-turnouts": 1 });
  expect(slips(["seite-turnouts", 0], ["seite-layout", 5000])).toEqual({});
});

it("erkennt Gerät und Ansicht", () => {
  expect([deviceOf(true, 390, 844), deviceOf(true, 844, 390), deviceOf(true, 820, 1180), deviceOf(false, 390, 844)]).toEqual(["handy", "handy", "tablet", "pc"]);
  expect(["", "#/bedienen/split", "#/verwaltung/usage", "#/profil"].map(viewOf)).toEqual(["drive", "split", "verwaltung", "profil"]);
});

it("ein Wechsel zwischen Lok und Stellwerk ist ein Umweg", () => {
  expect(["teil-lok", "teil-stellwerk", "seite-drive", "seite-layout", "seite-light", "stopp"].map(isSwitchBack)).toEqual([true, true, true, true, false, false]);
});

it("fasst Tage und Ansichten zusammen, das Häufigste zuerst", () => {
  const s = summarize({
    "2026-12-01": { "pc/split/stopp": [50, 0, 0] },
    "2026-12-29": { "handy/split/stopp": [2, 1, 0], "handy/drive/stopp": [1, 0, 0], "tablet/split/weiche": [5, 0, 2] },
    "2026-12-30": { "pc/split/stopp": [1, 0, 0], "handy/split/neu-in-zukunft": [1, 0, 0] },
  }, 7, new Date(2026, 11, 30));
  expect(s.total).toBe(10);
  expect(s.days).toBe(2);
  expect(s.rows.map((r) => [r.key, r.group, r.n, r.handy, r.tablet, r.pc, r.scrolled, r.slips])).toEqual([
    ["weiche", 2, 5, 0, 5, 0, 0, 2], ["stopp", 1, 4, 3, 0, 1, 1, 0], ["neu-in-zukunft", 3, 1, 1, 0, 0, 0, 0],
  ]);
});

it("jede feste Kennung in der Oberfläche hat eine Beschriftung und die Form, die der Server annimmt", () => {
  const keys = readdirSync(__dirname).filter((f) => f.endsWith(".tsx")).flatMap((f) => [...readFileSync(`${__dirname}/${f}`, "utf8").matchAll(/(?:data-use|\buse)="([^"]+)"/g)].map((m) => m[1]!));
  expect(keys.length).toBeGreaterThan(20);
  for (const k of [...keys, ...["drive", "layout", "split", "timetable", "turnouts", "signals", "light"].map((p) => `seite-${p}`), "weiche", "signal", "fahrplan", "weichen", "signale", "licht"]) {
    expect(k).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(labelOf(k)[0], k).not.toBe(k);
  }
  expect(labelOf("funktion-3")).toEqual(["Funktion F3", 1]);
});
