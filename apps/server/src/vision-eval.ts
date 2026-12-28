import type { CameraZoneState } from "@openstellwerk/protocol";

/*
 * Wertet die Meldungen der Kamera-Software aus: Aus `status` und `report` wird je Zone belegt, frei oder unbekannt.
 * Reine Zustandsmaschine: `now` ist eine stetig steigende Zeit in Millisekunden, nichts hier liest eine Uhr oder startet einen Zeitgeber.
 * Ein falsches „frei“ kann zwei Züge in denselben Block schicken. Deshalb gilt im Zweifel unbekannt, und frei wird
 * eine Zone nur durch zwei gültige Reports im Abstand von mindestens 1 s, nie dadurch, dass Zeit vergeht.
 */

export interface Zone { id: string; name: string; cameraId: string; mode: "occupancy" | "identity"; polygon: [number, number][] }

export type VisionErrorCode = "bad_message" | "unsupported_version" | "stale_revision" | "unknown_zone" | "unknown_loco" | "late_report" | "camera_taken";
export interface VisionError { code: VisionErrorCode; seq?: number; message: string }

export interface SourceView {
  name: string;
  online: boolean;
  software?: string;
  cameras: { id: string; ok: boolean; reason?: string; ageMs: number }[];
  lastReportAt?: number;
  problem?: string;
}

const LIMITS = {
  /** So lange muss frei oder unsicher ununterbrochen gemeldet sein, bis es gilt. */
  holdMs: 1000,
  /** So lange ohne gültigen Report, und die Zonen der Quelle sind unbekannt. */
  timeoutMs: 3000,
  /** Älter darf ein Bild nicht sein und später ein Report nicht kommen. */
  maxAgeMs: 2000,
  /** So lange muss das Verhältnis der Uhren feststehen, bevor etwas frei wird (siehe `delayed`). */
  settleMs: 3000,
  freeConfidence: 0.9,
  locoConfidence: 0.8,
};

const MAX_SOURCES = 50;
const MAX_ZONES = 200;
const MAX_CAMERAS = 50;
const MAX_LOCOS = 50;
const MAX_ID = 64;
const MAX_TEXT = 200;
const ERROR_MS = 1000;
/** Der Maßstab darf je Sekunde um 1 ms steigen, sonst gälte der Gangunterschied der Uhren irgendwann als Verspätung. */
const DRIFT = 1 / 1000;
/** Sinkt der Maßstab um mehr, kamen die Reports davor aus einem Stau. */
const JITTER_MS = 200;

type Loco = CameraZoneState["locos"][number];

interface ZoneRun {
  zone: Pick<Zone, "id" | "cameraId" | "mode">;
  /** Woran eine Änderung erkannt wird; der Name gehört nicht dazu. */
  shape: string;
  occupied?: boolean;
  locos: Loco[];
  /** Erster Report einer ununterbrochenen Folge, die den Zustand ändern soll. */
  pending?: { to: "free" | "unknown"; at: number; uptimeMs: number };
}

interface Source {
  name: string;
  online: boolean;
  software?: string;
  session?: string;
  seq: number;
  cameras: Map<string, { ok: boolean; reason?: string; ageMs: number; at: number }>;
  /** Letzter Aufruf überhaupt: Wer am längsten schweigt, macht Platz. */
  heardAt: number;
  /** Letzter angenommener Status oder Report. */
  aliveAt?: number;
  lastReportAt?: number;
  /** Wie `lastReportAt`, fehlt aber nach Ausfall oder neuer Sitzung. */
  validAt?: number;
  clock?: Clock;
  problem?: string;
  errorAt: Map<VisionErrorCode, number>;
}

/** Verhältnis der Uhren, jeweils `now − uptimeMs`; kleiner heißt pünktlicher. */
interface Clock {
  base: number;
  /** Letzter Report, auch ein verspäteter. */
  at: number;
  late: boolean;
  /** Maßstab bei Beginn der Bestätigung und deren Beginn. */
  settled: number;
  settledAt: number;
  /** Höchster Maßstab, nach dem Reports angenommen wurden. */
  trusted: number;
}

