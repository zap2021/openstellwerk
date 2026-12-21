/*
 * Rampensteuerung: führt die gesendete Fahrstufe einer Lok im festen Takt an die Zielstufe heran (realistische Trägheit).
 * Rate bei Fahrstufe s: base * (0.5 + s/126) Stufen/s mit base = 126/Sekunden; Ziel 0 bremst mit doppelter Rate.
 */

export type Inertia = "rangier" | "reise" | "gueter";

/** Dauer für 0 → 126 (nominal). */
export const INERTIA_SECONDS: Record<Inertia, number> = { rangier: 15, reise: 40, gueter: 70 };

export const isInertia = (v: unknown): v is Inertia => typeof v === "string" && Object.prototype.hasOwnProperty.call(INERTIA_SECONDS, v);

export interface RampDeps {
  send(addr: number, speed: number, forward: boolean): void;
  currentSpeed(addr: number): number | undefined;
  /** Gemeldete Fahrtrichtung; ein Richtungswechsel in Fahrt wird nie angerampt. */
  currentForward?(addr: number): boolean | undefined;
  inertia(addr: number): Inertia | undefined;
  changed?(): void;
}

/** So lange kann eine Meldung noch das Echo eines eigenen Befehls sein. */
const ECHO_MS = 3000;

interface Ramp { pos: number; sent: number; recent: { speed: number; at: number }[]; target: number; forward: boolean; inertia: Inertia; timer: ReturnType<typeof setInterval> }

export class RampController {
  private ramps = new Map<number, Ramp>();

  constructor(private deps: RampDeps, private tickMs = 250) {}

  /**
   * Ziel mit Trägheit anfahren; ohne Trägheit, ohne bekannte Ist-Stufe, bei Richtungswechsel in Fahrt oder gleichem Ziel direkt senden.
   * Richtungswechsel im Stand (auch mitten in einer Rampe bei Stufe 0) setzt die Richtung bei Stufe 0 und rampt neu an.
   */
  request(addr: number, target: number, forward: boolean): void {
    const inertia = this.deps.inertia(addr);
    let running = this.ramps.get(addr);
    const curForward = running ? running.forward : this.deps.currentForward?.(addr);
    let start = running ? running.pos : this.deps.currentSpeed(addr);
    let ended = false;
    if (running && running.forward !== forward && Math.trunc(running.pos) === 0) {
      ended = this.end(addr);
      running = undefined;
      start = 0;
    }
    const flip = curForward !== undefined && curForward !== forward && (running !== undefined || (start ?? 0) > 0);
    if (!inertia || start === undefined || flip || Math.trunc(start) === target) {
      this.direct(addr, target, forward);
      if (ended) this.deps.changed?.();
      return;
    }
    if (running) {
      running.target = target;
      running.inertia = inertia;
      this.deps.changed?.();
      return;
    }
    const from = Math.trunc(start);
    if (curForward !== undefined && curForward !== forward) this.deps.send(addr, from, forward); // Richtung im Stand gleich setzen
    const ramp: Ramp = { pos: start, sent: from, recent: [{ speed: from, at: Date.now() }], target, forward, inertia, timer: setInterval(() => this.tick(addr), this.tickMs) };
    ramp.timer.unref?.();
    this.ramps.set(addr, ramp);
    this.deps.changed?.();
  }

  /**
   * Gemeldeter Zustand der Lok (Zentrale). Weicht er von der Rampe ab (andere Richtung, oder eine Stufe, die wir in den letzten
   * Sekunden nicht gesendet haben; bei langsamer Verbindung kommen Meldungen mehrere Schritte zu spät), hat ein Handregler oder eine andere App eingegriffen: Rampe aufheben, damit sie den Eingriff nicht überfährt.
   */
  observe(addr: number, speed: number, forward: boolean): void {
    const r = this.ramps.get(addr);
    if (!r) return;
    // Ein gemeldeter Halt gilt immer, sobald wir schon eine Stufe über 0 gesendet haben: er darf nicht als altes Echo der Stufe 0 gelten.
    if (forward !== r.forward || (speed === 0 && r.sent > 0) || (speed !== r.sent && !r.recent.some((x) => x.speed === speed && Date.now() - x.at < ECHO_MS))) this.cancel(addr);
  }

  /** Rampe aufheben und sofort senden. */
  direct(addr: number, speed: number, forward: boolean): void {
    this.cancel(addr);
    this.deps.send(addr, speed, forward);
  }

  cancel(addr: number): void {
    if (this.end(addr)) this.deps.changed?.();
  }

  cancelAll(): void {
    let any = false;
    for (const addr of [...this.ramps.keys()]) any = this.end(addr) || any;
    if (any) this.deps.changed?.();
  }

  /** Laufende Ziele je Adresse. */
  targets(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const [addr, r] of this.ramps) out[addr] = r.target;
    return out;
  }

  private end(addr: number): boolean {
    const r = this.ramps.get(addr);
    if (!r) return false;
    clearInterval(r.timer);
    this.ramps.delete(addr);
    return true;
  }

  private tick(addr: number): void {
    const r = this.ramps.get(addr);
    if (!r) return;
    const base = 126 / INERTIA_SECONDS[r.inertia];
    const rate = base * (0.5 + r.pos / 126) * (r.target === 0 ? 2 : 1);
    const step = (rate * this.tickMs) / 1000;
    const up = r.target > r.pos;
    r.pos = up ? Math.min(r.target, r.pos + step) : Math.max(r.target, r.pos - step);
    const done = r.pos === r.target;
    const out = done ? r.target : Math.trunc(r.pos);
    try {
      if (out !== r.sent) { this.deps.send(addr, out, r.forward); r.sent = out; r.recent = [...r.recent.filter((x) => Date.now() - x.at < ECHO_MS), { speed: out, at: Date.now() }]; }
    } catch {
      // Senden fehlgeschlagen (z. B. getrennt): Rampe beenden, kein Fehler nach außen
      this.end(addr);
      this.deps.changed?.();
      return;
    }
    if (done) { this.end(addr); this.deps.changed?.(); }
  }
}
