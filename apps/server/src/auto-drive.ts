import { blockOccupied, type Layout, type LayoutLiveState, type LocoInfo } from "@openstellwerk/protocol";
import { DEFAULT_DRIVE, type Train, type TrainDrive } from "@openstellwerk/timetable";
import { cmPerSec, type Calibration } from "./calibration.js";

/*
 * Fahrautomat (Automatik Stufe 2): fährt eine Lok über eine gesicherte Fahrstraße. Er fährt erst an, wenn die Sicherung
 * die Fahrstraße gestellt hat (Signal auf Fahrt), bremst beim Erreichen des Zielblocks und hält dort an.
 * Er stellt selbst nichts: Weichen, Signale und Verriegelung bleiben Sache der Sicherung.
 *
 * Sicherheit:
 *  - Anfahren nur bei gestellter Fahrstraße, deren Blöcke alle melden. Störung oder Auflösung unterwegs: Lok hält sofort.
 *  - Hält der Bediener die Lok an, wechselt er die Richtung oder löst er den Lok-Nothalt aus, lässt der Automat die
 *    Lok los und fährt nicht wieder an. Ändert der Bediener nur die Geschwindigkeit, hält der Automat trotzdem im Ziel.
 *  - Fällt die Gleisspannung weg (Aus, Nothalt, Kurzschluss), enden alle Aufträge; beim Einschalten fährt nichts von selbst los.
 *  - Meldet ein Block der Fahrstraße nichts mehr (Melder oder Kamera fällt aus), hält die Lok sofort. Ist die Fahrstraße
 *    schon aufgelöst, gilt das bis zum Halt für den Zielblock.
 *  - Übernimmt ein neuer Auftrag eine Lok, die noch fährt, darf sie durchfahren. Steht die nächste Fahrstraße nicht rechtzeitig,
 *    hält sie, wo sie nach dem alten Auftrag gehalten hätte.
 *  - Erreicht die Lok das Ziel nicht in der vorgegebenen Zeit, hält sie an.
 *  - Ohne Verbindung enden alle Aufträge (es lässt sich nichts mehr befehlen).
 */

export interface DriveOrder {
  trainId: string;
  address: number;
  routeId: string;
  forward: boolean;
  /** Fahrstufe 1..126 */
  speed: number;
  /** nach dem Einfahren in den Zielblock so lange langsam weiter, dann Halt (ms) */
  stopDelayMs: number;
}

export type DrivePhase = "waiting" | "driving" | "braking";
export interface DriveView { trainId: string; address: number; routeId: string; phase: DrivePhase }
export interface DriveResult { trainId: string; routeId: string; ok: boolean; text: string; ts: number }

export interface DriveDeps {
  layout(): Layout;
  /** Status der Fahrstraße in der Sicherung; undefined = nicht (mehr) angefordert */
  routeStatus(routeId: string): string | undefined;
  /** Blöcke einer angeforderten Fahrstraße; leer, wenn sie nicht (mehr) angefordert ist */
  routeBlocks(routeId: string): string[];
  /** Fahrbefehl; speed 0 = normaler Halt mit der Bremsverzögerung des Decoders */
  drive(address: number, speed: number, forward: boolean): void;
  now?(): number;
  /** nach jeder Änderung, die die Oberfläche zeigen soll */
  changed?(): void;
  /** Lok steht im Ziel (nicht bei Abbruch) */
  arrived?(order: DriveOrder): void;
  /** Der Automat hat die Lok vorzeitig losgelassen (Handbedienung, Nothalt, Störung …); wer den Auftrag gab, darf sie nicht wieder losschicken */
  gaveUp?(order: DriveOrder, text: string): void;
  /** jedes Ende eines Auftrags, für den Verlauf */
  log?(order: DriveOrder, text: string, ok: boolean): void;
}

interface Job { order: DriveOrder; phase: DrivePhase; createdAt: number; startedAt?: number; commandedAt: number; /** wartet, während die Lok vom vorigen Auftrag her noch fährt */ rolling?: boolean; /** spätestens dann steht sie; `timer` sorgt dafür */ haltAt?: number; timer?: NodeJS.Timeout }

const moving = (job: Job) => job.phase !== "waiting" || !!job.rolling;

type Live = LayoutLiveState & { connected: boolean; power?: string };

/** Kriechfahrt im Zielblock: ein Drittel der Reisegeschwindigkeit, mindestens Fahrstufe 8, nie schneller als die Reise. */
export const creepSpeed = (speed: number) => Math.max(1, Math.min(speed, Math.max(8, Math.round(speed / 3))));

/**
 * Fahrauftrag für einen Zug: seine Fahrdaten oder die Vorgaben. Ein Halteweg (cm) wird über die Kennlinie der Lok in die
 * Zeit der Kriechfahrt umgerechnet; ohne Kennlinie gilt die eingestellte Zeit.
 */
