import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { MAX_CORNERS, MIN_CORNERS, outlineFault, roundCorner, type Layout, type ZonePoint } from "@openstellwerk/protocol";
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

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bad = (message: string) => httpError(400, message);

function parsePolygon(raw: unknown): ZonePoint[] {
  if (!Array.isArray(raw) || raw.length < MIN_CORNERS || raw.length > MAX_CORNERS) throw bad(`Vieleck: ${MIN_CORNERS} bis ${MAX_CORNERS} Ecken erwartet`);
  const points = raw.map((p, i): ZonePoint => {
    const ok = Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1);
    if (!ok) throw bad(`Punkt ${i + 1}: zwei Zahlen von 0 bis 1 erwartet`);
    return [roundCorner((p as number[])[0]!), roundCorner((p as number[])[1]!)];
  });
  const fault = outlineFault(points);
  if (fault?.kind === "same") throw bad(`Vieleck: Punkt ${fault.at + 1} und ${((fault.at + 1) % points.length) + 1} liegen aufeinander`);
  if (fault) throw bad(fault.kind === "crosses" ? "Vieleck: kreuzt sich selbst" : "Vieleck: hat keine Fläche");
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
  /** Wechselt bei jeder Änderung, auch über einen Neustart; 0, solange es nie Zonen gab. */
  rev: number;

  constructor(file?: string, private deps: ZoneDeps = {}) {
    this.store = new JsonFile(file);
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.zones = ZoneStore.parse(raw); } catch (e) { console.error("zones.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
    this.rev = this.zones.length ? Date.now() : 0;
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
    } else if (typeof id !== "string" || !ID.test(id)) throw bad("Id: 1 bis 24 Zeichen aus Buchstaben, Ziffern, _ und -");
    else if (this.zones.some((z) => z.id === id)) throw httpError(409, `Die Id ${id} gibt es schon`);
    const next = parseZone(id, input);
    this.checkCamera(next);
    this.set([...this.zones, next]);
    return next;
  }

  /** Ändern; was fehlt, bleibt. Die Id bleibt immer. */
  save(input: Partial<Zone> & { id: string }): Zone {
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
    if (this.zones.length || zones.length) this.rev = Math.max(Date.now(), this.rev + 1);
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