interface ZoneReport { id: string; state: "occupied" | "free" | "unknown"; locos: { address: number; direction: Loco["direction"]; confidence: number }[] }
interface CameraReport { id: string; ok: boolean; ageMs: number; reason?: string }
interface Report { session: string; seq: number; uptimeMs: number; revision: number; cameras: CameraReport[]; zones: ZoneReport[] }

class BadMessage extends Error {}
const bad = (what: string): never => { throw new BadMessage(`Meldung nicht lesbar: ${what}`); };

function object(v: unknown, what: string): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : bad(what);
}
function list(v: unknown, max: number, what: string): unknown[] {
  if (!Array.isArray(v)) return bad(`${what} fehlt`);
  return v.length <= max ? v : bad(`${what} hat mehr als ${max} Einträge`);
}
const text = (v: unknown, what: string) => (typeof v === "string" && v.length > 0 && v.length <= MAX_ID ? v : bad(what));
const number = (v: unknown, max: number, what: string) => (typeof v === "number" && v >= 0 && v <= max ? v : bad(what)); // NaN fällt durch
const integer = (v: unknown, what: string) => (Number.isSafeInteger(v) ? number(v, Number.MAX_SAFE_INTEGER, what) : bad(what));
const oneOf = <T extends string>(v: unknown, all: readonly T[], what: string): T => (all.includes(v as T) ? v as T : bad(what));
const confidence = (v: unknown) => (v === undefined ? 0 : number(v, 1, "confidence"));
const short = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : undefined);

/** `vehicles` und alles andere Unbekannte bleibt ungelesen. */
function parseReport(raw: unknown, limits: typeof LIMITS): Report {
  const m = object(raw, "kein Objekt");
  if (m.type !== "report") bad("type");
  const cameras = list(m.cameras, MAX_CAMERAS, "cameras").map((v): CameraReport => {
    const c = object(v, "cameras");
    if (typeof c.ok !== "boolean") bad("cameras.ok");
    const ok = c.ok as boolean;
    return { id: text(c.id, "cameras.id"), ok, ageMs: !ok && c.ageMs === undefined ? 0 : number(c.ageMs, Number.MAX_SAFE_INTEGER, "cameras.ageMs"), reason: short(c.reason, 100) };
  });
  const zones = list(m.zones, MAX_ZONES, "zones").map((v): ZoneReport => {
    const z = object(v, "zones");
    const state = oneOf(z.state, ["occupied", "free", "unknown"], "zones.state");
    const sure = confidence(z.confidence) >= limits.freeConfidence;
    if (z.basis !== undefined) text(z.basis, "zones.basis");
    const locos = z.locos === undefined ? [] : list(z.locos, MAX_LOCOS, "zones.locos").map((l) => {
      const o = object(l, "locos");
      const address = integer(o.address, "locos.address");
      if (address < 1 || address > 9999) bad("locos.address");
      return { address, confidence: confidence(o.confidence), direction: o.direction === undefined ? "unknown" : oneOf(o.direction, ["forward", "backward", "unknown"], "locos.direction") };
    });
    return { id: text(z.id, "zones.id"), state: state === "free" && !(sure && z.basis === "seen") ? "unknown" : state, locos };
  });
  if (new Set(cameras.map((c) => c.id)).size < cameras.length) bad("Kamera doppelt");
  if (new Set(zones.map((z) => z.id)).size < zones.length) bad("Zone doppelt");
  return {
    session: text(m.session, "session"), seq: integer(m.seq, "seq"), uptimeMs: number(m.uptimeMs, Number.MAX_SAFE_INTEGER, "uptimeMs"),
    revision: integer(m.revision, "revision"), cameras, zones,
  };
}

export class VisionEval {
  private readonly limits: typeof LIMITS;
  private revision = -1;
  private locos: ReadonlySet<number> = new Set();
  private runs = new Map<string, ZoneRun>();
  private readonly bySource = new Map<string, Source>();
  /** Welche Quelle eine verwendete Kamera hält; `at` ist der letzte gültige Report, der sie nennt. */
  private readonly owners = new Map<string, { source: string; at: number }>();

  constructor(limits: Partial<typeof LIMITS> = {}) {
    this.limits = { ...LIMITS, ...limits };
  }

