import type { LayoutCommand, TrackPower } from "@openstellwerk/protocol";
import { outputKey, placeName, type Light, type Output, type Scenery } from "@openstellwerk/scenery";
import type { SignalBox } from "./layout.js";
import type { Station } from "./station.js";
import type { LightDriver, LightStatus, LightTarget } from "./wled.js";

/*
 * Lampen an Schaltdecodern der Zentrale. Der Decoder bestätigt nichts, deshalb merkt sich der Treiber, was er zuletzt gesendet
 * hat, und gibt nur Unterschiede an das Stellwerk, das sie nachrangig sendet. Adressen des Gleisbilds gehören Weichen und
 * Signalen: dort schaltet das Licht nie.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Ohne Fahrstrom am Gleis hört kein Decoder zu. Beim Nothalt stehen nur die Loks, die Lampen leuchten weiter. */
const NO_POWER: Partial<Record<TrackPower, string>> = { off: "Gleisspannung aus", shortCircuit: "Kurzschluss, keine Gleisspannung", programming: "Programmiermodus, keine Gleisspannung" };

function command(o: Output, on: boolean): LayoutCommand | undefined {
  if (o.type === "turnout") return { type: "turnout", address: o.address, output: on !== !!o.invert ? 1 : 0 };
  if (o.type === "ext") return { type: "ext", address: o.address, value: on ? o.on : o.off };
  return undefined;
}

export class Z21LampDriver implements LightDriver {
  private targets: LightTarget[] = [];
  /** Zuletzt gegebener Wert je Adresse. */
  private sent = new Map<string, number>();
  /** Erst mit „connected“: vorher prüft die Zentrale noch, ob überhaupt jemand antwortet. */
  private online: boolean;
  private power?: TrackPower;
  private shown: string;
  private closed = false;
  private held = false;

  constructor(private box: SignalBox, station: Station, private changed: () => void = () => {}) {
    this.online = station.client.connected;
    this.power = station.snapshot().power;
    this.shown = this.summary();
    station.on("connected", () => { this.online = true; this.resend(); });
    station.on("resync", () => this.resend());
    station.on("state", (s) => {
      const before = this.power;
      this.power = s.power;
      if (!s.connected && this.online) { this.online = false; this.sync(); }
      // ohne Gleisspannung hat kein Decoder zugehört; die erste Meldung nach dem Verbinden ist kein Einschalten
      if (s.power === "on" && before !== undefined && before !== "on") this.resend();
      else if (s.power !== before) this.sync();
    });
    box.onSaved(() => this.sync());
  }

  apply(targets: LightTarget[]): void {
    this.targets = targets;
    this.sync();
  }

  status(t: LightTarget): { status: LightStatus; message?: string } {
    if (this.box.addresses().has(outputKey(t.output) ?? "")) return { status: "conflict", message: "Adresse belegt" };
    const message = this.outage();
    return message ? { status: "offline", message } : { status: "ok" };
  }

  /** Solange `f` Gleisbild und Lichtplan nacheinander ersetzt, passt beides nicht zusammen: erst danach wird geschaltet. */
  hold<T>(f: () => T): T {
    this.held = true;
    try { return f(); } finally { this.held = false; this.sync(); }
  }

  /** Die Lampen bleiben, wie sie sind. */
  close(): void { this.closed = true; }

  /** Warum gerade keine Lampe sicher leuchtet; eine noch nicht gemeldete Gleisspannung zählt nicht. */
  private outage(): string | undefined {
    if (this.box.addressesUnknown) return "Gleisbild beschädigt: gesperrt, bis eines gespeichert oder wiederhergestellt ist";
    return this.online ? this.power && NO_POWER[this.power] : "Keine Verbindung zur Zentrale";
  }

  private resend(): void {
    this.sent.clear();
    this.sync();
  }

  private sync(): void {
    if (this.closed || this.held) return;
    if (this.online && !this.box.addressesUnknown) this.queueChanges();
    const now = this.summary();
    if (now === this.shown) return;
    this.shown = now;
    this.changed();
  }

  private queueChanges(): void {
    const used = this.box.addresses(), wanted = new Set<string>();
    for (const { output, on } of this.targets) {
      const c = command(output, on), key = outputKey(output);
      if (!c || !key || used.has(key)) continue;
      wanted.add(key);
      const value = c.type === "turnout" ? c.output : c.value;
      if (this.sent.get(key) === value) continue;
      this.sent.set(key, value);
      this.box.queueLamp(c);
    }
    // Aus dem Plan genommen oder jetzt im Gleisbild: Wartendes verfällt, später beginnt die Adresse von vorn.
    for (const key of this.sent.keys()) if (!wanted.has(key)) { this.sent.delete(key); this.box.dropLamp(key); }
  }

  /** Wovon der Status abhängt. */
  private summary(): string {
    const used = this.box.addresses();
    return `${this.outage()} ${this.targets.map((t) => outputKey(t.output) ?? "").filter((k) => used.has(k)).join()}`;
  }
}

/* ---------- Adressen ---------- */

const lampName = (s: Scenery, l: Light) => { const o = s.objects.find((x) => x.id === l.objectId); return `${o ? `${placeName(o)}: ` : ""}${l.name}`; };
const keyOf = (l: Light) => l.output && outputKey(l.output);

/** Welche Lampe an der Adresse (`turnout:41`, `ext:7`) hängt, z. B. „Werkstatt: Halle“. */
export function lampAt(s: Scenery, key: string): string | undefined {
  const light = s.lights.find((l) => keyOf(l) === key);
  return light && lampName(s, light);
}

/** Direktbefehle würden an der Lichtsteuerung vorbei schalten; benutzt auch das Gleisbild die Adresse, gehört sie der Weiche. */
export function assertNotLamp(s: Scenery, used: ReadonlySet<string>, type: "turnout" | "ext", address: number): void {
  const key = `${type}:${address}`, lamp = used.has(key) ? undefined : lampAt(s, key);
  if (lamp) throw httpError(409, `Adresse ${address} gehört zur Lampe „${lamp}“. Bitte unter „Licht“ schalten.`);
}

/** Neu eingetragene Adressen dürfen nicht im Gleisbild stehen. Was das Licht schon hatte, bleibt speicherbar und zeigt „Adresse belegt“. */
export function checkLampAddresses(next: Scenery, before: Scenery, used: ReadonlySet<string>): void {
  const had = new Map(before.lights.map((l) => [l.id, keyOf(l)]));
  for (const l of next.lights) {
    const key = keyOf(l);
    if (key && used.has(key) && had.get(l.id) !== key) {
      throw httpError(400, `Adresse ${key.split(":")[1]} für die Lampe „${lampName(next, l)}“ benutzt schon das Gleisbild. Bitte eine freie Adresse eintragen.`);
    }
  }
}
