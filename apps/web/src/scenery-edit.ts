import { LIGHT_KINDS, LIMITS, outputKey, repeatedLed, type Level, type Light, type ObjectKind, type Output, type Point, type Scenery, type SceneryObject, type Terrain, type Track } from "@openstellwerk/scenery";
import { kindName, placeName } from "./light-data";

/*
 * Bearbeiten des Plans ohne Oberfläche: Jede Funktion liefert einen neuen Plan und lässt den alten stehen, damit
 * Rückgängig nur Stände merken muss. Wird eine Grenze des Plans überschritten, wirft sie mit einer Meldung für den Bediener.
 */

export const newId = () => Math.random().toString(36).slice(2, 10);
const MAX_LED = 1199, MAX_LEVELS = 16, MAX_POINTS = 200;
const cent = (n: number) => Math.round(n * 100) / 100;

/** Übliche Größen in H0 mit den ersten Räumen. */
const NEW: Record<ObjectKind, { size: Partial<SceneryObject> & { w: number; d: number }; rooms: Partial<Light>[] }> = {
  house: { size: { w: 12, d: 10, floors: 2 }, rooms: [{ name: "Raum 1" }, { name: "Raum 2" }] },
  church: { size: { w: 27, d: 10 }, rooms: [{ name: "Kirchenschiff", floor: 0, part: "right" }, { name: "Turm", floor: 0, part: "left" }] },
  hall: { size: { w: 24, d: 14, floors: 1 }, rooms: [{ name: "Raum 1" }] },
  lampGroup: { size: { w: 1, d: 1, points: [[0, 0]] }, rooms: [{ name: "Alle Leuchten" }] },
  tree: { size: { w: 3, d: 3 }, rooms: [] },
  platform: { size: { w: 60, d: 6 }, rooms: [] },
  street: { size: { w: 60, d: 11 }, rooms: [] },
};

/* ---- Lage ---- */

/** Dreht wie die Darstellung: im Uhrzeigersinn von oben. */
function turned([x, y]: Point, rot: number): Point {
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c - y * s, x * s + y * c];
}

