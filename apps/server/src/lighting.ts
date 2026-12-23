import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { LIMITS, type Light, type Output } from "@openstellwerk/scenery";
import { JsonFile } from "./json-file.js";
import type { SceneryStore } from "./scenery.js";
import { parseHost, type Device, type DeviceView, type LightDriver, type LightStatus, type LightTarget, type WledDriver } from "./wled.js";

/*
 * Licht der Anlage: Der Server hält den Sollzustand aller Lichter und gibt ihn bei jeder Änderung vollständig an die Treiber.
 * Die gleichen selbst ab und melden, was erreichbar ist; hier wartet niemand auf ein Gerät. Der Live-Zustand trägt nur `rev`,
 * die Lichter selbst holt der Browser über GET /api/lighting.
 */

/** `bri` 1..100; ohne `color` gilt die Farbe aus dem Plan. */
export interface LightState { on: boolean; bri: number; color?: string }
export interface LightView extends LightState { status: LightStatus; message?: string }
/** Für alle Angemeldeten, deshalb ohne Adresse der Geräte. */
export interface LightingView { rev: number; lights: Record<string, LightView>; devices: DeviceView[] }

const DEFAULT: LightState = { on: false, bri: 80 };
const DEFAULT_COLOR = "#ffc46b";

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Linear; ein Farbkanal, der beteiligt ist, geht auch ganz dunkel nicht verloren. */
export function mixRgb(color: string, bri: number): [number, number, number] {
  const channel = (at: number) => { const c = parseInt(color.slice(at, at + 2), 16); return c && Math.max(1, Math.round((c * bri) / 100)); };
  return [channel(1), channel(3), channel(5)];
}

/* ---------- Geräte ---------- */

const ID = /^[A-Za-z0-9_-]{1,80}$/;

function parseDevice(id: string, o: { name?: unknown; kind?: unknown; host?: unknown }): Device {
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name) throw httpError(400, "Bitte einen Namen angeben");
  if (name.length > 60) throw httpError(400, "Der Name darf höchstens 60 Zeichen haben");
  if (o.kind !== undefined && o.kind !== "wled") throw httpError(400, "Unbekannte Geräteart");
  return { id, name, kind: "wled", host: parseHost(o.host) };
}

function assertHostFree(host: string, others: Device[]): void {
  const other = others.find((d) => d.host === host);
  if (other) throw httpError(400, `Diese Adresse hat schon „${other.name}“`);
}

const TOO_MANY = `Höchstens ${LIMITS.devices} Geräte erlaubt`;

export class DeviceStore {
  private devices: Device[] = [];
  private store: JsonFile<{ devices: Device[] }>;
  private listeners: (() => void)[] = [];

