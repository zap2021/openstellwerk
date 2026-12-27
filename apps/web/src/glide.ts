/*
 * Weiche Anzeige eines Werts, der nur in Sprüngen gemeldet wird (Fahrstufe, Helligkeit). Nur für die Darstellung:
 * Gesendet und als Zahl angezeigt wird immer der echte Wert.
 */

/** Einzelner Sprung: kurz und auslaufend. */
const JUMP_MS = 260;
/** Folge kleiner Schritte (Rampe des Servers, ein Schritt je 250 ms oder langsamer): gleichmäßig bis zum nächsten Schritt weiterlaufen. */
const STEP_MAX = 8;
const STEP_GAP_MS = 1500;

export class Glide {
  private from: number;
  private to: number;
  private start = 0;
  private ms = 0;
  private linear = false;
  private changed = -Infinity;

  constructor(value: number) { this.from = this.to = value; }

  /** Ohne Bewegung setzen (Finger am Regler, reduzierte Bewegung). */
  set(value: number) { this.from = this.to = value; this.ms = 0; this.changed = -Infinity; }

  aim(to: number, now: number) {
    if (to === this.to) return;
    const from = this.at(now); // noch mit der alten Kurve
    const gap = now - this.changed;
    // Halt immer zügig zeigen, nie im Takt der letzten Schritte nachlaufen
    this.linear = to !== 0 && gap <= STEP_GAP_MS && Math.abs(to - this.to) <= STEP_MAX;
    this.ms = this.linear ? Math.max(100, gap * 1.1) : JUMP_MS;
    this.from = from;
    this.to = to;
    this.start = this.changed = now;
  }

  at(now: number): number {
    if (this.done(now)) return this.to;
    const t = Math.max(0, (now - this.start) / this.ms);
    return this.from + (this.to - this.from) * (this.linear ? t : 1 - (1 - t) ** 3);
  }

  done(now: number): boolean { return now - this.start >= this.ms; }
}
