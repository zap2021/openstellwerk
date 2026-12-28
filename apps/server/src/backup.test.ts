import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BackupService, registerBackupRoutes } from "./backup.js";
import { CameraStore } from "./cameras.js";
import { Garage } from "./garage.js";
import { JsonFile } from "./json-file.js";
import { LocoImageStore } from "./loco-images.js";
import { SignalBox } from "./layout.js";
import { Station } from "./station.js";
import { TrainStore } from "./trains.js";
import { TimetableRunner } from "./timetable.js";
import { AutomationStore } from "./automations.js";
import { LayoutRuleEngine, LayoutRuleStore } from "./layout-rules.js";
import { AchievementStore } from "./achievements.js";
import { UserStore } from "./users.js";
import { SceneryStore } from "./scenery.js";
import { CvProfileStore } from "./cv-profiles.js";
import { DeviceStore } from "./lighting.js";
import { ZoneStore } from "./zones.js";
import { EMPTY_SCENERY } from "@openstellwerk/scenery";

const dir = mkdtempSync(path.join(tmpdir(), "backup-"));
const garage = new Garage();
const station = new Station(garage);
const box = new SignalBox(station, path.join(dir, "layout.json"));
const cameras = new CameraStore();
const trains = new TrainStore();
const images = new LocoImageStore();
const runner = new TimetableRunner(station, box, trains);
const automations = new AutomationStore();
const achievements = new AchievementStore(undefined);
const users = new UserStore();
const layoutRules = new LayoutRuleStore();
const scenery = new SceneryStore();
const lighting = new DeviceStore();
const zones = new ZoneStore(undefined, { cameraExists: (id) => !!cameras.get(id), busyReason: () => box.busyReason() });
const cvProfiles = new CvProfileStore();
const app = Fastify();

const layout = {
  cols: 8, rows: 4,
  tiles: [{ id: "g1", x: 0, y: 0, kind: "straight", rot: 0 }, { id: "g2", x: 1, y: 0, kind: "straight", rot: 0 }],
  routes: [], blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["g1"] }],
};

beforeAll(async () => {
  registerBackupRoutes(app, new BackupService(garage, box, cameras, trains, runner, images, () => station.notify(), { automations, achievements, users, layoutRules, scenery, lighting, cvProfiles, zones }));
  await app.ready();
  garage.upsert(3, { name: "V 200", functionNames: { 0: "Licht", 2: "Horn" }, source: "manual" });
  garage.upsert(1000, { name: "Dampflok" });
  box.save(layout);
  cameras.save({ name: "Bahnhof", kind: "snapshot", url: "http://cam.local/snap.jpg", username: "u", password: "geheim" });
});
afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const get = async (qs = "") => (await app.inject({ method: "GET", url: `/api/backup${qs}` })).json();
const restore = (payload: object) => app.inject({ method: "POST", url: "/api/backup/restore", payload });

it("contains locos with names and function labels, the diagram with blocks and the cameras", async () => {
  const res = await app.inject({ method: "GET", url: "/api/backup" });
  expect(res.headers["content-disposition"]).toMatch(/attachment; filename="openstellwerk-backup-\d{4}-\d\d-\d\d\.json"/);
  const b = res.json();
  expect(b).toMatchObject({ format: "openstellwerk-backup", version: 1 });
  expect(b.garage.map((l: { address: number }) => l.address)).toEqual([3, 1000]);
  expect(b.garage[0]).toMatchObject({ name: "V 200", sources: ["manual"], functionNames: { 0: "Licht", 2: "Horn" } });
  expect(b.layout.blocks).toHaveLength(1);
  expect(b.cameras[0]).toMatchObject({ name: "Bahnhof", url: "http://cam.local/snap.jpg", username: "u" });
});

it("leaves camera passwords out unless asked", async () => {
  expect((await get()).cameras[0].password).toBeUndefined();
  expect((await get("?passwords=1")).cameras[0].password).toBe("geheim");
});