export function orderFor(train: Train, routeId: string, forward: boolean, cal?: Calibration): DriveOrder {
  const d: TrainDrive = train.drive ?? DEFAULT_DRIVE;
  const crawl = d.stopCm ? cmPerSec(cal, creepSpeed(d.speed)) : undefined;
  const stopDelayMs = d.stopCm && crawl ? Math.min(30_000, Math.round((d.stopCm / crawl) * 1000)) : d.stopDelayMs ?? DEFAULT_DRIVE.stopDelayMs;
  return { trainId: train.id, address: train.address, routeId, forward, speed: d.speed, stopDelayMs };
}

export class AutoDriver {
  private jobs = new Map<string, Job>();
  private results = new Map<string, DriveResult>();
  private now: () => number;

  constructor(
    private deps: DriveDeps,
    /** längste Fahrzeit bis zum Ziel (ms) */
    private maxRunMs = 5 * 60_000,
    /** so lange darf eine Fahrstraße nach dem Auftrag noch fehlen (ms) */
    private graceMs = 3000,
    /** Lok-Meldungen kurz nach einem eigenen Befehl sind dessen Echo, keine Handbedienung (ms) */
    private echoMs = 2000,
  ) { this.now = deps.now ?? Date.now; }

  /** Auftrag annehmen; ein früherer Auftrag desselben Zugs wird ersetzt. Fährt die Lok noch, darf sie bis zu dessen Halt weiterrollen. */
  assign(order: DriveOrder) {
    const t = this.now(), old = this.jobs.get(order.trainId);
    this.drop(order.trainId);
    const job: Job = { order, phase: "waiting", createdAt: t, commandedAt: -Infinity };
    this.jobs.set(order.trainId, job);
    if (old && moving(old)) {
      if (old.order.address !== order.address || old.order.forward !== order.forward) this.command(old, 0);
      else {
        const haltAt = old.haltAt ?? t + old.order.stopDelayMs;
        Object.assign(job, { rolling: true, commandedAt: old.commandedAt, haltAt });
        this.haltLater(job, haltAt - t, () => { job.rolling = false; this.command(job, 0); });
      }
    }
    this.results.delete(order.trainId);
    this.deps.changed?.();
  }

  /** Auftrag beenden; mit `halt` wird die Lok angehalten, wenn sie schon fährt. */
  cancel(trainId: string, text = "Abgebrochen", halt = true) {
    const job = this.jobs.get(trainId);
    if (!job) return;
    this.end(job, false, text, halt && moving(job));
  }

  /** Alle Aufträge beenden (Trennen, Beenden des Servers, Nothalt). */
  cancelAll(text: string) { for (const job of [...this.jobs.values()]) this.giveUp(job, text, moving(job)); }

  /**
   * Bedienung über OpenStellwerk: gilt sofort, ohne auf die Meldung der Zentrale zu warten (die in den ersten Sekunden nicht vom
   * Echo eines eigenen Befehls zu unterscheiden ist). Der Befehl selbst ist schon gesendet, der Automat lässt nur los.
   */
  onOperator(c: { address?: number; kind: "drive" | "stop" | "estop"; speed?: number; forward?: boolean }) {
    for (const job of [...this.jobs.values()]) {
      if (c.address !== undefined && c.address !== job.order.address) continue;
      if (c.kind === "estop") this.giveUp(job, c.address === undefined ? "Nothalt" : "Lok-Nothalt", false);
      else if (c.kind === "stop" || c.speed === 0) this.giveUp(job, "Von Hand angehalten", false);
      else if (moving(job) && c.forward !== undefined && c.forward !== job.order.forward) this.giveUp(job, "Von Hand übernommen (Richtung gewechselt)", false);
    }
  }

  has(trainId: string): boolean { return this.jobs.has(trainId); }

  /** true, solange es einen Auftrag gibt. Jeder endet von selbst: wartend mit der Sicherung, fahrend nach `maxRunMs`, kriechend nach der Haltezeit. */
  get active(): boolean { return this.jobs.size > 0; }

  view(): { jobs: DriveView[]; results: DriveResult[] } {
    const cutoff = this.now() - 60_000;
    for (const [id, r] of this.results) if (r.ts < cutoff) this.results.delete(id);
    return {
      jobs: [...this.jobs.values()].map((j) => ({ trainId: j.order.trainId, address: j.order.address, routeId: j.order.routeId, phase: j.phase })),
      results: [...this.results.values()],
    };
  }