  /** Neue und geänderte Zonen sind danach unbekannt, alle anderen behalten ihren Zustand. */
  setConfig(revision: number, zones: Zone[], locos: Set<number>): void {
    this.revision = revision;
    this.locos = new Set(locos);
    const old = this.runs;
    this.runs = new Map();
    for (const { id, cameraId, mode, polygon } of zones) {
      const shape = JSON.stringify([cameraId, mode, polygon]);
      const before = old.get(id);
      const run: ZoneRun = before?.shape === shape ? before : { zone: { id, cameraId, mode }, shape, locos: [] };
      run.locos = run.locos.filter((l) => this.locos.has(l.address));
      this.runs.set(id, run);
    }
    const used = new Set(zones.map((z) => z.cameraId));
    for (const id of this.owners.keys()) if (!used.has(id)) this.owners.delete(id);
  }

  status(name: string, raw: unknown, now: number): VisionError[] {
    this.tick(now);
    const s = this.source(name, now);
    if (!s) return [];
    try {
      const m = object(raw, "kein Objekt");
      // Ein Letzter Wille zählt, was auch immer sonst darin steht.
      if (m.online === false) { this.gone(name); return []; }
      if (m.type !== "status") bad("type");
      if (m.online !== true) bad("online");
      if (m.version !== 1) {
        if (typeof m.version !== "number") bad("version");
        this.drop(s);
        s.session = undefined;
        return this.errors(s, now, [{ code: "unsupported_version", message: `Version ${m.version} wird nicht unterstützt, erwartet wird Version 1` }]);
      }
      const session = text(m.session, "session");
      if (session !== s.session) {
        this.drop(s);
        s.session = session;
        s.seq = -1;
        s.clock = undefined;
        s.cameras.clear();
      }
      s.software = short(m.software, MAX_ID);
      s.online = true;
      s.aliveAt = now;
      s.problem = undefined;
      return [];
    } catch (e) {
      return this.unreadable(s, now, e);
    }
  }

  report(name: string, raw: unknown, retained: boolean, now: number): VisionError[] {
    this.tick(now);
    if (retained) return []; // gespeichert heißt: beliebig alt
    const s = this.source(name, now);
    if (!s) return [];
    let r: Report;
    try {
      r = parseReport(raw, this.limits);
    } catch (e) {
      this.breakFree(s);
      return this.unreadable(s, now, e);
    }
    const reject = (code: VisionErrorCode, message: string) => this.errors(s, now, [{ code, seq: r.seq, message }]);
    if (r.session !== s.session) return reject("bad_message", "Unbekannte Sitzung: Die Kamera-Software muss zuerst ihren Status senden");
    if (r.seq <= s.seq) return reject("bad_message", `Meldung ${r.seq} kam nach Meldung ${s.seq}`);
    s.seq = r.seq;
    const late = this.delayed(s, r.uptimeMs, now);
    if (late > 0) return reject("late_report", `Meldung kam ${(late / 1000).toFixed(1).replace(".", ",")} s zu spät. Bleibt das so, starte die Kamera-Software neu`);
    if (r.revision !== this.revision) {
      this.breakFree(s);
      return reject("stale_revision", `Die Kamera-Software arbeitet mit Zonen vom Stand ${r.revision}, gültig ist Stand ${this.revision}`);
    }
    s.online = true;
    s.validAt = s.lastReportAt = s.aliveAt = now;
    return this.errors(s, now, this.apply(s, r, now));
  }

  /** Letzter Wille, Zugang gelöscht oder Verbindung zum Broker weg. Die Sitzung bleibt bekannt, falls sie weitergeht. */
  gone(name: string): void {
    const s = this.bySource.get(name);
    if (!s) return;
    s.online = false;
    this.drop(s);
  }

  /** Mehrmals je Sekunde aufrufen: Schweigen und Unsicheres wirken auch ohne neue Meldung. */
  tick(now: number): void {
    for (const s of this.bySource.values()) if (s.validAt !== undefined && now - s.validAt >= this.limits.timeoutMs) this.drop(s);
    for (const z of this.runs.values()) if (z.pending?.to === "unknown" && now - z.pending.at >= this.limits.holdMs) forget(z);
  }

