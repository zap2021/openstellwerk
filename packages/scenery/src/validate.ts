import { LIGHT_KINDS, LIMITS, OBJECT_KINDS, type Light, type Level, type Output, type Point, type Scenery, type SceneryObject, type Terrain, type Track } from "./types.js";
import { outputKey, repeatedLed } from "./rooms.js";

/** Steht als Teil der Adresse in Anfragen, deshalb keine Punkte und Schrägstriche. */
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const MAX_POINTS = 200;
const MAX_LEVELS = 16;
const MAX_LED = 1199;

type Rec = Record<string, unknown>;

function fail(msg: string): never {
  throw new Error(msg);
}

function rec(v: unknown, where: string): Rec {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : fail(`${where}: ungültig`);
}

function arr(v: unknown, what: string): unknown[] {
  return Array.isArray(v) ? v : fail(`${what} müssen eine Liste sein`);
}

function num(v: unknown, min: number, max: number, where: string, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail(`${where}: ${what} muss eine Zahl von ${min} bis ${max} sein`);
  return v;
}

function int(v: unknown, min: number, max: number, where: string, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return fail(`${where}: ${what} muss eine ganze Zahl von ${min} bis ${max} sein`);
  return v;
}

function text(v: unknown, max: number, where: string, what: string, required = false): string | undefined {
  if (v === undefined || v === null) return required ? fail(`${where}: ${what} fehlt`) : undefined;
  if (typeof v !== "string") return fail(`${where}: ${what} muss Text sein`);
  const s = v.trim();
  if (!s) return required ? fail(`${where}: ${what} fehlt`) : undefined;
  if (s.length > max) return fail(`${where}: ${what} darf höchstens ${max} Zeichen haben`);
  return s;
}

function color(v: unknown, where: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !COLOR.test(v)) return fail(`${where}: Farbe muss die Form #rrggbb haben`);
  return v;
}

function ident(v: unknown, kind: string, seen: Set<string>): string {
  if (typeof v !== "string" || !ID.test(v)) return fail(`${kind}: ungültige Id`);
  if (seen.has(v)) return fail(`${kind} ${v}: Id doppelt vergeben`);
  seen.add(v);
  return v;
}

function points(v: unknown, where: string, min: number): Point[] {
  const list = arr(v, `${where}: Punkte`);
  if (list.length < min) return fail(`${where}: mindestens ${min} Punkte nötig`);
  if (list.length > MAX_POINTS) return fail(`${where}: höchstens ${MAX_POINTS} Punkte erlaubt`);
  return list.map((p, i) => {
    if (!Array.isArray(p) || p.length !== 2) return fail(`${where}: Punkt ${i + 1} ungültig`);
    return [num(p[0], -5000, 5000, where, `Punkt ${i + 1} x`), num(p[1], -5000, 5000, where, `Punkt ${i + 1} y`)] as Point;
  });
}

function level(v: unknown, i: number, ids: Set<string>): Level {
  const r = rec(v, `Ebene ${i + 1}`);
  const where = `Ebene ${typeof r.name === "string" && r.name ? `„${r.name}“` : i + 1}`;
  return { id: ident(r.id, where, ids), name: text(r.name, 60, where, "Name", true)!, z: num(r.z, -300, 300, where, "Höhe") };
}

function terrain(v: unknown, i: number, ids: Set<string>, levels: Set<string>): Terrain {
  const r = rec(v, `Gelände ${i + 1}`);
  const where = `Gelände ${i + 1}`;
  const t: Terrain = {
    id: ident(r.id, where, ids), levelId: text(r.levelId, 80, where, "Ebene", true)!,
    points: points(r.points, where, 3), z: num(r.z, -300, 300, where, "Höhe"), height: num(r.height, -300, 300, where, "Dicke"),
  };
  if (!levels.has(t.levelId)) return fail(`${where}: unbekannte Ebene ${t.levelId}`);
  return t;
}