  /** Bei jeder Zustandsänderung der Zentrale und mindestens einmal pro Sekunde aufrufen. */
  onState(live: Live) {
    if (!live.connected) {
      for (const job of [...this.jobs.values()]) this.giveUp(job, "Verbindung getrennt", false);
      return;
    }
    if (live.power !== undefined && live.power !== "on") { this.cancelAll(live.power === "emergencyStop" ? "Nothalt" : "Gleisspannung aus"); return; }
    const layout = this.deps.layout();
    const t = this.now();
    for (const job of [...this.jobs.values()]) {
      const { order } = job;
      const status = this.deps.routeStatus(order.routeId);
      const route = layout.routes.find((r) => r.id === order.routeId);
      if (!route) { this.giveUp(job, "Fahrstraße gibt es nicht mehr", moving(job)); continue; }
      if (status === "fault") { this.giveUp(job, "Störung der Fahrstraße", moving(job)); continue; }

      const starts = job.phase === "waiting" && (status === "set" || status === "running");
      if (starts || moving(job)) {
        // Meldet ein Block der Fahrstraße nichts mehr (Melder oder Kamera ausgefallen), weiß niemand, wo die Lok ist: sofort halten, gar nicht erst anfahren.
        // Ohne Fahrstraße zählt nur der Block, in dem sie ausrollt; die durchfahrenen hat sie hinter sich.
        const rest = job.phase === "braking" ? route.to : job.phase === "waiting" ? route.from : undefined;
        const watched = status === undefined ? [rest] : this.deps.routeBlocks(order.routeId);
        const silent = (layout.blocks ?? []).find((b) => watched.includes(b.id) && blockOccupied(layout, b, live) === undefined);
        if (silent) { this.giveUp(job, `Block „${silent.name}“ meldet nichts mehr`, moving(job)); continue; }
      }
      if (starts) {
        clearTimeout(job.timer);
        job.haltAt = undefined;
        job.phase = "driving";
        job.startedAt = t;
        this.command(job, order.speed);
        this.deps.changed?.();
        continue;
      }
      if (job.phase === "waiting") {
        if (status === undefined && t - job.createdAt > this.graceMs) this.giveUp(job, "Fahrstraße nicht mehr angefordert", moving(job));
        continue;
      }
      if (job.phase !== "driving") continue; // braking: the timer finishes it

      const target = route.to && route.to !== route.from ? (layout.blocks ?? []).find((b) => b.id === route.to) : undefined;
      if (target ? blockOccupied(layout, target, live) === true : status === undefined) { this.arrive(job); continue; }
      if (status === undefined) { this.giveUp(job, "Fahrstraße aufgelöst", true); continue; }
      if (t - (job.startedAt ?? t) > this.maxRunMs) this.giveUp(job, "Ziel nicht rechtzeitig erreicht", true);
    }
  }

  /** Lok-Meldung: Handbedienung erkennen. */
  onLoco(_prev: LocoInfo | undefined, next: LocoInfo) {
    for (const job of [...this.jobs.values()]) {
      if (job.order.address !== next.address) continue;
      // An emergency stop is never the echo of our own drive command, so it counts at once; speed and direction
      // right after a command are probably just that echo.
      if (next.emergencyStop) { this.giveUp(job, "Lok-Nothalt", false); continue; }
      if (!moving(job)) continue;
      if (this.now() - job.commandedAt < this.echoMs) continue;
      if (next.forward !== job.order.forward) this.giveUp(job, "Von Hand übernommen (Richtung gewechselt)", false);
      else if (next.speed === 0) this.giveUp(job, "Von Hand angehalten", false);
    }
  }

  private arrive(job: Job) {
    const { order } = job;
    job.phase = "braking";
    if (order.stopDelayMs > 0) {
      this.command(job, creepSpeed(order.speed));
      job.haltAt = this.now() + order.stopDelayMs;
      this.haltLater(job, order.stopDelayMs, () => this.finish(job));
      this.deps.changed?.();
    } else this.finish(job);
  }

  private haltLater(job: Job, ms: number, halt: () => void) {
    job.timer = setTimeout(() => { job.timer = undefined; halt(); }, ms);
    job.timer.unref?.();
  }

  private finish(job: Job) {
    if (this.jobs.get(job.order.trainId) !== job) return; // replaced meanwhile: the next order drives on
    this.end(job, true, "Im Ziel angehalten", true);
    try { this.deps.arrived?.(job.order); } catch (e) { console.error("Fahrautomat:", (e as Error).message); }
  }

  private command(job: Job, speed: number) {
    job.commandedAt = this.now();
    try { this.deps.drive(job.order.address, speed, job.order.forward); } catch { /* getrennt: der nächste onState beendet den Auftrag */ }
  }

  /** Vorzeitiges Ende, das nicht vom Auftraggeber kommt: ihm Bescheid geben. */
  private giveUp(job: Job, text: string, halt: boolean) {
    if (this.jobs.get(job.order.trainId) !== job) return;
    this.end(job, false, text, halt);
    this.deps.gaveUp?.(job.order, text);
  }

  private end(job: Job, ok: boolean, text: string, halt: boolean) {
    if (this.jobs.get(job.order.trainId) !== job) return;
    clearTimeout(job.timer);
    this.jobs.delete(job.order.trainId);
    if (halt) this.command(job, 0);
    this.results.set(job.order.trainId, { trainId: job.order.trainId, routeId: job.order.routeId, ok, text, ts: this.now() });
    this.deps.log?.(job.order, text, ok);
    this.deps.changed?.();
  }

  /** Ohne Halt und ohne Ergebnis entfernen (wird ersetzt). */
  private drop(trainId: string) {
    const job = this.jobs.get(trainId);
    if (!job) return;
    clearTimeout(job.timer);
    this.jobs.delete(trainId);
  }
}
