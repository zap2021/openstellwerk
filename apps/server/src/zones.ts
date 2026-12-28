import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Layout } from "@openstellwerk/protocol";
import { JsonFile } from "./json-file.js";
import type { Zone } from "./vision-eval.js";

/*
 * Zonen der Kamera: Ein Vieleck im Bild einer Kamera, das einem Gleisfeld als Melder dient. Die Datei zones.json und der
 * Teil `zones` der Sicherung sind eine Liste von Zonen. Die Nummer für die Kamera-Software (`revision`) vergibt VisionEval.
 * Die Id einer Zone ändert sich nie, weil das Gleisbild sie nennt.
 */

export type { Zone };

const ID = /^[A-Za-z0-9_-]{1,24}$/;
const MAX_ZONES = 100;
const MAX_NAME = 40;
const MIN_POINTS = 3;
const MAX_POINTS = 20;
/** Vier Nachkommastellen; als ganze Zahlen gerechnet, damit die Prüfung auf Kreuzungen exakt bleibt. */
const SCALE = 10_000;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bad = (message: string) => httpError(400, message);

/* ---------- Geometrie ---------- */

type P = [number, number];
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const onSegment = (a: P, b: P, p: P) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);

/** Haben die Strecken a-b und c-d einen gemeinsamen Punkt (auch Berühren oder Überdecken)? */
function touch(a: P, b: P, c: P, d: P): boolean {
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSegment(a, b, c)) || (d2 === 0 && onSegment(a, b, d)) || (d3 === 0 && onSegment(c, d, a)) || (d4 === 0 && onSegment(c, d, b));
}

function parsePolygon(raw: unknown): [number, number][] {
  if (!Array.isArray(raw) || raw.length < MIN_POINTS || raw.length > MAX_POINTS) throw bad(`Vieleck: ${MIN_POINTS} bis ${MAX_POINTS} Ecken erwartet`);
  const points = raw.map((p, i): [number, number] => {
    const ok = Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1);
    if (!ok) throw bad(`Punkt ${i + 1}: zwei Zahlen von 0 bis 1 erwartet`);
    return [Math.round((p as number[])[0]! * SCALE) / SCALE, Math.round((p as number[])[1]! * SCALE) / SCALE];
  });
  const q = points.map(([x, y]): P => [Math.round(x * SCALE), Math.round(y * SCALE)]);
  const n = q.length;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = q[i]!, b = q[(i + 1) % n]!;
    if (a[0] === b[0] && a[1] === b[1]) throw bad(`Vieleck: Punkt ${i + 1} und ${((i + 1) % n) + 1} liegen aufeinander`);
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = q[i]!, b = q[(i + 1) % n]!, c = q[j]!, d = q[(j + 1) % n]!;
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        // Nachbarkanten teilen eine Ecke; schlimm ist nur, wenn die eine auf der anderen zurückläuft
        const [o, p, r] = j === i + 1 ? [a, b, d] : [b, a, c];
        if (cross(o, p, r) === 0 && (p[0] - o[0]) * (r[0] - p[0]) + (p[1] - o[1]) * (r[1] - p[1]) < 0) throw bad("Vieleck: kreuzt sich selbst");
      } else if (touch(a, b, c, d)) throw bad("Vieleck: kreuzt sich selbst");
    }
  }
  if (area2 === 0) throw bad("Vieleck: hat keine Fläche");
  return points;
}

/* ---------- Eintrag ---------- */

function parseZone(id: string, o: Partial<Zone>): Zone {
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name) throw bad("Bitte einen Namen angeben");
  if (name.length > MAX_NAME) throw bad(`Der Name darf höchstens ${MAX_NAME} Zeichen haben`);
  if (typeof o.cameraId !== "string" || !o.cameraId) throw bad("Bitte eine Kamera wählen");
  if (o.mode !== "occupancy" && o.mode !== "identity") throw bad("Modus: Belegung oder Lok-Erkennung erwartet");
  return { id, name, cameraId: o.cameraId, mode: o.mode, polygon: parsePolygon(o.polygon) };
}

/** Bezeichnung des Feldes, sonst Spalte und Zeile (wie die Meldungen des Gleisbilds). */
export function fieldsUsingZone(layout: Layout, zoneId: string): string[] {
  return layout.tiles
    .filter((t) => t.feedback?.bus === "camera" && t.feedback.zone === zoneId)
    .map((t) => t.label || `Spalte ${t.x + 1}, Zeile ${t.y + 1}`);
}

export interface ZoneDeps {
  /** Gibt es die Kamera? Ohne Angabe gilt jede als vorhanden. */
  cameraExists?: (id: string) => boolean;
  /** Felder des Gleisbilds, die diese Zone nutzen. */
  usedBy?: (zoneId: string) => string[];
  /** Warum gerade nichts geändert werden darf (angeforderte Fahrstraße), oder undefined. */
  busyReason?: () => string | undefined;
}

export class ZoneStore {
  private zones: Zone[] = [];
  private store: JsonFile<Zone[]>;
  private listeners: (() => void)[] = [];