  zones(): CameraZoneState[] {
    return [...this.runs.values()].map(({ zone, occupied, locos }) =>
      ({ id: zone.id, mode: zone.mode, ...(occupied !== undefined && { occupied }), locos: locos.map((l) => ({ ...l })) }));
  }

  sources(now: number): SourceView[] {
    return [...this.bySource.values()].map((s) => {
      const silent = s.aliveAt === undefined || now - s.aliveAt >= this.limits.timeoutMs;
      const problem = s.problem ?? (s.online && silent ? "Seit einigen Sekunden kommt keine gültige Meldung" : undefined);
      return {
        name: s.name,
        online: s.online && !silent,
        ...(s.software && { software: s.software }),
        cameras: [...s.cameras].map(([id, c]) => ({ id, ok: c.ok, ...(c.reason && { reason: c.reason }), ageMs: c.ageMs + now - c.at })),
        ...(s.lastReportAt !== undefined && { lastReportAt: s.lastReportAt }),
        ...(problem && { problem }),
      };
    });
  }

  private apply(s: Source, r: Report, now: number): VisionError[] {
    const errors: VisionError[] = [];
    const add = (code: VisionErrorCode, message: string) => errors.push({ code, seq: r.seq, message });
    const used = new Set([...this.runs.values()].map((z) => z.zone.cameraId));
    const usable = new Set<string>();
    s.cameras.clear();
    for (const c of r.cameras) {
      const owner = this.owners.get(c.id);
      const taken = owner && owner.source !== s.name && now - owner.at < this.limits.timeoutMs;
      if (taken) add("camera_taken", `Kamera ${c.id} wird schon von „${owner.source}“ ausgewertet`);
      // Beim Wechsel sind die Zonen schon unbekannt: Die andere Quelle schweigt oder nennt die Kamera nicht mehr.
      else if (used.has(c.id)) this.owners.set(c.id, { source: s.name, at: now });
      const fresh = c.ageMs <= this.limits.maxAgeMs;
      const ok = c.ok && fresh && !taken;
      if (ok) usable.add(c.id);
      const reason = taken ? `Wird schon von „${owner.source}“ ausgewertet` : c.ok && !fresh ? "Bild zu alt" : c.reason;
      s.cameras.set(c.id, { ok, reason, ageMs: c.ageMs, at: now });
    }

    const reported = new Map(r.zones.map((z) => [z.id, z]));
    for (const id of reported.keys()) if (!this.runs.has(id)) add("unknown_zone", `Zone ${id} gibt es nicht`);
    for (const z of this.owned(s)) {
      const m = usable.has(z.zone.cameraId) ? reported.get(z.zone.id) : undefined;
      if (!m) forget(z);
      else if (m.state === "occupied") {
        z.occupied = true;
        z.pending = undefined;
        const locos = new Map<number, Loco>();
        for (const { address, direction, confidence } of m.locos) {
          if (confidence < this.limits.locoConfidence) continue;
          if (this.locos.has(address)) locos.set(address, { address, direction });
          else add("unknown_loco", `Lok ${address} steht nicht in der Lokliste`);
        }
        z.locos = [...locos.values()].sort((a, b) => a.address - b.address);
      } else if (m.state === "unknown") {
        // Abgelaufen wird in tick().
        if (z.occupied === undefined) z.pending = undefined;
        else if (z.pending?.to !== "unknown") z.pending = { to: "unknown", at: now, uptimeMs: r.uptimeMs };
      } else if (z.occupied === false) z.pending = undefined;
      else if (z.pending?.to !== "free") z.pending = { to: "free", at: now, uptimeMs: r.uptimeMs };
      // Auch auf der Uhr des Geräts: Zwei fast gleichzeitige Bilder belegen keine Sekunde.
      else if (Math.min(now - z.pending.at, r.uptimeMs - z.pending.uptimeMs) >= this.limits.holdMs && now - s.clock!.settledAt >= this.limits.settleMs) {
        z.occupied = false;
        z.locos = [];
        z.pending = undefined;
      }
    }
    return errors;
  }