it("restores everything into a fresh state and keeps the camera password without losing it", async () => {
  const backup = await get(); // without passwords
  garage.remove(3); garage.upsert(7, { name: "Fremd" });
  box.save({ ...layout, blocks: [], tiles: layout.tiles.slice(0, 1) });
  cameras.replaceAll([]);
  cameras.save({ id: undefined, name: "Alt", kind: "mjpeg", url: "http://x.local/" });
  const camId = backup.cameras[0].id as string;
  cameras.replaceAll([{ id: camId, name: "Vorher", kind: "mjpeg", url: "http://y.local/", password: "altes-passwort" }]);

  const res = await restore({ backup });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ restored: { garage: 2, layout: 2, cameras: 1, trains: 0, timetable: 0, automations: 0, layoutRules: 0, achievements: 0, scenery: 0, lighting: 0, cvProfiles: 0, zones: 0 } });
  expect(garage.list().map((l) => l.address)).toEqual([3, 1000]);
  expect(garage.get(3)?.functionNames).toEqual({ 0: "Licht", 2: "Horn" });
  expect(box.get().blocks).toHaveLength(1);
  expect(cameras.list()).toMatchObject([{ id: camId, name: "Bahnhof", kind: "snapshot", password: "altes-passwort" }]); // password of same id survives
});

it("restores a backup that carries passwords", async () => {
  cameras.save({ id: cameras.list()[0]!.id, password: "geheim" });
  const backup = await get("?passwords=1");
  cameras.replaceAll([]);
  await restore({ backup });
  expect(cameras.list()[0]!.password).toBe("geheim");
});

it("restores only the chosen parts", async () => {
  const backup = await get();
  garage.upsert(55, { name: "Neu" });
  cameras.replaceAll([]);
  const res = await restore({ backup, parts: ["cameras"] });
  expect(res.json()).toEqual({ restored: { cameras: 1 } });
  expect(garage.get(55)).toBeDefined(); // garage untouched
});

it("rejects broken files and changes nothing, even when another part is fine", async () => {
  const good = await get();
  const before = JSON.stringify([garage.list(), box.get(), cameras.list()]);
  const bad = async (patch: (b: Record<string, unknown>) => void, message: RegExp) => {
    const b = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
    patch(b);
    const res = await restore({ backup: b });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(message);
    expect(JSON.stringify([garage.list(), box.get(), cameras.list()])).toBe(before);
  };
  await bad((b) => { b.format = "etwas-anderes"; }, /keine Sicherungsdatei/);
  await bad((b) => { b.version = 2; }, /Sicherungsversion 2/);
  await bad((b) => { b.garage = [{ address: 0 }]; }, /Adresse/);
  await bad((b) => { b.garage = [{ address: 5 }, { address: 5 }]; }, /doppelt/);
  await bad((b) => { (b.layout as { cols: number }).cols = 1; }, /Spaltenzahl/); // garage is valid, layout is not
  await bad((b) => { (b.cameras as { url: string }[])[0]!.url = "rtsp://cam"; }, /Kamera 1.*RTSP/);
  await bad((b) => { delete b.garage; delete b.layout; delete b.cameras; delete b.trains; delete b.timetable; delete b.automations; delete b.layoutRules; delete b.achievements; delete b.scenery; delete b.lighting; delete b.cvProfiles; delete b.zones; }, /nichts/);
  expect((await restore({ backup: null })).statusCode).toBe(400);
  expect((await restore({ backup: good, parts: "garage" } as never)).statusCode).toBe(400);
});

it("does not replace the diagram while a journey is on its way", async () => {
  const good = await get();
  box.inUse = () => "Es läuft eine Zielfahrt; zuerst beenden";
  try {
    const res = await restore({ backup: good });
    expect(res.statusCode).toBe(409);
    expect(() => box.save(layout)).toThrow(/Zielfahrt/);
  } finally { box.inUse = () => undefined; }
});

/* ---------- trains and timetable ---------- */
const trainsOf = () => trains.list().map(({ location: _l, ...t }) => t);
const setup = () => {
  trains.replaceAll([]); runner.replaceAll({ trips: [], lateLimit: 5 });
  box.save({ ...layout, routes: [{ id: "r1", name: "1 nach 1", from: "b1", to: "b1", steps: [] }] });
  trains.replaceAll([{ id: "t1", name: "RE 1", address: 3 }]);
  runner.replaceAll({ trips: [{ id: "f1", trainId: "t1", routeId: "r1", departure: 480, dwell: 2 }], lateLimit: 7 });
};