/** Umriss um den Mittelpunkt, bei Gruppen mit allen Stücken. */
function outline(o: SceneryObject): { x0: number; x1: number; y0: number; y1: number } {
  const spots: Point[] = (o.kind === "lampGroup" || o.kind === "tree") && o.points?.length ? o.points : [[0, 0]];
  const all = spots.flatMap(([x, y]) => [-1, 1].flatMap((i) => [-1, 1].map((k) => turned([x + (i * o.w) / 2, y + (k * o.d) / 2], o.rot))));
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function clamp(v: number, lo: number, hi: number, size: number): number {
  const a = Math.ceil(-lo - 1e-6), b = Math.floor(size - hi + 1e-6);
  return a > b ? Math.round((size - lo - hi) / 2) : Math.min(b, Math.max(a, v)); // größer als die Grundfläche: mittig
}

function inside(points: Point[], [x, y]: Point): boolean {
  let hit = false;
  for (let i = 0, k = points.length - 1; i < points.length; k = i++) {
    const [ax, ay] = points[i]!, [bx, by] = points[k]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
  }
  return hit;
}

const top = (t: Terrain) => Math.max(t.z, t.z + t.height);
const terrainOf = (s: Scenery, levelId: string) => s.terrain.filter((t) => t.levelId === levelId);

/** Höchstes Gelände unter dem Punkt, Höhe über der Ebene; ohne Gelände 0. Straßen und Bahnsteige zählen nicht. */
export function surfaceAt(s: Scenery, levelId: string, p: Point): number {
  return Math.max(0, ...terrainOf(s, levelId).filter((t) => inside(t.points, p)).map(top));
}

/** Auf die Grundfläche geschoben und aufs Gelände gestellt. */
function placed(s: Scenery, o: SceneryObject): SceneryObject {
  const { x0, x1, y0, y1 } = outline(o), x = clamp(o.x, x0, x1, s.board.w), y = clamp(o.y, y0, y1, s.board.d);
  return { ...o, x, y, z: surfaceAt(s, o.levelId, [x, y]) };
}

const change = (s: Scenery, id: string, f: (o: SceneryObject) => SceneryObject): Scenery => ({ ...s, objects: s.objects.map((o) => (o.id === id ? f(o) : o)) });

/* ---- Objekte ---- */

function room(s: Scenery, extra: number) {
  if (s.objects.length >= LIMITS.objects) throw new Error(`Der Plan ist voll: höchstens ${LIMITS.objects} Objekte.`);
  if (s.lights.length + extra > LIMITS.lights) throw new Error(`Der Plan ist voll: höchstens ${LIMITS.lights} Lichter.`);
}

/** „Haus“, „Haus 2“, … oder die nächste freie Nummer hinter dem Namen. */
function freeName(s: Scenery, name: string): string {
  const taken = new Set(s.objects.map((o) => o.name));
  if (!taken.has(name)) return name;
  const [, stem, digits] = /^(.*?)\s*(\d{1,6})?$/.exec(name)!;
  for (let n = Number(digits ?? 1) + 1; ; n++) {
    const next = `${stem!.slice(0, 52)} ${n}`;
    if (!taken.has(next)) return next;
  }
}

/** Maße, die sich schon vor dem Setzen wählen lassen. */
export type Size = Partial<Pick<SceneryObject, "w" | "d" | "floors" | "rot">>;
export const usualSize = (kind: ObjectKind) => NEW[kind].size;

const fresh = (kind: ObjectKind, id: string, at: Point, levelId: string, size: Size): SceneryObject =>
  ({ id, levelId, kind, x: Math.round(at[0]), y: Math.round(at[1]), z: 0, rot: 0, ...structuredClone(NEW[kind].size), ...size });

/** Umriss dessen, was `addObject` hier hinstellen würde, und wie hoch über der Ebene es stünde. */
export function preview(s: Scenery, kind: ObjectKind, at: Point, levelId: string, size: Size = {}): { points: Point[]; height: number } {
  const o = placed(s, fresh(kind, "", at, levelId, size)), w = Math.max(o.w, 2) / 2, d = Math.max(o.d, 2) / 2; // eine Laterne wäre sonst nur ein Punkt
  return { points: ([[-w, -d], [w, -d], [w, d], [-w, d]] as Point[]).map((p) => { const [x, y] = turned(p, o.rot); return [o.x + x, o.y + y]; }), height: o.z };
}

export function addObject(s: Scenery, kind: ObjectKind, at: Point, levelId: string, size: Size = {}): { scenery: Scenery; id: string } {
  const { rooms } = NEW[kind], id = newId();
  room(s, rooms.length);
  const o = fresh(kind, id, at, levelId, size);
  if (LIGHT_KINDS.includes(kind)) o.name = freeName(s, kindName(o));
  const lights = rooms.map((r) => ({ id: newId(), objectId: id, name: "", ...r }));
  return { scenery: { ...s, objects: [...s.objects, placed(s, o)], lights: [...s.lights, ...lights] }, id };
}

/** `undefined` entfernt einen Wert. Räume, deren Etage wegfällt, verteilt die Darstellung wieder von selbst. */
export function patchObject(s: Scenery, id: string, p: Partial<SceneryObject>): Scenery {
  const moves = (["x", "y", "rot", "w", "d", "levelId", "points"] as const).some((k) => k in p);
  const next = change(s, id, (o) => {
    const n = { ...o, ...p };
    for (const k of Object.keys(p) as (keyof SceneryObject)[]) if (p[k] === undefined) delete n[k];
    return moves ? { ...placed(s, n), ...(p.z === undefined ? {} : { z: p.z }) } : n;
  });
  const { floors } = p;
  if (floors === undefined) return next;
  return { ...next, lights: s.lights.map((l) => { if (l.objectId !== id || (l.floor ?? 0) < floors) return l; const { floor: _, part: __, ...rest } = l; return rest; }) };
}

/** Raster 1 cm, bleibt mit dem ganzen Umriss auf der Grundfläche. */
export function moveObject(s: Scenery, id: string, to: Point): Scenery {
  return change(s, id, (o) => placed(s, { ...o, x: Math.round(to[0]), y: Math.round(to[1]) }));
}

/** Schritte 15°; krumme Winkel rasten dabei ein. */
export function rotateObject(s: Scenery, id: string, by: number): Scenery {
  return change(s, id, (o) => placed(s, { ...o, rot: (((Math.round((o.rot + by) / 15) * 15) % 360) + 360) % 360 }));
}

/** Kopie neben dem Original: Räume mit, Anschlüsse nicht, eine LED gehört nur zu einem Raum. */
export function copyObject(s: Scenery, id: string): { scenery: Scenery; id: string } {
  const from = s.objects.find((o) => o.id === id);
  if (!from) throw new Error("Dieses Objekt gibt es nicht mehr.");
  const rooms = s.lights.filter((l) => l.objectId === id), own = newId(), { x0, x1, y0, y1 } = outline(from);
  room(s, rooms.length);
  const dx = Math.ceil(x1 - x0) + 2, dy = Math.ceil(y1 - y0) + 2;
  const spots = ([[dx, 0], [-dx, 0], [0, dy], [0, -dy]] as Point[]).map(([x, y]) => {
    const want = { ...structuredClone(from), id: own, x: Math.round(from.x + x), y: Math.round(from.y + y) }, got = placed(s, want);
    return { got, off: Math.hypot(got.x - want.x, got.y - want.y) };
  });
  const copy = spots.reduce((a, b) => (b.off < a.off ? b : a)).got;
  if (copy.name) copy.name = freeName(s, copy.name);
  const lights = rooms.map(({ output: _, ...l }) => ({ ...l, id: newId(), objectId: own }));
  return { scenery: { ...s, objects: [...s.objects, copy], lights: [...s.lights, ...lights] }, id: own };
}

export function removeObject(s: Scenery, id: string): Scenery {
  return { ...s, objects: s.objects.filter((o) => o.id !== id), lights: s.lights.filter((l) => l.objectId !== id) };
}

export function setRooms(s: Scenery, objectId: string, rooms: Light[]): Scenery {
  const first = s.lights.findIndex((l) => l.objectId === objectId), at = first < 0 ? s.lights.length : first;
  const others = (list: Light[]) => list.filter((l) => l.objectId !== objectId);
  return { ...s, lights: [...others(s.lights.slice(0, at)), ...rooms.map((l) => ({ ...l, objectId })), ...others(s.lights.slice(at))] };
}

/** Weiterer Mast einer Laternengruppe an dieser Stelle des Plans. */
export function addPost(s: Scenery, id: string, at: Point): Scenery {
  return change(s, id, (o) => {
    const points = o.points?.length ? o.points : [[0, 0] as Point];
    if (points.length >= MAX_POINTS) throw new Error(`Höchstens ${MAX_POINTS} Leuchten je Gruppe.`);
    const inBoard = (v: number, size: number) => Math.min(size - 1, Math.max(1, Math.round(v)));
    const [x, y] = turned([inBoard(at[0], s.board.w) - o.x, inBoard(at[1], s.board.d) - o.y], -o.rot);
    return { ...o, points: [...points, [cent(x) + 0, cent(y) + 0]] };
  });
}

export function dropPost(s: Scenery, id: string): Scenery {
  return change(s, id, (o) => ((o.points?.length ?? 0) > 1 ? { ...o, points: o.points!.slice(0, -1) } : o));
}

/* ---- Gelände und Gleise ---- */

/** Ändert das Gelände und nimmt mit, was darauf steht. */
function withTerrain(s: Scenery, terrain: Terrain[]): Scenery {
  const next = { ...s, terrain };
  return { ...next, objects: s.objects.map((o) => {
    const by = surfaceAt(next, o.levelId, [o.x, o.y]) - surfaceAt(s, o.levelId, [o.x, o.y]);
    return by ? { ...o, z: cent(o.z + by) } : o;
  }) };
}

/** 5 cm hoch; liegt es ganz auf anderem Gelände, stapelt es sich darauf. */
export function addTerrain(s: Scenery, levelId: string, points: Point[]): { scenery: Scenery; id: string } {
  if (s.terrain.length >= LIMITS.objects) throw new Error(`Der Plan ist voll: höchstens ${LIMITS.objects} Geländestücke.`);
  const id = newId(), z = Math.min(...points.map((p) => surfaceAt(s, levelId, p)));
  return { scenery: withTerrain(s, [...s.terrain, { id, levelId, points, z, height: 5 }]), id };
}

export const patchTerrain = (s: Scenery, id: string, p: Partial<Pick<Terrain, "z" | "height">>): Scenery => withTerrain(s, s.terrain.map((t) => (t.id === id ? { ...t, ...p } : t)));

export function addTrack(s: Scenery, levelId: string, points: Point[], closed: boolean): { scenery: Scenery; id: string } {
  if (s.tracks.length >= LIMITS.objects) throw new Error(`Der Plan ist voll: höchstens ${LIMITS.objects} Gleise.`);
  const id = newId();
  return { scenery: { ...s, tracks: [...s.tracks, { id, levelId, points, closed }] }, id };
}

export const patchTrack = (s: Scenery, id: string, p: Partial<Pick<Track, "closed">>): Scenery => ({ ...s, tracks: s.tracks.map((t) => (t.id === id ? { ...t, ...p } : t)) });

/** Löscht ein Gelände oder ein Gleis. */
export const removePath = (s: Scenery, id: string): Scenery => withTerrain({ ...s, tracks: s.tracks.filter((t) => t.id !== id) }, s.terrain.filter((t) => t.id !== id));

/** Wo der Blick durch einen Bildpunkt die Höhe `h` über der Ebene trifft. */
export type GroundAt = (h: number) => Point | undefined;

/** Von der höchsten Fläche abwärts: die erste, die der Blick wirklich trifft. */
function seen(s: Scenery, levelId: string, groundAt: GroundAt, [ox, oy]: Point): { p: Point; h: number } | undefined {
  for (const h of [...new Set(terrainOf(s, levelId).map(top))].sort((a, b) => b - a)) {
    const g = h > 0 ? groundAt(h) : undefined, p: Point | undefined = g && [g[0] + ox, g[1] + oy];
    if (p && surfaceAt(s, levelId, p) === h) return { p, h };
  }
  const g = groundAt(0);
  return g && { p: [g[0] + ox, g[1] + oy], h: 0 };
}

/** Punkt auf Gelände oder Ebene unter dem Finger, um `offset` versetzt (Griff am Objekt). */
export const landing = (s: Scenery, levelId: string, groundAt: GroundAt, offset: Point = [0, 0]): Point | undefined => seen(s, levelId, groundAt, offset)?.p;

export function terrainAt(s: Scenery, levelId: string, groundAt: GroundAt): string | undefined {
  const at = seen(s, levelId, groundAt, [0, 0]);
  return at && at.h > 0 ? terrainOf(s, levelId).find((t) => top(t) === at.h && inside(t.points, at.p))?.id : undefined;
}

export function trackAt(s: Scenery, levelId: string, [x, y]: Point, reach: number): string | undefined {
  let best: { id: string; far: number } | undefined;
  for (const t of s.tracks) {
    if (t.levelId !== levelId) continue;
    const line = t.closed ? [...t.points, t.points[0]!] : t.points;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1]!, [bx, by] = line[i]!, len = (bx - ax) ** 2 + (by - ay) ** 2;
      const k = len ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len)) : 0;
      const far = Math.hypot(ax + k * (bx - ax) - x, ay + k * (by - ay) - y);
      if (far <= reach && (!best || far < best.far)) best = { id: t.id, far };
    }
  }
  return best?.id;
}