function track(v: unknown, i: number, ids: Set<string>, levels: Set<string>): Track {
  const r = rec(v, `Gleis ${i + 1}`);
  const where = `Gleis ${i + 1}`;
  const t: Track = { id: ident(r.id, where, ids), levelId: text(r.levelId, 80, where, "Ebene", true)!, points: points(r.points, where, 2), closed: r.closed === true };
  if (!levels.has(t.levelId)) return fail(`${where}: unbekannte Ebene ${t.levelId}`);
  return t;
}

function object(v: unknown, i: number, ids: Set<string>, levels: Set<string>): SceneryObject {
  const r = rec(v, `Objekt ${i + 1}`);
  const name = text(r.name, 60, `Objekt ${i + 1}`, "Name");
  const where = `„${name ?? (typeof r.id === "string" ? r.id : i + 1)}“`;
  if (typeof r.kind !== "string" || !OBJECT_KINDS.includes(r.kind as SceneryObject["kind"])) return fail(`${where}: unbekannte Art`);
  const o: SceneryObject = {
    id: ident(r.id, `Objekt ${where}`, ids), levelId: text(r.levelId, 80, where, "Ebene", true)!, kind: r.kind as SceneryObject["kind"],
    x: num(r.x, -5000, 5000, where, "x"), y: num(r.y, -5000, 5000, where, "y"), z: num(r.z, -300, 300, where, "Höhe"),
    rot: int(r.rot, 0, 359, where, "Drehung"), w: num(r.w, 0.5, 500, where, "Breite"), d: num(r.d, 0.5, 500, where, "Tiefe"),
  };
  if (name) o.name = name;
  if (!levels.has(o.levelId)) return fail(`${where}: unbekannte Ebene ${o.levelId}`);
  if (r.floors !== undefined) o.floors = int(r.floors, 1, 8, where, "Etagen");
  const roof = text(r.roof, 20, where, "Dach");
  if (roof) o.roof = roof;
  const c = color(r.color, where);
  if (c) o.color = c;
  if (r.points !== undefined) o.points = points(r.points, where, 0);
  return o;
}

function output(v: unknown, where: string): Output {
  const r = rec(v, `${where}: Ausgang`);
  if (r.type === "wled") {
    const deviceId = text(r.deviceId, 80, where, "Gerät", true)!;
    const list = arr(r.leds, `${where}: LED-Bereiche`);
    if (!list.length) return fail(`${where}: mindestens ein LED-Bereich nötig`);
    if (list.length > LIMITS.ledRanges) return fail(`${where}: höchstens ${LIMITS.ledRanges} LED-Bereiche erlaubt`);
    const leds = list.map((p) => {
      if (!Array.isArray(p) || p.length !== 2) return fail(`${where}: LED-Bereich ungültig`);
      const a = int(p[0], 0, MAX_LED, where, "LED-Nummer");
      const b = int(p[1], 0, MAX_LED, where, "LED-Nummer");
      if (b < a) return fail(`${where}: LED-Bereich ${a} bis ${b} läuft rückwärts`);
      return [a, b] as [number, number];
    });
    const twice = repeatedLed(leds);
    if (twice !== undefined) return fail(`${where}: LED ${twice} ist doppelt angegeben`);
    return { type: "wled", deviceId, leds };
  }
  if (r.type === "turnout") {
    const o: Output = { type: "turnout", address: int(r.address, 1, 16384, where, "Adresse") };
    if (typeof r.invert === "boolean") o.invert = r.invert;
    return o;
  }
  if (r.type === "ext") {
    return { type: "ext", address: int(r.address, 1, LIMITS.extAddress, where, "Adresse"), on: int(r.on, 0, 255, where, "Wert für an"), off: int(r.off, 0, 255, where, "Wert für aus") };
  }
  return fail(`${where}: unbekannte Ausgangsart`);
}