it("round-trips trains (without location) and the timetable", async () => {
  setup();
  trains.setLocation("t1", "b1");
  const b = await get();
  expect(b.trains).toHaveLength(1);
  expect(b.trains[0].location).toBeUndefined();
  expect(b.timetable).toEqual({ trips: [{ id: "f1", trainId: "t1", routeId: "r1", departure: 480, dwell: 2 }], settings: { lateLimit: 7 } });
  const expected = trainsOf();
  trains.replaceAll([]); runner.replaceAll({ trips: [], lateLimit: 5 });
  const res = await restore({ backup: b });
  expect(res.json()).toEqual({ restored: { garage: expect.any(Number), layout: 2, cameras: 1, trains: 1, timetable: 1, automations: expect.any(Number), layoutRules: 0, achievements: expect.any(Number), scenery: 0, lighting: 0, cvProfiles: 0, zones: 0 } });
  expect(trainsOf()).toEqual(expected);
  expect(runner.get().trips).toEqual(b.timetable.trips);
  expect(runner.get().lateLimit).toBe(7);
});

it("restores an old backup without trains and timetable and leaves them alone", async () => {
  setup();
  const b = await get(); delete b.trains; delete b.timetable;
  const res = await restore({ backup: b });
  expect(res.statusCode).toBe(200);
  expect(res.json().restored.trains).toBeUndefined();
  expect(trains.list()).toHaveLength(1);
  expect(runner.get().trips).toHaveLength(1);
});

it("rejects a trip with an unknown train and changes nothing", async () => {
  setup();
  const b = await get();
  b.timetable.trips[0].trainId = "gibtsnicht";
  garage.upsert(77, { name: "Bleibt" });
  const res = await restore({ backup: b });
  expect(res.statusCode).toBe(400);
  expect(res.json().message).toMatch(/Zug nicht gefunden/);
  expect(garage.get(77)).toBeDefined();
  expect(trains.list()).toHaveLength(1);
  expect(runner.get().lateLimit).toBe(7);
  const c = await get(); c.timetable.settings.lateLimit = 9999;
  expect((await restore({ backup: c })).statusCode).toBe(400);
});

it("restoring only trains fails when a current trip points to a removed train", async () => {
  setup();
  const b = await get();
  b.trains = [{ id: "t2", name: "Anderer", address: 4 }];
  const res = await restore({ backup: b, parts: ["trains"] });
  expect(res.statusCode).toBe(400);
  expect(res.json().message).toBe("Fahrt f1 verweist auf einen Zug, den es nach der Wiederherstellung nicht mehr gibt");
  expect(trains.list().map((t) => t.id)).toEqual(["t1"]);
  b.trains = [{ id: "t1", name: "Umbenannt", address: 3 }];
  expect((await restore({ backup: b, parts: ["trains"] })).statusCode).toBe(200);
  expect(runner.get().trips).toHaveLength(1);
});

it("refuses to restore the timetable while a departure is running, changing nothing", async () => {
  setup();
  const b = await get();
  garage.upsert(78, { name: "Auch bleibt" });
  b.garage = [{ address: 5 }];
  const spy = vi.spyOn(runner, "hasRunningDeparture").mockReturnValue(true);
  const res = await restore({ backup: b });
  spy.mockRestore();
  expect(res.statusCode).toBe(409);
  expect(garage.get(78)).toBeDefined();
  expect(garage.get(5)).toBeUndefined();
});

it("restoring only the layout fails when a current trip points to a route that will be gone", async () => {
  setup();
  const b = await get();
  b.layout.routes = [];
  garage.upsert(79, { name: "Bleibt ebenfalls" });
  const res = await restore({ backup: b, parts: ["garage", "layout"] });
  expect(res.statusCode).toBe(400);
  expect(res.json().message).toBe("Fahrt f1 verweist auf eine Fahrstraße, die es nach der Wiederherstellung nicht mehr gibt");
  expect(box.get().routes.map((r) => r.id)).toEqual(["r1"]); // nothing changed
  expect(garage.get(79)).toBeDefined();
  expect(runner.get().trips).toHaveLength(1);

  // layout and trains together, timetable left out: the current trips are still checked against the new routes
  expect((await restore({ backup: b, parts: ["layout", "trains"] })).statusCode).toBe(400);
  expect(box.get().routes.map((r) => r.id)).toEqual(["r1"]);

  // with the timetable from the same file the trips are checked as part of it (and fail there)
  expect((await restore({ backup: b, parts: ["layout", "timetable"] })).statusCode).toBe(400);

  // a layout that keeps the route is fine
  b.layout.routes = [{ id: "r1", name: "umbenannt", from: "b1", to: "b1", steps: [] }];
  expect((await restore({ backup: b, parts: ["layout"] })).statusCode).toBe(200);
  expect(box.get().routes[0]!.name).toBe("umbenannt");
});

/** A stand-in for a JPEG (start and end markers); the server never decodes the picture. */
const jpeg = (fill: number, size = 300) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 6, fill), Buffer.from([0xff, 0xd9])]);

