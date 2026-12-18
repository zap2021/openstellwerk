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

interface Ramp { pos: number; sent: number; target: number; forward: boolean; inertia: Inertia; timer: ReturnType<typeof setInterval> }

export class RampController {
  private ramps = new Map<number, Ramp>();

  constructor(private deps: RampDeps, private tickMs = 250) {}

  /** Ziel mit Trägheit anfahren; ohne Trägheit, ohne bekannte Ist-Stufe, bei Richtungswechsel oder gleichem Ziel direkt senden. */
  request(addr: number, target: number, forward: boolean): void {
    const inertia = this.deps.inertia(addr);
    const running = this.ramps.get(addr);
    const start = running ? running.pos : this.deps.currentSpeed(addr);
    const curForward = running ? running.forward : this.deps.currentForward?.(addr);
    const flip = curForward !== undefined && curForward !== forward && (running !== undefined || (start ?? 0) > 0);
    if (!inertia || start === undefined || flip || Math.trunc(start) === target) {
      this.direct(addr, target, forward);
      return;
    }
    if (running) {
      running.target = target;
      running.inertia = inertia;
      this.deps.changed?.();
      return;
    }
    const ramp: Ramp = { pos: start, sent: Math.trunc(start), target, forward, inertia, timer: setInterval(() => this.tick(addr), this.tickMs) };
    ramp.timer.unref?.();
    this.ramps.set(addr, ramp);
    this.deps.changed?.();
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
      if (out !== r.sent) { this.deps.send(addr, out, r.forward); r.sent = out; }
    } catch {
      // Senden fehlgeschlagen (z. B. getrennt): Rampe beenden, kein Fehler nach außen
      this.end(addr);
      this.deps.changed?.();
      return;
    }
    if (done) { this.end(addr); this.deps.changed?.(); }
  }
}