  constructor(file?: string) {
    this.store = new JsonFile(file);
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.devices = DeviceStore.parse(raw); } catch (e) { console.error("lighting.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
  }

  /** Prüft den Inhalt von lighting.json oder den Teil `lighting` einer Sicherung; wirft beim ersten Fehler. */
  static parse(raw: unknown): Device[] {
    const list = (raw as { devices?: unknown } | null)?.devices;
    if (!Array.isArray(list)) throw httpError(400, "Lichtgeräte: Liste erwartet");
    if (list.length > LIMITS.devices) throw httpError(400, TOO_MANY);
    const out: Device[] = [];
    for (const [n, v] of list.entries()) {
      const o = (v ?? {}) as Partial<Device>;
      try {
        if (typeof o.id !== "string" || !ID.test(o.id) || out.some((d) => d.id === o.id)) throw new Error("Id ungültig oder doppelt");
        const device = parseDevice(o.id, o);
        assertHostFree(device.host, out);
        out.push(device);
      } catch (e) { throw httpError(400, `Gerät ${n + 1}: ${(e as Error).message}`); }
    }
    return out;
  }

  list(): Device[] { return this.devices; }

  onSaved(f: () => void): void { this.listeners.push(f); }

  /** Ohne `id` anlegen, sonst ändern; was fehlt, bleibt. */
  save(d: Partial<Device>): Device {
    const current = d.id === undefined ? undefined : this.find(d.id);
    const others = this.devices.filter((x) => x !== current);
    if (others.length >= LIMITS.devices) throw httpError(400, TOO_MANY);
    const next = parseDevice(current?.id ?? randomBytes(4).toString("hex"), { ...current, ...d });
    assertHostFree(next.host, others);
    this.set(current ? this.devices.map((x) => (x === current ? next : x)) : [...this.devices, next]);
    return next;
  }

  remove(id: string): void {
    const gone = this.find(id);
    this.set(this.devices.filter((d) => d !== gone));
  }

  replaceAll(raw: unknown): void { this.set(DeviceStore.parse(raw)); }

  private find(id: string): Device {
    const d = this.devices.find((x) => x.id === id);
    if (!d) throw httpError(404, "Gerät nicht gefunden");
    return d;
  }

  private set(devices: Device[]): void {
    this.devices = devices;
    this.store.write(() => ({ devices: this.devices }));
    for (const f of this.listeners) f();
  }
}

/* ---------- Sollzustand ---------- */

function parsePatch(v: unknown): Partial<LightState> {
  const { on, bri, color } = (v ?? {}) as Record<string, unknown>;
  if (on === undefined && bri === undefined && color === undefined) throw httpError(400, "Licht: an/aus, Helligkeit oder Farbe erwartet");
  if (on !== undefined && typeof on !== "boolean") throw httpError(400, "Licht: an oder aus erwartet");
  if (bri !== undefined && (!Number.isInteger(bri) || (bri as number) < 1 || (bri as number) > 100)) throw httpError(400, "Helligkeit: ganze Zahl von 1 bis 100 erwartet");
  if (color !== undefined && (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))) throw httpError(400, "Farbe muss die Form #rrggbb haben");
  return { ...(on === undefined ? {} : { on }), ...(bri === undefined ? {} : { bri: bri as number }), ...(color === undefined ? {} : { color }) };
}

function parseStates(raw: unknown): Map<string, LightState> {
  const lights = (raw as { lights?: unknown } | null)?.lights;
  if (!lights || typeof lights !== "object" || Array.isArray(lights)) throw new Error("Lichter fehlen");
  return new Map(Object.entries(lights).map(([id, v]) => [id, { ...DEFAULT, ...parsePatch(v) }]));
}

export class LightEngine {
  /** Nur, was von der Vorgabe abweicht; so bleibt auch die Datei klein. */
  private states = new Map<string, LightState>();
  private store: JsonFile<{ lights: Record<string, LightState> }>;
  /** Beginnt mit der Uhrzeit: nach einem Neustart eine andere Nummer, damit offene Browser neu laden. */
  private revision = Date.now();
  private telling = false;