it("includes the loco pictures by default, leaves them out with images=0, and omits the part when there are none (issue #3)", async () => {
  expect((await get()).locoImages).toBeUndefined(); // no pictures yet: the key is absent, older files look the same
  images.set(3, jpeg(7));
  images.set(1000, jpeg(8));
  garage.setImageVersion(3, images.version(3));
  garage.setImageVersion(1000, images.version(1000));
  const b = await get();
  expect(Object.keys(b.locoImages)).toEqual(["3", "1000"]);
  expect(Buffer.from(b.locoImages["3"], "base64").equals(jpeg(7))).toBe(true);
  expect((await get("?images=0")).locoImages).toBeUndefined();
});

it("round-trips the pictures, and restoring only the pictures leaves the rest alone (issue #3)", async () => {
  const backup = await get();
  images.remove(3);
  garage.setImageVersion(3, undefined);
  images.set(1000, jpeg(9)); // changed since the backup
  const before = JSON.stringify(garage.list().map((l) => ({ ...l, imageVersion: undefined })));
  const res = await restore({ backup, parts: ["locoImages"] });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ restored: { locoImages: 2 } });
  expect(images.get(3)!.equals(jpeg(7))).toBe(true);
  expect(images.get(1000)!.equals(jpeg(8))).toBe(true);
  expect(garage.get(3)!.imageVersion).toBe(images.version(3)); // the garage knows the versions again
  expect(JSON.stringify(garage.list().map((l) => ({ ...l, imageVersion: undefined })))).toBe(before);
});

it("rejects a bad picture or a picture of an unknown loco and changes nothing (issue #3)", async () => {
  const good = await get();
  const state = () => JSON.stringify([garage.list(), images.addresses().map((a) => images.get(a)!.toString("base64")), cameras.list()]);
  const before = state();
  const bad = async (patch: (b: Record<string, unknown>) => void, message: RegExp) => {
    const b = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
    patch(b);
    const res = await restore({ backup: b });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(message);
    expect(state()).toBe(before);
  };
  await bad((b) => { (b.locoImages as Record<string, string>)["3"] = Buffer.from("GIF89a" + "x".repeat(300)).toString("base64"); }, /Lok-Bild 3: Das ist kein gültiges JPEG/);
  await bad((b) => { (b.locoImages as Record<string, string>)["3"] = "***not base64***"; }, /Lok-Bild 3: kein gültiges Base64/);
  await bad((b) => { (b.locoImages as Record<string, string>)["3"] = jpeg(1, 250 * 1024).toString("base64"); }, /Lok-Bild 3: Das Bild ist zu groß/);
  await bad((b) => { (b.locoImages as Record<string, string>)["4242"] = jpeg(1).toString("base64"); }, /Lok-Bild 4242: Diese Lok gibt es nach der Wiederherstellung nicht/);
  await bad((b) => { (b.locoImages as Record<string, string>)["../x"] = jpeg(1).toString("base64"); }, /zwischen 1 und 9999/);
  await bad((b) => { b.locoImages = ["a"]; }, /Liste erwartet/);
  await bad((b) => { b.garage = [{ address: 3, name: "Nur 3" }]; (b.locoImages as Record<string, string>)["1000"] = jpeg(1).toString("base64"); }, /Lok-Bild 1000: Diese Lok gibt es nach der Wiederherstellung nicht/);
});

it("restoring the garage removes the pictures of locos that are gone, and keeps the others (issue #3)", async () => {
  const backup = await get("?images=0");
  backup.garage = backup.garage.filter((l: { address: number }) => l.address === 3); // 1000 is not in the file
  const res = await restore({ backup, parts: ["garage"] });
  expect(res.statusCode).toBe(200);
  expect(images.has(1000)).toBe(false);
  expect(images.has(3)).toBe(true);
  expect(garage.get(3)!.imageVersion).toBe(images.version(3));
});

it("backs up and restores the rules of the layout, and changes nothing when they are bad", async () => {
  const rule = { id: "r", name: "Halt", enabled: true, trigger: { type: "block", blockId: "b1", occupied: true }, conditions: [], actions: [{ type: "stopLoco" }] };
  layoutRules.set([rule]);
  const backup = await get();
  expect(backup.layoutRules).toEqual([rule]);
  layoutRules.set([]);
  expect((await restore({ backup, parts: ["layoutRules"] })).json()).toEqual({ restored: { layoutRules: 1 } });
  expect(layoutRules.list()).toEqual([rule]);
  const res = await restore({ backup: { ...backup, layoutRules: [{ id: "x" }] }, parts: ["layoutRules"] });
  expect(res.statusCode).toBe(400);
  expect(layoutRules.list()).toEqual([rule]);
  layoutRules.set([]);
});