/* ---- Grundfläche und Ebenen ---- */

/** Was auf der neuen Grundfläche keinen Platz mehr hätte, als Meldung; was schon vorher überstand, zählt nicht. */
export function boardProblem(s: Scenery, board: Scenery["board"]): string | undefined {
  const lost = (x0: number, x1: number, y0: number, y1: number) => {
    const out = (b: Scenery["board"]) => x0 < -0.01 || y0 < -0.01 || x1 > b.w + 0.01 || y1 > b.d + 0.01;
    return out(board) && !out(s.board);
  };
  const path = ({ points }: { points: Point[] }) => { const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]); return lost(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)); };
  const names = [
    ...s.objects.filter((o) => { const b = outline(o); return lost(o.x + b.x0, o.x + b.x1, o.y + b.y0, o.y + b.y1); }).map((o) => (o.name ? `„${o.name}“` : kindName(o))),
    ...s.terrain.filter(path).map(() => "Gelände"), ...s.tracks.filter(path).map(() => "Gleis"),
  ];
  if (!names.length) return undefined;
  const count = new Map<string, number>();
  for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
  const list = [...count].sort(([a], [b]) => Number(b.startsWith("„")) - Number(a.startsWith("„"))).map(([n, k]) => (k > 1 ? `${k} × ${n}` : n));
  const shown = list.length > 8 ? [...list.slice(0, 7), `${list.length - 7} weitere`] : list;
  return `Auf ${board.w} × ${board.d} cm läge außerhalb: ${shown.join(", ")}. Bitte zuerst verschieben oder löschen.`;
}