function light(v: unknown, i: number, ids: Set<string>, objects: Map<string, SceneryObject>): Light {
  const r = rec(v, `Licht ${i + 1}`);
  const name = text(r.name, 60, `Licht ${i + 1}`, "Name", true)!;
  const where = `Licht „${name}“`;
  const l: Light = { id: ident(r.id, where, ids), objectId: text(r.objectId, 80, where, "Objekt", true)!, name };
  const obj = objects.get(l.objectId);
  if (!obj) return fail(`${where}: unbekanntes Objekt ${l.objectId}`);
  if (!LIGHT_KINDS.includes(obj.kind)) return fail(`${where}: an diesem Objekt (${obj.name ?? obj.id}) kann kein Licht hängen`);
  if (r.output !== undefined) l.output = output(r.output, where);
  const c = color(r.color, where);
  if (c) l.color = c;
  if (r.floor !== undefined) l.floor = int(r.floor, 0, 7, where, "Etage");
  if (r.part !== undefined) {
    if (r.part !== "left" && r.part !== "right" && r.part !== "all") return fail(`${where}: Teil muss left, right oder all sein`);
    l.part = r.part;
  }
  return l;
}

/** Zwei Lichter dürfen weder dieselbe LED noch dieselbe Z21-Adresse schalten. */
function checkOverlaps(lights: Light[]): void {
  const leds = new Map<string, Light[]>();
  const keys = new Map<string, Light>();
  for (const l of lights) {
    const o = l.output;
    if (!o) continue;
    if (o.type === "wled") {
      const owners = leds.get(o.deviceId) ?? [];
      leds.set(o.deviceId, owners);
      for (const [a, b] of o.leds) for (let n = a; n <= b; n++) {
        const other = owners[n];
        if (other) return fail(`LED ${n} an Gerät ${o.deviceId} gehört zu „${other.name}“ und zu „${l.name}“`);
        owners[n] = l;
      }
    } else {
      const k = outputKey(o)!;
      const other = keys.get(k);
      if (other) return fail(`Adresse ${o.address} wird von „${other.name}“ und „${l.name}“ gleichzeitig geschaltet`);
      keys.set(k, l);
    }
  }
}

export function validateScenery(input: unknown): Scenery {
  const r = rec(input, "Plan");
  const b = rec(r.board, "Grundfläche");
  const board = { w: num(b.w, 1, LIMITS.board, "Grundfläche", "Breite"), d: num(b.d, 1, LIMITS.board, "Grundfläche", "Tiefe") };
  const levelsIn = arr(r.levels, "Ebenen");
  if (!levelsIn.length) return fail("Es muss mindestens eine Ebene geben");
  if (levelsIn.length > MAX_LEVELS) return fail(`Höchstens ${MAX_LEVELS} Ebenen erlaubt`);
  const objectsIn = arr(r.objects, "Objekte");
  if (objectsIn.length > LIMITS.objects) return fail(`Höchstens ${LIMITS.objects} Objekte erlaubt`);
  const lightsIn = arr(r.lights, "Lichter");
  if (lightsIn.length > LIMITS.lights) return fail(`Höchstens ${LIMITS.lights} Lichter erlaubt`);
  const terrainIn = arr(r.terrain, "Gelände");
  const tracksIn = arr(r.tracks, "Gleise");
  if (terrainIn.length > LIMITS.objects || tracksIn.length > LIMITS.objects) return fail(`Höchstens ${LIMITS.objects} Gelände- und Gleisstücke erlaubt`);
  const rev = int(r.rev, 0, Number.MAX_SAFE_INTEGER, "Plan", "Stand");

  const levelIds = new Set<string>();
  const levels = levelsIn.map((v, i) => level(v, i, levelIds));
  const ids = new Set<string>();
  const t = terrainIn.map((v, i) => terrain(v, i, ids, levelIds));
  const tr = tracksIn.map((v, i) => track(v, i, ids, levelIds));
  const objects = objectsIn.map((v, i) => object(v, i, ids, levelIds));
  const byId = new Map(objects.map((o) => [o.id, o]));
  const lights = lightsIn.map((v, i) => light(v, i, ids, byId));
  checkOverlaps(lights);
  return { rev, board, levels, terrain: t, tracks: tr, objects, lights };
}