it("backs up and restores automations and achievements", async () => {
  automations.set(3, [{ id: "a", name: "Licht", trigger: { type: "start" }, actions: [{ type: "function", fn: 1, do: "on" }] }]);
  achievements.onLocoEvents([{ type: "start" }]);
  const backup = await get();
  expect(backup.automations["3"]).toHaveLength(1);
  expect(backup.achievements.anlage.stats.starts).toBe(1);

  automations.set(3, []);
  achievements.reset();
  const res = await restore({ backup, parts: ["automations", "achievements"] });
  expect(res.json()).toEqual({ restored: { automations: 1, achievements: 1 } });
  expect(automations.get(3)[0]).toMatchObject({ id: "a", name: "Licht" });
  expect(achievements.view().stats.starts).toBe(1);
});

it("changes nothing when the automations in the file are bad", async () => {
  automations.set(3, []);
  const backup = await get();
  backup.automations = { "3": [{ id: "x" }] };
  const before = achievements.view().stats.starts;
  const res = await restore({ backup: { ...backup, achievements: { stats: { starts: 99 } } }, parts: ["achievements", "automations"] });
  expect(res.statusCode).toBe(400);
  expect(achievements.view().stats.starts).toBe(before);
});

it("backs up users with hashes, restores them and refuses a backup without an active admin", async () => {
  users.create({ name: "admin", password: "adminadmin" });
  users.create({ name: "anna", password: "annaanna1" });
  const backup = await get();
  expect(backup.users).toHaveLength(2);
  expect(backup.users[0].hash).toMatch(/^scrypt\$/);
  expect(JSON.stringify(backup)).not.toContain("adminadmin");

  users.replaceAll([users.all()[0]!]);
  const res = await restore({ backup, parts: ["users"] });
  expect(res.json()).toEqual({ restored: { users: 2 } });
  expect(users.authenticate("anna", "annaanna1")).toBeDefined();

  const noAdmin = { ...backup, users: backup.users.map((u: object) => ({ ...u, role: "user" })) };
  expect((await restore({ backup: noAdmin, parts: ["users"] })).statusCode).toBe(400);
  expect(users.count()).toBe(2);
});

const house = { id: "h1", levelId: "oben", kind: "house", name: "Rathaus", x: 50, y: 40, z: 0, rot: 0, w: 20, d: 13, floors: 3 };

it("sichert und ersetzt den Plan der Anlage", async () => {
  scenery.replaceAll({ ...structuredClone(EMPTY_SCENERY), objects: [house as never] });
  const backup = await get();
  expect(backup.scenery.objects).toHaveLength(1);
  const before = scenery.get().rev;
  scenery.replaceAll(structuredClone(EMPTY_SCENERY));
  expect(scenery.get().objects).toHaveLength(0);
  expect((await restore({ backup, parts: ["scenery"] })).json()).toEqual({ restored: { scenery: 1 } });
  expect(scenery.get().objects).toHaveLength(1);
  expect(scenery.get().rev).toBeGreaterThan(before);
});

it("ändert nichts, wenn der Plan in der Sicherung ungültig ist", async () => {
  const backup = await get();
  const rev = scenery.get().rev;
  const res = await restore({ backup: { ...backup, layoutRules: [], scenery: { rev: 0, board: { w: -5, d: 1 } } }, parts: ["layoutRules", "scenery"] });
  expect(res.statusCode).toBe(400);
  expect(scenery.get().rev).toBe(rev);
  expect(scenery.get().objects).toHaveLength(1);
});

it("sichert und ersetzt die Lichtgeräte, aber nicht mit ungültiger Adresse", async () => {
  const device = lighting.save({ name: "Stadt", host: "10.0.0.5" });
  const backup = await get();
  expect(backup.lighting).toEqual({ devices: [device] });
  lighting.remove(device.id);
  const bad = await restore({ backup: { ...backup, lighting: { devices: [{ ...device, host: "10.0.0.5/json" }] } }, parts: ["scenery", "lighting"] });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().message).toMatch(/Gerät 1.*Adresse ungültig/);
  expect(lighting.list()).toEqual([]);
  expect((await restore({ backup, parts: ["lighting"] })).json()).toEqual({ restored: { lighting: 1 } });
  expect(lighting.list()).toEqual([device]);
});