  /**
   * Verspätung in ms, wenn sie zu groß ist, sonst 0. Maßstab ist der pünktlichste Report der Sitzung.
   * Beginnt eine Sitzung im Stau, ist schon der erste Report zu spät und der Maßstab zu hoch. Das zeigt sich erst, wenn
   * der Stau sich löst und der Maßstab sinkt. Deshalb wird erst etwas frei, wenn er `settleMs` lang nicht gesunken ist,
   * und sinkt er um mehr als die erlaubte Verspätung, war alles Bisherige zu alt: Die Zonen werden unbekannt.
   */
  private delayed(s: Source, uptimeMs: number, now: number): number {
    const sample = now - uptimeMs;
    const c = s.clock ??= { base: sample, at: now, late: false, settled: sample, settledAt: now, trusted: sample };
    const elapsed = now - c.at;
    // Solange Verspätetes eintrifft, steht der Maßstab: Sonst gälte ein Dauerstau nach einer Weile als pünktlich.
    const base = c.base + (c.late && elapsed < this.limits.timeoutMs ? 0 : elapsed * DRIFT);
    c.at = now;
    c.late = sample - base > this.limits.maxAgeMs;
    c.base = Math.min(base, sample);
    if (c.late || s.validAt === undefined || c.base < c.settled - JITTER_MS) {
      this.breakFree(s);
      c.settled = c.base;
      c.settledAt = now;
    }
    if (c.base < c.trusted - this.limits.maxAgeMs) {
      for (const z of this.owned(s)) forget(z);
      c.trusted = c.base;
    }
    c.settled = Math.max(c.settled, c.base);
    c.trusted = Math.max(c.trusted, c.base);
    return c.late ? sample - base : 0;
  }

  private *owned(s: Source): Iterable<ZoneRun> {
    for (const z of this.runs.values()) if (this.owners.get(z.zone.cameraId)?.source === s.name) yield z;
  }

  /** Alle Zonen der Quelle unbekannt; das Verhältnis der Uhren muss sich danach neu bestätigen. */
  private drop(s: Source): void {
    s.validAt = undefined;
    for (const z of this.owned(s)) forget(z);
  }

  /** Ein verworfener Report könnte „belegt“ enthalten haben: Die Folge für „frei“ beginnt von vorn. */
  private breakFree(s: Source): void {
    for (const z of this.owned(s)) if (z.pending?.to === "free") z.pending = undefined;
  }

  /** Sind alle Plätze vergeben, weicht, wer am längsten und mindestens `timeoutMs` schweigt. */
  private source(name: string, now: number): Source | undefined {
    const known = this.bySource.get(name);
    if (known) { known.heardAt = now; return known; }
    if (!name || name.length > MAX_ID) return undefined;
    if (this.bySource.size >= MAX_SOURCES) {
      const quiet = [...this.bySource.values()].reduce((a, b) => (b.heardAt < a.heardAt ? b : a));
      if (now - quiet.heardAt < this.limits.timeoutMs) return undefined;
      this.drop(quiet);
      for (const [id, o] of this.owners) if (o.source === quiet.name) this.owners.delete(id);
      this.bySource.delete(quiet.name);
    }
    const s: Source = { name, online: false, seq: -1, cameras: new Map(), heardAt: now, errorAt: new Map() };
    this.bySource.set(name, s);
    return s;
  }

  private unreadable(s: Source, now: number, e: unknown): VisionError[] {
    return this.errors(s, now, [{ code: "bad_message", message: e instanceof BadMessage ? e.message : "Meldung nicht lesbar" }]);
  }

  /** Merkt das Problem für die Oberfläche und lässt je Code höchstens einen Fehler je Sekunde durch. */
  private errors(s: Source, now: number, errors: VisionError[]): VisionError[] {
    s.problem = errors[0]?.message.slice(0, MAX_TEXT);
    return errors.filter(({ code }) => {
      const last = s.errorAt.get(code);
      if (last !== undefined && now - last < ERROR_MS) return false;
      s.errorAt.set(code, now);
      return true;
    }).map((e) => ({ ...e, message: e.message.slice(0, MAX_TEXT) }));
  }
}

function forget(z: ZoneRun): void {
  z.occupied = undefined;
  z.locos = [];
  z.pending = undefined;
}