export function setBoard(s: Scenery, board: Scenery["board"]): Scenery {
  const problem = boardProblem(s, board);
  if (problem) throw new Error(problem);
  return { ...s, board };
}

/** Neue Ebene unter allen anderen, zum Beispiel für einen Schattenbahnhof. */
export function addLevel(s: Scenery): { scenery: Scenery; id: string } {
  if (s.levels.length >= MAX_LEVELS) throw new Error(`Höchstens ${MAX_LEVELS} Ebenen.`);
  const id = newId(), names = new Set(s.levels.map((l) => l.name));
  let n = s.levels.length + 1;
  while (names.has(`Ebene ${n}`)) n++;
  return { scenery: { ...s, levels: [...s.levels, { id, name: `Ebene ${n}`, z: Math.max(-300, Math.min(...s.levels.map((l) => l.z)) - 25) }] }, id };
}

export const patchLevel = (s: Scenery, id: string, p: Partial<Pick<Level, "name" | "z">>): Scenery => ({ ...s, levels: s.levels.map((l) => (l.id === id ? { ...l, ...p } : l)) });

export const levelEmpty = (s: Scenery, id: string) => ![...s.objects, ...s.terrain, ...s.tracks].some((x) => x.levelId === id);

export function removeLevel(s: Scenery, id: string): Scenery {
  if (s.levels.length < 2) throw new Error("Die letzte Ebene bleibt.");
  if (!levelEmpty(s, id)) throw new Error("Die Ebene ist nicht leer.");
  return { ...s, levels: s.levels.filter((l) => l.id !== id) };
}