it("carries the saved CV values, keeps them for an old file and changes nothing for a bad one", async () => {
  cvProfiles.save(24, { 3: 20, 8: 145 });
  const b = await get();
  expect(b.cvProfiles["24"].values).toEqual({ 3: 20, 8: 145 });
  cvProfiles.save(24, { 3: 99 });
  const { cvProfiles: _cv, ...old } = b;
  expect((await restore({ backup: old })).statusCode).toBe(200);
  expect(cvProfiles.get(24)!.values[3]).toBe(99);
  expect((await restore({ backup: { ...b, cvProfiles: { "24": { values: { 3: 300 }, savedAt: 1 } } }, parts: ["garage", "cvProfiles"] })).statusCode).toBe(400);
  expect(cvProfiles.get(24)!.values[3]).toBe(99);
  expect((await restore({ backup: b, parts: ["cvProfiles"] })).json().restored).toEqual({ cvProfiles: 1 });
  expect(cvProfiles.get(24)!.values).toEqual({ 3: 20, 8: 145 });
});

const square: [number, number][] = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]];

describe("Kamerazonen", () => {
  let camId: string;
  beforeEach(() => { zones.replaceAll([]); cameras.replaceAll([{ id: "cam1", name: "Bahnhof", kind: "snapshot", url: "http://cam.local/snap.jpg" }]); camId = "cam1"; });

  it("sichert die Zonen und bringt sie zurück", async () => {
    const z = zones.create({ name: "Gleis 1", cameraId: camId, mode: "occupancy", polygon: square });
    const backup = await get();
    expect(backup.zones).toEqual([z]);
    zones.remove(z.id);
    expect((await restore({ backup, parts: ["zones"] })).json()).toEqual({ restored: { zones: 1 } });
    expect(zones.list()).toEqual([z]);
  });

  it("lehnt eine Zone ohne Kamera vor jeder Änderung ab", async () => {
    const backup = await get();
    const lonely = { id: "z1", name: "Gleis 9", cameraId: "weg", mode: "occupancy", polygon: square };
    const res = await restore({ backup: { ...backup, garage: [{ address: 77, name: "Neu" }], zones: [lonely] }, parts: ["garage", "zones"] });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Gleis 9/);
    expect(garage.get(77)).toBeUndefined();
    expect(zones.list()).toEqual([]);
  });

  it("prüft die Zonen gegen die Kameras aus der Datei, wenn sie mit zurückkommen", async () => {
    const backup = await get();
    const z = { id: "z1", name: "Gleis 1", cameraId: "neu1", mode: "occupancy", polygon: square };
    const cams = [{ id: "neu1", name: "Neu", kind: "mjpeg", url: "http://x.local/" }];
    expect((await restore({ backup: { ...backup, cameras: cams, zones: [z] }, parts: ["cameras", "zones"] })).statusCode).toBe(200);
    expect(zones.list().map((x) => x.id)).toEqual(["z1"]);
    cameras.replaceAll([{ id: "cam1", name: "Bahnhof", kind: "snapshot", url: "http://cam.local/snap.jpg" }]);
    zones.replaceAll([]);
    expect((await restore({ backup: { ...backup, zones: [z] }, parts: ["zones"] })).statusCode).toBe(400); // neu1 gibt es nicht mehr
  });

  it("lehnt Kameras ab, wenn eine bestehende Zone ihre Kamera verlöre", async () => {
    zones.create({ name: "Gleis 1", cameraId: camId, mode: "occupancy", polygon: square });
    const backup = await get();
    const res = await restore({ backup: { ...backup, cameras: [] }, parts: ["cameras"] });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/Gleis 1/);
    expect(cameras.list()).toHaveLength(1);
    expect((await restore({ backup: { ...backup, cameras: [] }, parts: ["cameras", "zones"], })).statusCode).toBe(400); // Zonen der Datei ebenfalls ohne Kamera
    expect((await restore({ backup: { ...backup, cameras: [], zones: [] }, parts: ["cameras", "zones"] })).statusCode).toBe(200);
  });

  it("lässt alte Sicherungen ohne Zonen die Zonen unverändert", async () => {
    const z = zones.create({ name: "Gleis 1", cameraId: camId, mode: "occupancy", polygon: square });
    const { zones: _z, ...old } = await get();
    expect((await restore({ backup: old })).statusCode).toBe(200);
    expect(zones.list()).toEqual([z]);
  });

  it("erlaubt ein Gleisbild, das eine unbekannte Zone nennt", async () => {
    runner.replaceAll({ trips: [], lateLimit: 5 });
    const backup = await get();
    const tiles = [{ id: "g1", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "camera", zone: "gibtsnicht" } }];
    const res = await restore({ backup: { ...backup, layout: { ...layout, tiles, blocks: [{ id: "b1", name: "Gleis 1", tileIds: ["g1"] }] } }, parts: ["layout"] });
    expect(res.statusCode).toBe(200);
    box.save(layout);
  });

  it("spielt Kameras und Zonen vor dem Gleisbild ein, das sie nennt", async () => {
    runner.replaceAll({ trips: [], lateLimit: 5 });
    const using = (zone: string) => ({ ...layout, tiles: [{ id: "g1", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "camera", zone } }] });
    zones.create({ name: "Alt", cameraId: camId, mode: "occupancy", polygon: square });
    const [old] = zones.list();
    box.save(using(old!.id));
    const backup = await get();
    const z = { id: "neu", name: "Gleis 1", cameraId: "neu1", mode: "occupancy", polygon: square };
    const cams = [{ id: "neu1", name: "Neu", kind: "mjpeg", url: "http://x.local/" }];
    // Jeder Zustand, den Regeln und Sicherung unterwegs sehen, kennt zum neuen Gleisbild auch die neuen Zonen.
    const seen: string[] = [];
    const onState = () => seen.push(`${(box.get().tiles[0]!.feedback as { zone: string }).zone} ${zones.list().map((x) => x.id)} ${cameras.list().map((c) => c.id)}`);
    station.on("state", onState);
    const res = await restore({ backup: { ...backup, layout: using("neu"), cameras: cams, zones: [z] }, parts: ["layout", "cameras", "zones"] });
    station.off("state", onState);
    expect(res.json()).toEqual({ restored: { layout: 1, cameras: 1, zones: 1 } });
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(["neu neu neu1"]));
    box.save(layout);
  });

  it("löst beim Wiederherstellen keine Regel aus, weder eine alte noch eine neue", async () => {
    runner.replaceAll({ trips: [], lateLimit: 5 });
    const z = zones.create({ name: "Gleis 1", cameraId: camId, mode: "occupancy", polygon: square });
    const tiles = (feedback: object) => [{ id: "g1", x: 0, y: 0, kind: "straight", rot: 0, feedback }, { id: "w1", x: 1, y: 0, kind: "turnoutLeft", rot: 0, address: 11 }];
    box.save({ ...layout, tiles: tiles({ bus: "camera", zone: z.id }) });
    const calls: string[] = [];
    const store = new LayoutRuleStore(undefined, (ids) => engine.cancelPending(ids));
    const engine: LayoutRuleEngine = new LayoutRuleEngine(store, () => box.get(), {
      setTile: async (id, state) => { calls.push(`${id} ${state}`); }, requestRoute: () => ({ ok: true }), releaseRoute: () => {}, activeRoutes: () => [], locosIn: () => [], stopLoco: () => {},
    });
    const free = [{ id: "r", name: "B frei", enabled: true, trigger: { type: "block", blockId: "b1", occupied: false }, conditions: [], actions: [{ type: "tile", tileId: "w1", state: 1 }] }];
    store.set(free);
    // Die Kamera meldet belegt; der R-BUS-Melder des neuen Gleisbilds meldet schon frei.
    const onState = () => engine.onState({ ...station.snapshot(), connected: true, rmbus: [{ module: 1, inputs: [false] }], cameraZones: [{ id: z.id, mode: "occupancy", occupied: true, locos: [] }] });
    station.on("state", onState);
    try {
      station.notify();
      const service = new BackupService(garage, box, cameras, trains, runner, images, () => station.notify(), { layoutRules: store, zones, holdRules: (f) => engine.hold(f) });
      const file = { format: "openstellwerk-backup", version: 1, layout: { ...layout, tiles: tiles({ bus: "rbus", module: 1, input: 1 }) } };
      for (const rules of [[], free]) {
        service.restore({ ...file, layoutRules: rules });
        station.notify();
        expect(calls).toEqual([]);
        store.set(free);
        box.save({ ...layout, tiles: tiles({ bus: "camera", zone: z.id }) });
      }
      store.set(free);
      box.save(file.layout); // ohne Wiederherstellung löst derselbe Wechsel aus
      expect(calls).toEqual(["w1 1"]);
    } finally { station.off("state", onState); box.save(layout); }
  });

  it("lässt wartende Aktionen stehen, wenn weder Regeln noch Gleisbild oder Zonen wiederhergestellt werden", async () => {
    const file = await get();
    const held: string[] = [];
    const service = new BackupService(garage, box, cameras, trains, runner, images, () => {}, { zones, layoutRules: new LayoutRuleStore(), holdRules: (f) => { held.push("ruht"); return f(); } });
    const parts = (...p: ("garage" | "cameras" | "trains" | "layout" | "zones" | "layoutRules")[]) => { held.length = 0; service.restore({ ...file, layoutRules: [] }, p); return held.length; };
    expect([parts("garage"), parts("cameras"), parts("garage", "cameras")]).toEqual([0, 0, 0]);
    expect([parts("layout"), parts("zones"), parts("layoutRules"), parts("garage", "zones")]).toEqual([1, 1, 0, 1]); // Regeln allein: Was sich an ihnen nicht ändert, wartet weiter
    held.length = 0;
    service.restore({ format: file.format, version: 1, garage: file.garage }, ["garage", "layout"]); // gewählt, aber nicht enthalten
    expect(held).toEqual([]);
  });

  it("streicht beim Wiederherstellen der Regeln keinen geplanten Lokstopp einer unveränderten Regel", () => {
    vi.useFakeTimers();
    try {
      const stops: number[] = [];
      const store = new LayoutRuleStore(undefined, (ids) => engine.cancelPending(ids));
      const engine: LayoutRuleEngine = new LayoutRuleEngine(store, () => box.get(), {
        setTile: async () => {}, requestRoute: () => ({ ok: true }), releaseRoute: () => {}, activeRoutes: () => [], locosIn: () => [3], stopLoco: (a) => { stops.push(a); },
      });
      box.save({ ...layout, tiles: [{ id: "g1", x: 0, y: 0, kind: "straight", rot: 0, feedback: { bus: "rbus", module: 1, input: 1 } }] });
      const stop = { id: "halt", name: "Halt", enabled: true, trigger: { type: "block", blockId: "b1", occupied: true }, conditions: [], actions: [{ type: "stopLoco", delayMs: 1000 }] };
      const other = { id: "o", name: "Alt", enabled: true, trigger: { type: "manual" }, conditions: [], actions: [{ type: "route", routeId: "r1", do: "request" }] };
      store.set([stop, other]);
      const state = (occupied: boolean) => engine.onState({ ...station.snapshot(), connected: true, rmbus: [{ module: 1, inputs: [occupied] }] });
      state(false);
      state(true);
      const service = new BackupService(garage, box, cameras, trains, runner, images, () => state(true), { layoutRules: store, zones, holdRules: (f) => engine.hold(f) });
      service.restore({ format: "openstellwerk-backup", version: 1, layoutRules: [stop, { ...other, name: "Neu" }] });
      vi.advanceTimersByTime(1000);
      expect(stops).toEqual([3]);
    } finally { vi.useRealTimers(); box.save(layout); }
  });

  it("meldet den neuen Stand auch dann, wenn er sich nicht speichern ließ", async () => {
    const file = await get();
    let told = 0;
    const service = new BackupService(garage, box, cameras, trains, runner, images, () => { told++; }, { zones });
    const spy = vi.spyOn(JsonFile, "flushPending").mockImplementation(() => { throw new Error("voll"); });
    try { expect(() => service.restore(file, ["zones"])).toThrow(/nicht gespeichert: voll/); } finally { spy.mockRestore(); }
    expect(told).toBe(1);
  });

  it("sagt, was fehlt, wenn nur die Kameras gewählt sind und eine Zone ihre verlöre", async () => {
    zones.create({ name: "Gleis 1", cameraId: camId, mode: "occupancy", polygon: square });
    const res = await restore({ backup: { ...await get(), cameras: [] }, parts: ["cameras"] });
    expect(res.json().message).toMatch(/„Gleis 1“.*Kamera.*fehlt in dieser Sicherung.*Kamerazonen/);
  });

  it("lehnt Zonen bei angeforderter Fahrstraße ab", async () => {
    const backup = await get();
    const spy = vi.spyOn(box, "busyReason").mockReturnValue("Es sind noch Fahrstraßen angefordert; zuerst auflösen");
    const res = await restore({ backup: { ...backup, zones: [] }, parts: ["zones"] });
    spy.mockRestore();
    expect(res.statusCode).toBe(409);
  });
});