  constructor(file?: string, private deps: ZoneDeps = {}) {
    this.store = new JsonFile(file);
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.zones = ZoneStore.parse(raw); } catch (e) { console.error("zones.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
  }

  /** Prüft den Inhalt von zones.json oder den Teil `zones` einer Sicherung (ohne Kameras); wirft beim ersten Fehler. */
  static parse(raw: unknown): Zone[] {
    if (!Array.isArray(raw)) throw bad("Zonen: Liste erwartet");
    if (raw.length > MAX_ZONES) throw bad(`Höchstens ${MAX_ZONES} Zonen erlaubt`);
    const out: Zone[] = [];
    for (const [n, v] of raw.entries()) {
      const o = (v ?? {}) as Partial<Zone>;
      try {
        if (typeof o.id !== "string" || !ID.test(o.id) || out.some((z) => z.id === o.id)) throw new Error("Id ungültig oder doppelt");
        out.push(parseZone(o.id, o));
      } catch (e) { throw bad(`Zone ${n + 1}: ${(e as Error).message}`); }
    }
    return out;
  }

  /** Gehört jede Zone zu einer Kamera aus `cameraIds`? Sonst wirft es mit dem Namen der ersten. */
  static checkCameras(zones: readonly Zone[], cameraIds: ReadonlySet<string>): void {
    const lost = zones.find((z) => !cameraIds.has(z.cameraId));
    if (lost) throw bad(`Zone „${lost.name}“: Die Kamera gibt es nicht`);
  }

  list(): Zone[] { return this.zones; }

  onSaved(f: () => void): void { this.listeners.push(f); }

  /** Anlegen mit erzeugter oder mitgegebener Id (gültig und frei). */
  create(input: Partial<Zone>): Zone {
    this.assertIdle();
    if (this.zones.length >= MAX_ZONES) throw bad(`Höchstens ${MAX_ZONES} Zonen erlaubt`);
    let id = input.id;
    if (id === undefined || id === "") {
      do id = randomBytes(4).toString("hex"); while (this.zones.some((z) => z.id === id));
    } else if (!ID.test(id)) throw bad("Id: 1 bis 24 Zeichen aus Buchstaben, Ziffern, _ und -");
    else if (this.zones.some((z) => z.id === id)) throw httpError(409, `Die Id ${id} gibt es schon`);
    const next = parseZone(id, input);
    this.checkCamera(next);
    this.set([...this.zones, next]);
    return next;
  }

  /** Ohne `id` anlegen, sonst ändern; was fehlt, bleibt. Die Id bleibt immer. */
  save(input: Partial<Zone>): Zone {
    if (input.id === undefined || input.id === "") return this.create(input);
    this.assertIdle();
    const current = this.find(input.id);
    const next = parseZone(current.id, { ...current, ...input });
    this.checkCamera(next);
    this.set(this.zones.map((z) => (z === current ? next : z)));
    return next;
  }

  remove(id: string): void {
    this.assertIdle();
    const gone = this.find(id);
    const fields = this.deps.usedBy?.(id) ?? [];
    if (fields.length) {
      const shown = fields.slice(0, 5).map((f) => `„${f}“`).join(", ") + (fields.length > 5 ? ` und ${fields.length - 5} weitere` : "");
      throw httpError(409, `Die Zone „${gone.name}“ ist im Gleisbild eingetragen (${shown}); zuerst dort entfernen`);
    }
    this.set(this.zones.filter((z) => z !== gone));
  }

  /** Wiederherstellung: Die Kameras prüft der Aufrufer gegen den Stand danach. */
  replaceAll(raw: unknown): void {
    const zones = ZoneStore.parse(raw);
    this.assertIdle();
    this.set(zones);
  }

  private find(id: string): Zone {
    const z = this.zones.find((x) => x.id === id);
    if (!z) throw httpError(404, "Zone nicht gefunden");
    return z;
  }

  private assertIdle(): void {
    const busy = this.deps.busyReason?.();
    if (busy) throw httpError(409, busy);
  }

  private checkCamera(z: Zone): void {
    if (this.deps.cameraExists && !this.deps.cameraExists(z.cameraId)) throw bad("Die Kamera gibt es nicht");
  }

  private set(zones: Zone[]): void {
    this.zones = zones;
    this.store.write(() => this.zones);
    for (const f of this.listeners) f();
  }
}

/** Nur für Verwaltung: Vorgabe in roles.ts. */
export function registerZoneRoutes(app: FastifyInstance, store: ZoneStore): void {
  app.get("/api/zones", async () => store.list());
  app.post<{ Body?: Partial<Zone> }>("/api/zones", async (req) => store.create(req.body ?? {}));
  app.put<{ Params: { id: string }; Body?: Partial<Zone> }>("/api/zones/:id", async (req) => store.save({ ...req.body, id: req.params.id }));
  app.delete<{ Params: { id: string } }>("/api/zones/:id", async (req) => { store.remove(req.params.id); return { ok: true }; });
}
