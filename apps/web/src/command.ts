/*
 * Stempel für Bedienbefehle (Gegenstück: apps/server/src/command-gate.ts). Die Serverzeit kommt aus dem Herzschlag des WebSockets;
 * so erkennt der Server Befehle, die nach einer Funklücke verspätet ankommen oder sich überholt haben.
 */

/** Kennung dieser Seite (bis zum Neuladen) */
export const client = Array.from({ length: 12 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
let seq = 0;
let clock: { epoch: string; offset: number } | undefined;

/** Neue Verbindung: die Uhr neu lernen. */
export function resetClock() { clock = undefined; }

/** Herzschlag des Servers. Der schnellste Herzschlag einer Verbindung zählt: ein verspäteter ließe die Serverzeit nachgehen. */
export function learnClock(beat: { epoch: string; at: number }, now = performance.now()) {
  const offset = beat.at - now;
  if (!clock || clock.epoch !== beat.epoch || offset > clock.offset) clock = { epoch: beat.epoch, offset };
}

export function stamp(now = performance.now()): string | undefined {
  return clock ? `${client}.${++seq}.${clock.epoch}.${Math.max(0, Math.round(now + clock.offset))}` : undefined;
}

/** Befehle, auf die sofort eine Antwort kommen muss; lange Vorgänge (CV lesen, Update, Verbinden) gehören nicht dazu. */
export const isCommand = (method: string, url: string) =>
  method === "POST" && /^\/api\/(estop|accessory-estop|power|turnout\/\d+|accessory\/\d+|loco\/\d+\/(drive|stop|estop|function\/\d+|function-group|binary-state)|interlocking\/[^/]+\/(request|release)|live-routes(\/[^/]+\/clear)?|layout\/(route\/[^/]+\/run|tile\/[^/]+\/set)|layout-rules\/[^/]+\/run|lights(\/[^/]+)?|scenery\/objects\/[^/]+\/lights|lighting\/off|journeys(\/[^/]+\/cancel)?)$/.test(url);

/**
 * Sendet höchstens alle `gapMs`, den letzten Wert aber immer (Fahrregler: auch wenn der Finger liegen bleibt).
 */
export class Trailing<T> {
  private last = -Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private waiting?: { value: T };

  constructor(private send: (value: T) => void, private gapMs = 100, private now: () => number = () => performance.now()) {}

  push(value: T) {
    this.waiting = { value };
    if (this.timer !== undefined) return;
    const wait = this.last + this.gapMs - this.now();
    if (wait <= 0) this.flush();
    else this.timer = setTimeout(() => this.flush(), wait);
  }
  /** Wartenden Wert jetzt senden. */
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const w = this.waiting;
    this.waiting = undefined;
    if (!w) return;
    this.last = this.now();
    this.send(w.value);
  }
  cancel() { clearTimeout(this.timer); this.timer = undefined; this.waiting = undefined; }
}