/* ---- LED-Bereiche ---- */

export const formatLeds = (leds: [number, number][]) => leds.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");

/** „1-3, 7“, Nummern ab 0 wie in WLED. Tablet-Tastaturen machen aus dem Strich gern einen Gedankenstrich. */
export function parseLeds(text: string): [number, number][] {
  const parts = text.split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error("Mindestens eine LED angeben, zum Beispiel „1-3, 7“.");
  if (parts.length > LIMITS.ledRanges) throw new Error(`Höchstens ${LIMITS.ledRanges} LED-Bereiche je Raum, zusammenhängende LEDs als „1-3“ schreiben.`);
  const leds = parts.map((p): [number, number] => {
    const m = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(p);
    if (!m) throw new Error(`„${p}“ ist keine LED-Nummer. Beispiel: „1-3, 7“.`);
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    if (b < a) throw new Error(`„${p}“ läuft rückwärts.`);
    if (b > MAX_LED) throw new Error(`LED-Nummern gehen von 0 bis ${MAX_LED}.`);
    return [a, b];
  });
  const twice = repeatedLed(leds);
  if (twice !== undefined) throw new Error(`LED ${twice} ist doppelt angegeben.`);
  return leds;
}

/** Warum sich ein LED-Feld nicht lesen lässt. */
export function ledProblem(text: string): string | undefined {
  try { parseLeds(text); return undefined; } catch (e) { return (e as Error).message; }
}

/** Erste LED, die schon zu einem anderen Raum gehört. */
export function ledClash(s: Scenery, light: Light): { led: number; light: Light } | undefined {
  const own = light.output;
  if (own?.type !== "wled") return undefined;
  for (const other of s.lights) {
    const o = other.output;
    if (other.id === light.id || o?.type !== "wled" || o.deviceId !== own.deviceId) continue;
    for (const [a, b] of own.leds) for (const [c, d] of o.leds) if (a <= d && c <= b) return { led: Math.max(a, c), light: other };
  }
  return undefined;
}

/** Nummer hinter der letzten vergebenen LED eines Geräts. */
export const nextLed = (s: Scenery, deviceId: string) => Math.max(-1, ...s.lights.flatMap(({ output: o }) => (o?.type === "wled" && o.deviceId === deviceId ? o.leds.map((r) => r[1]) : []))) + 1;

/* ---- Lampen an der Z21 ---- */

export const maxAddress = (type: "turnout" | "ext") => (type === "ext" ? LIMITS.extAddress : 16384);

/** Ein Entwurf darf jede Zahl enthalten, 0 heißt: noch keine Adresse eingetragen. */
export function addressProblem(o: Output | undefined): string | undefined {
  if (!o || o.type === "wled") return undefined;
  if (!o.address) return "Die Z21-Adresse fehlt.";
  return o.address > maxAddress(o.type) ? `Die Z21-Adresse muss von 1 bis ${maxAddress(o.type)} gehen.` : undefined;
}

const z21Key = (l: Light | undefined) => l?.output && outputKey(l.output);

