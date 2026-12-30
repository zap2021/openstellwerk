import { randomBytes } from "node:crypto";

/*
 * Schutz vor verspäteten und überholten Bedienbefehlen. Bricht das WLAN kurz weg, liefert TCP die aufgestauten Befehle später nach;
 * zwei schnelle Befehle können sich überholen. Die Oberfläche schickt deshalb zu jedem Bedienbefehl mit:
 *   X-Command: <Seite>.<laufende Nummer>.<Serverstart>.<geschätzte Serverzeit in ms>
 * Die Serverzeit lernt sie aus dem Herzschlag des WebSockets (Uhren von Tablet und Pi müssen nicht stimmen). Ohne Kopfzeile
 * (REST-Aufrufe von Hand oder aus Skripten) wird nichts geprüft.
 */

export interface CommandStamp { client: string; seq: number; epoch: string; at: number }

export function parseStamp(header: unknown): CommandStamp | undefined {
  const m = typeof header === "string" ? /^([\w-]{1,32})\.(\d{1,12})\.([\w-]{1,32})\.(\d{1,12})$/.exec(header) : null;
  return m ? { client: m[1]!, seq: Number(m[2]), epoch: m[3]!, at: Number(m[4]) } : undefined;
}

export class CommandGate {
  /** Kennung dieses Serverlaufs: ein Befehl von vor dem Neustart ist immer veraltet. */
  readonly epoch = randomBytes(4).toString("hex");
  private last = new Map<string, number>();

  constructor(private maxAgeMs = 3000, private now: () => number = () => Math.round(performance.now())) {}

  beat() { return { kind: "beat" as const, epoch: this.epoch, at: this.now() }; }

  /** Kam der Befehl zu spät an? Nur für Befehle, die etwas in Bewegung setzen; Halt gilt immer. */
  late(s: CommandStamp): boolean { return s.epoch !== this.epoch || this.now() - s.at > this.maxAgeMs; }

  /** true, wenn dieselbe Seite für diese Lok schon einen neueren Befehl geschickt hat; sonst wird er als neuester gemerkt. */
  overtaken(s: CommandStamp, address: number): boolean {
    const key = `${s.client}/${address}`;
    const newest = this.last.get(key);
    if (newest !== undefined && s.seq < newest) return true;
    this.last.delete(key); // re-insert: the map stays ordered by last use
    this.last.set(key, s.seq);
    if (this.last.size > 2000) this.last.delete(this.last.keys().next().value!);
    return false;
  }
}

/** Setzt dieser Bedienbefehl etwas in Bewegung? `route` ist das Muster der Route, nicht die Adresse. */
export function movesSomething(method: string, route: string, body: unknown): boolean {
  if (method !== "POST") return false;
  const b = (body && typeof body === "object" ? body : {}) as { speed?: unknown; on?: unknown };
  if (route === "/api/loco/:addr/drive") return Number(b.speed) !== 0;
  if (route === "/api/power") return b.on !== false;
  return /^\/api\/(loco\/:addr\/function\/:fn|turnout\/:addr|accessory\/:addr|interlocking\/:id\/request|live-routes|layout\/route\/:id\/run|layout\/tile\/:id\/set|layout-rules\/:id\/run|journeys)$/.test(route);
}