  constructor(private o: { scenery: SceneryStore; drivers: Partial<Record<Output["type"], LightDriver>>; views: () => DeviceView[]; stateFile?: string; changed?: () => void }) {
    this.store = new JsonFile(o.stateFile, { delayMs: 2000 }); // ein gezogener Regler soll die SD-Karte nicht beschäftigen
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.states = parseStates(raw); } catch (e) { console.error("lighting-state.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
    this.forget();
    o.scenery.onSaved(() => {
      if (this.forget()) this.persist();
      this.bump();
      this.apply();
    });
  }

  get rev(): number { return this.revision; }

  /** Alles oder nichts: eine unbekannte id oder ein ungültiger Wert ändert kein Licht. */
  set(ids: string[], patch: Partial<LightState>): void {
    const p = parsePatch(patch);
    const known = new Set(this.lights.map((l) => l.id));
    if (!ids.every((id) => known.has(id))) throw httpError(404, "Licht nicht gefunden");
    let changed = false;
    for (const id of ids) {
      const before = this.state(id);
      const next = { ...before, ...p };
      if (next.on === before.on && next.bri === before.bri && next.color === before.color) continue;
      changed = true;
      if (next.on === DEFAULT.on && next.bri === DEFAULT.bri && next.color === undefined) this.states.delete(id);
      else this.states.set(id, next);
    }
    if (changed) { this.persist(); this.bump(); }
    this.apply();
  }

  setObject(objectId: string, on: boolean): void {
    if (!this.o.scenery.get().objects.some((x) => x.id === objectId)) throw httpError(404, "Objekt nicht gefunden");
    this.set(this.lights.filter((l) => l.objectId === objectId).map((l) => l.id), { on });
  }

  allOff(): void { this.set(this.lights.map((l) => l.id), { on: false }); }

  /** Sollzustand an alle Treiber; jeder bekommt alle seine Ziele, auch wenn er mehrere Anschlussarten bedient. */
  apply(): void {
    const { drivers } = this.o;
    const targets = this.lights.flatMap((l) => (l.output ? [this.target(l, l.output)] : []));
    for (const driver of new Set(Object.values(drivers))) driver.apply(targets.filter((t) => drivers[t.output.type] === driver));
  }

  /** Von den Treibern: Erreichbarkeit oder Zustand eines Geräts hat sich geändert. */
  statusChanged(): void { this.bump(); }

  view(): LightingView {
    return { rev: this.revision, lights: Object.fromEntries(this.lights.map((l) => [l.id, { ...this.state(l.id), ...this.status(l) }])), devices: this.o.views() };
  }

  /** Speichert, was noch wartet, und lässt das Licht, wie es ist. */
  close(): void {
    for (const driver of new Set(Object.values(this.o.drivers))) driver.close();
    try { this.store.flush(); } catch (e) { console.error("lighting-state.json nicht gespeichert:", (e as Error).message); }
  }

  private get lights(): Light[] { return this.o.scenery.get().lights; }

  private state(id: string): LightState { return this.states.get(id) ?? DEFAULT; }

  private target(l: Light, output: Output): LightTarget {
    const { on, bri, color } = this.state(l.id);
    return { lightId: l.id, output, on, rgb: on ? mixRgb(color ?? l.color ?? DEFAULT_COLOR, bri) : [0, 0, 0] };
  }

  private status(l: Light): { status: LightStatus; message?: string } {
    if (!l.output) return { status: "none" };
    const driver = this.o.drivers[l.output.type];
    return driver ? driver.status(this.target(l, l.output)) : { status: "offline" };
  }

  /** Zustände von Lichtern, die es im Plan nicht (mehr) gibt. */
  private forget(): boolean {
    const known = new Set(this.lights.map((l) => l.id));
    const gone = [...this.states.keys()].filter((id) => !known.has(id));
    for (const id of gone) this.states.delete(id);
    return gone.length > 0;
  }

  private persist(): void { this.store.write(() => ({ lights: Object.fromEntries(this.states) })); }

  /** Mehrere Änderungen in einem Durchlauf ergeben eine Meldung: jede schickt allen Browsern den ganzen Live-Zustand. */
  private bump(): void {
    this.revision++;
    if (this.telling) return;
    this.telling = true;
    setImmediate(() => { this.telling = false; this.o.changed?.(); });
  }
}

/** Schalten antwortet sofort; ob das Gerät erreichbar ist, steht im Status. */
export function registerLightingRoutes(app: FastifyInstance, engine: LightEngine, devices: DeviceStore, wled: Pick<WledDriver, "probe" | "identify">): void {
  app.get("/api/lighting", async () => engine.view());
  app.post<{ Params: { id: string }; Body: Partial<LightState> }>("/api/lights/:id", async (req) => { engine.set([req.params.id], req.body); return { ok: true }; });
  app.post<{ Body?: Partial<LightState> & { ids?: unknown } }>("/api/lights", async (req) => {
    const { ids, ...patch } = req.body ?? {};
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw httpError(400, "Lichter: Liste von Ids erwartet");
    engine.set(ids, patch);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body?: { on: boolean } }>("/api/scenery/objects/:id/lights", async (req) => { engine.setObject(req.params.id, req.body?.on as boolean); return { ok: true }; });
  app.post("/api/lighting/off", async () => { engine.allOff(); return { ok: true }; });

  app.get("/api/light-devices", async () => devices.list());
  app.post<{ Body?: Partial<Device> }>("/api/light-devices", async (req) => devices.save({ ...req.body, id: undefined }));
  app.put<{ Params: { id: string }; Body?: Partial<Device> }>("/api/light-devices/:id", async (req) => devices.save({ ...req.body, id: req.params.id }));
  app.delete<{ Params: { id: string } }>("/api/light-devices/:id", async (req) => { devices.remove(req.params.id); return { ok: true }; });
  app.post<{ Body?: { host: string } }>("/api/light-devices/test", async (req) => wled.probe(req.body?.host as string));
  app.post<{ Params: { id: string }; Body?: { led: number } }>("/api/light-devices/:id/identify", async (req) => { await wled.identify(req.params.id, req.body?.led as number); return { ok: true }; });
}