/** Anderer Raum mit derselben Z21-Adresse. */
export function addressClash(s: Scenery, light: Light): Light | undefined {
  const key = z21Key(light);
  return key && !addressProblem(light.output) ? s.lights.find((l) => l.id !== light.id && z21Key(l) === key) : undefined;
}

/** Haken „hier hängt nur diese Lampe“, je Licht und Adresse: Rückgängig bringt mit der Adresse auch ihren Haken zurück. */
export type Confirmed = ReadonlySet<string>;
export const confirmKey = (l: Light): string => `${l.id} ${z21Key(l)}`;
/** Neu oder anders als gespeichert: Eine falsche Adresse würde eine Weiche unter einem Zug stellen. */
export const needsConfirm = (l: Light, saved?: Scenery): boolean => { const key = z21Key(l); return !!key && z21Key(saved?.lights.find((x) => x.id === l.id)) !== key; };

/** „Küche“ (Rathaus) */
export function lightPlace(s: Scenery, l: Light): string {
  const o = s.objects.find((x) => x.id === l.objectId);
  return `„${l.name}“${o ? ` (${placeName(o)})` : ""}`;
}

export interface Problem { message: string; objectId?: string; lightId?: string }

/** Was das Speichern verhindert, mit Haus, Raum und Gerät beim Namen; der Server kennt für seine Meldung nur Ids. `badLeds`: unlesbare Eingaben je Raum. */
export function firstProblem(s: Scenery, devices: { id: string; name: string }[], badLeds: Record<string, string>, z21: { saved?: Scenery; confirmed: Confirmed } = { confirmed: new Set() }): Problem | undefined {
  const level = s.levels.find((l) => !l.name.trim());
  if (level) return { message: `Die Ebene auf ${level.z} cm hat noch keinen Namen.` };
  for (const l of s.lights) {
    const at = { objectId: l.objectId, lightId: l.id }, object = s.objects.find((o) => o.id === l.objectId);
    if (!l.name.trim()) return { message: `Ein Raum in „${object ? placeName(object) : "?"}“ hat noch keinen Namen.`, ...at };
    if (!l.output) continue;
    if (l.output.type !== "wled") {
      const { address } = l.output, wrong = addressProblem(l.output), twin = addressClash(s, l);
      if (wrong) return { message: `${lightPlace(s, l)}: ${wrong}`, ...at };
      if (twin) return { message: `Die Z21-Adresse ${address} gehört zu ${lightPlace(s, l)} und zu ${lightPlace(s, twin)}.`, ...at };
      if (needsConfirm(l, z21.saved) && !z21.confirmed.has(confirmKey(l))) return { message: `${lightPlace(s, l)}: Bitte bestätigen, dass an Adresse ${address} nur diese Lampe hängt.`, ...at };
      continue;
    }
    const unread = ledProblem(badLeds[l.id] ?? formatLeds(l.output.leds));
    if (unread) return { message: `LEDs von ${lightPlace(s, l)}: ${unread}`, ...at };
    const clash = ledClash(s, l), { deviceId } = l.output, device = devices.find((d) => d.id === deviceId);
    if (clash) return { message: `LED ${clash.led} an ${device ? `„${device.name}“` : "einem unbekannten Gerät"} gehört zu ${lightPlace(s, l)} und zu ${lightPlace(s, clash.light)}.`, ...at };
  }
  return undefined;
}

/* ---- Rückgängig ---- */

const STEPS = 50;

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(public value: T) {}

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  push(v: T): void {
    this.past = [...this.past, this.value].slice(-STEPS);
    this.future = [];
    this.value = v;
  }
  undo(): void {
    if (!this.past.length) return;
    this.future.push(this.value);
    this.value = this.past.pop()!;
  }
  redo(): void {
    if (!this.future.length) return;
    this.past.push(this.value);
    this.value = this.future.pop()!;
  }
}

/**
 * Ein Schritt, oder mit `again` der letzte Schritt noch einmal anders: Tippen in einem Feld ist ein Schritt, gerechnet ab dem Stand davor.
 * Liefert false, wenn nichts anders ist als vorher; dann gibt es keinen Schritt, an den der nächste anschließen könnte.
 */
export function pushOver<T>(h: History<T>, f: (v: T) => T, again: boolean): boolean {
  if (again) h.undo();
  const next = f(h.value);
  if (next === h.value) return false;
  h.push(next);
  return true;
}
