import type { CameraZoneState, Layout, LocoInfo } from "@openstellwerk/protocol";
import { JsonFile } from "./json-file.js";
import { ROOT } from "./mqtt-access.js";
import type { MqttLink } from "./mqtt-link.js";
import { VISION_LIMITS, VisionEval, type SourceView } from "./vision-eval.js";
import type { Zone, ZoneStore } from "./zones.js";

/*
 * Verbindet die Auswertung (vision-eval.ts) mit MQTT, Zonen, Lokliste und Zentrale. Was hier entsteht, liest die Anlage
 * als Melder; zurück kommt nie ein Fahrbefehl. Geht hier etwas schief, sind die Zonen unbekannt und alles andere läuft weiter.
 * Zeiten sind stetig (performance.now), nur die Uhrzeit des letzten Reports für die Oberfläche nicht.
 */

export interface VisionDeps {
  link: Pick<MqttLink, "connected" | "publish" | "onMessage" | "onDropped" | "onChange">;
  zones: Pick<ZoneStore, "list" | "onSaved">;
  locos: () => { address: number; name?: string }[];
  layout: () => Layout;
  /** Namen der Zugänge am eigenen Broker. Fehlt bei einem fremden: Dort kennt sie niemand. */
  accounts?: () => string[];
  /** Zonen oder Quellen haben sich geändert. Wird auch mitten in anderen Aufrufen gerufen, darf also nicht sofort melden. */
  changed: () => void;
  log?: (text: string, ok: boolean) => void;
  /** Hebt auf, bis wohin revisions vergeben sind. */
  file?: string;
}

const TICK_MS = 250;
const TOPIC = /^openstellwerk\/vision\/([^/]+)\/(status|report)$/;
/** So viele revisions gelten auf einmal als vergeben: Die Datei wird dann nur selten geschrieben. */
const AHEAD = 1000;
/** Ließ sich das nicht speichern, folgt frühestens dann der nächste Versuch. */
const RESERVE_MS = 5000;
/** Die Verbindung verwirft über 200 kB. */
const MAX_CONFIG = 190 * 1024;
const LOG_MS = 60_000;
/** Die Lok-Suche ändert die Lokliste mehrmals je Sekunde; jede Änderung kostete eine config. */
const LOCOS_MS = 1000;
/** Dieselbe Störung steht höchstens einmal je Stunde im Verlauf. */
const FAULT_MS = 3_600_000;
const MAX_FAULTS = 20;

type Loco = Pick<LocoInfo, "address" | "speed" | "forward" | "emergencyStop">;
interface Drive { address: number; speed: number; forward: boolean }
/** `up`: Reports kommen; `shown`: was zuletzt im Verlauf stand. */
interface Watch { up: boolean; upAt: number; shown: boolean; loggedAt: number; downAt: number }

const topic = (name: string, what: string) => `${ROOT}vision/${name}/${what}`;
const duration = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

export class VisionService {
  private readonly vision: VisionEval;
  private readonly store: JsonFile<{ revision: number }>;
  /** Kleiner als dieser Wert dürfen revisions hinausgehen; er steht schon in der Datei. */
  private reserved = 0;
  /** Vorher keinen Versuch, revisions zu reservieren. */
  private reserveAt = -Infinity;
  private accounts = new Set<string>();
  /** Stand, den die Auswertung kennt. */
  private zones?: Zone[];
  private locoKey?: string;
  /** Seit wann eine geänderte Lokliste wartet. */
  private locosSince?: number;
  private config: { zones: Zone[]; locos: { address: number; name?: string }[] } = { zones: [], locos: [] };
  /** Letzter Stand der Zentrale. */
  private locos = new Map<number, Drive>();
  /** Je Quelle mit config: Loks, deren Stand sie noch nicht kennt. */
  private due = new Map<string, Set<number>>();
  private watched = new Map<string, Watch>();
  private failed = false;
  /** Fehlertext (ohne Zahlen) und wann er gemeldet wurde. */
  private faults = new Map<string, number>();
  private zoneKey = "";
  private sourceKey = "";
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(private d: VisionDeps) {
    this.store = new JsonFile(d.file);
    const raw = this.store.read(), saved = raw?.revision;
    if (raw !== undefined && !Number.isSafeInteger(saved)) this.store.markDamaged();
    // Die Uhr allein genügt nicht: Ein Raspberry Pi ohne Netz startet in der Vergangenheit.
    this.vision = new VisionEval(Math.max(Date.now(), Number.isSafeInteger(saved) ? saved! : 0));
    d.zones.onSaved(() => { this.work(() => { this.syncConfig(); this.sendConfigs(); }); this.report(false); });
    d.link.onMessage((t, payload, retained) => this.receive(t, payload, retained));
    // Verworfen wurde vielleicht „belegt“ oder eine neue Sitzung: Bis zu einem neuen Nachweis gilt nichts mehr.
    d.link.onDropped((t) => { const name = TOPIC.exec(t)?.[1]; if (name) { this.work(() => this.vision.fail(name)); this.report(false); } });
    d.link.onChange((connected) => { if (connected) this.work(() => { this.vision.renew(); this.sendConfigs(); }); });
    this.timer = setInterval(() => this.tick(), TICK_MS).unref();
    this.tick();
  }

  /**
   * Beitrag zum Zustand; leer ohne Zonen und Quellen. Wirft nie, denn ohne Zustand steht alles. Was abgelaufen ist, gilt
   * hier schon als unbekannt, auch wenn der Takt hinterherhinkt; gemeldet wird es erst von ihm.
   */
  view(): { cameraZones?: CameraZoneState[]; visionSources?: SourceView[] } {
    const zones = this.zoneStates();
    let sources: SourceView[] = [];
    try { sources = this.sources(); } catch { /* der Takt meldet es */ }
    return { ...(zones.length && { cameraZones: zones }), ...(sources.length && { visionSources: sources }) };
  }

  /**
   * Nach jeder Zustandsmeldung aufrufen, mit dem gemeldeten Stand: Eine Zone, die unbekannt wurde, bleibt es bis dahin.
   * Sonst entginge der Sicherung und dem Fahrautomaten ein Ausfall, dem gleich die nächste Meldung der Kamera folgte.
   */
  published({ cameraZones = [] }: { cameraZones?: CameraZoneState[] }): void {
    const { lost } = this.vision;
    if (!lost.size) return;
    const known = new Set(cameraZones.filter((z) => z.occupied !== undefined).map((z) => z.id));
    for (const id of lost) if (!known.has(id)) lost.delete(id);
    this.report(false);
  }

  /** Nennt der Kamera-Software die Lok im Block: an die Quelle, die die Kamera gerade gültig auswertet. */
  assign(address: number, blockId: string): void {
    if (this.closed) return;
    try {
      const layout = this.d.layout(), tiles = new Set(layout.blocks?.find((b) => b.id === blockId)?.tileIds);
      const ids = new Set(layout.tiles.flatMap((t) => (tiles.has(t.id) && t.feedback?.bus === "camera" ? [t.feedback.zone] : [])));
      this.vision.tick(performance.now());
      const bySource = new Map<string, string[]>();
      for (const { id, cameraId } of this.d.zones.list()) {
        const holder = ids.has(id) && this.vision.holder(cameraId);
        if (holder && this.known(holder)) bySource.set(holder, [...(bySource.get(holder) ?? []), id]);
      }
      for (const [name, zones] of bySource) this.d.link.publish(topic(name, "assign"), { type: "assign", address, zones }, { qos: 1 });
    } catch (e) { this.fault(e, `Lok ${address} nicht zugeordnet`); } // die Auswertung ist davon nicht betroffen
  }

  /** Stand einer Lok laut Zentrale; hinaus geht er im nächsten Takt. */
  onLoco({ address, speed, forward, emergencyStop }: Loco): void {
    const next = { address, speed: emergencyStop ? 0 : speed, forward }, before = this.locos.get(address);
    if (before?.speed === next.speed && before.forward === forward) return;
    this.locos.set(address, next);
    for (const list of this.due.values()) list.add(address);
  }

  /** Nothalt oder Gleisspannung aus: Alle Loks (oder diese eine) stehen, auch wenn die Zentrale das noch nicht gemeldet hat. */
  halt(address?: number): void {
    for (const l of this.locos.values()) if (l.speed && (address === undefined || l.address === address)) this.onLoco({ ...l, speed: 0, emergencyStop: false });
  }

  /** Ohne Zentrale weiß niemand, wie schnell die Loks fahren. */
  forgetLocos(): void { this.locos.clear(); }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
  }

  private tick(): void {
    const ok = this.work(() => {
      this.syncAccounts();
      this.syncConfig();
      this.vision.tick(performance.now());
      this.sendConfigs();
      this.sendDrive();
      this.watch();
    });
    if (ok) this.failed = false;
    this.report(true);
  }

  private receive(t: string, payload: Buffer, retained: boolean): void {
    const [, name, what] = TOPIC.exec(t) ?? [];
    if (!name) return;
    const ok = this.work(() => {
      if (!this.known(name)) return;
      if (this.d.accounts && !this.accounts.has(name)) { this.syncAccounts(); this.syncConfig(); } // eben erst angelegt
      const now = performance.now();
      if (what === "status" && !payload.length) { this.vision.remove(name); return; } // gespeicherter Status gelöscht
      let m: unknown;
      try { m = JSON.parse(payload.toString()); } catch { /* die Auswertung beanstandet es */ }
      for (const e of what === "status" ? this.vision.status(name, m, now) : this.vision.report(name, m, retained, now)) {
        this.d.link.publish(topic(name, "error"), { type: "error", ...e });
      }
      // Wer sich neu anmeldet, hat Änderungen verpasst.
      if (what === "status" && this.due.has(name)) this.allLocos(name);
      this.sendConfigs();
    });
    if (!ok) this.work(() => this.vision.fail(name));
    this.report(false);
  }

  private known(name: string): boolean { return !this.d.accounts || this.d.accounts().includes(name); }

  private sources(): SourceView[] {
    const now = performance.now(), offset = Date.now() - now;
    return this.vision.sources(now).filter((s) => this.known(s.name))
      .map(({ lastReportAt: at, ...s }) => ({ ...s, cameras: s.cameras.map((c) => ({ ...c, ageMs: Math.round(c.ageMs) })), ...(at !== undefined && { lastReportAt: Math.round(at + offset) }) }));
  }

  private zoneStates(): CameraZoneState[] {
    if (!this.failed) try {
      this.vision.tick(performance.now());
      return this.vision.zones().map((z) => (this.vision.lost.has(z.id) ? { id: z.id, mode: z.mode, locos: [] } : z));
    } catch { /* unbekannt ist sicher */ }
    return this.d.zones.list().map(({ id, mode }) => ({ id, mode, locos: [] }));
  }

  private syncAccounts(): void {
    if (!this.d.accounts) return;
    const next = new Set(this.d.accounts());
    for (const name of this.accounts) if (!next.has(name)) { this.vision.remove(name); this.due.delete(name); }
    this.accounts = next;
  }

  private syncConfig(): void {
    const zones = this.d.zones.list(), idle = this.d.accounts && !this.accounts.size;
    let { locos } = this.config, locoKey: string | undefined; // ohne Zugänge liest niemand die Lokliste
    if (!idle) {
      locos = this.d.locos().map(({ address, name }) => ({ address, ...(name && { name }) }));
      locoKey = JSON.stringify(locos);
    }
    if (zones === this.zones) {
      if (idle) { this.locoKey = undefined; return; }
      if (locoKey === this.locoKey) { this.locosSince = undefined; return; }
      const now = performance.now();
      if (this.locoKey !== undefined && now - (this.locosSince ??= now) < LOCOS_MS) return;
    }
    this.locosSince = undefined;
    this.vision.setConfig(zones, new Set(locos.map((l) => l.address)));
    this.zones = zones;
    this.locoKey = locoKey;
    const size = Buffer.byteLength(JSON.stringify({ zones, locos }));
    // Die Namen der Loks sind entbehrlich, die Zonen nicht.
    this.config = { zones, locos: size > MAX_CONFIG ? locos.map(({ address }) => ({ address })) : locos };
  }

  private sendConfigs(): void {
    if (!this.d.link.connected) return; // nach dem Verbinden kommen ohnehin alle dran
    const { reportMs, timeoutMs, maxAgeMs } = VISION_LIMITS, now = performance.now();
    if (now < this.reserveAt) return;
    const due = this.vision.takeConfigs(now);
    if (due.length && !this.reserve(due.at(-1)!.revision)) {
      this.reserveAt = now + RESERVE_MS;
      for (const { source } of due) this.vision.withdraw(source);
      return;
    }
    for (const { source, revision } of due) {
      if (!this.known(source)) continue;
      this.d.link.publish(topic(source, "config"), { type: "config", version: 1, revision, ...this.config, reportMs, timeoutMs, maxAgeMs }, { retain: true, qos: 1 });
      this.allLocos(source);
    }
  }

  /** Erst speichern, dann senden: Sonst vergäbe der Server nach einem Absturz dieselbe revision noch einmal. */
  private reserve(revision: number): boolean {
    if (revision < this.reserved) return true;
    const next = revision + AHEAD;
    this.store.write(() => ({ revision: next }));
    try { this.store.flush(); } catch (e) {
      console.error("vision.json nicht gespeichert:", (e as Error).message);
      return false;
    }
    this.reserved = next;
    return true;
  }

  private allLocos(source: string): void { this.due.set(source, new Set(this.locos.keys())); }

  /** Nur im Takt, also höchstens viermal je Sekunde und immer mit dem letzten Stand. */
  private sendDrive(): void {
    if (!this.d.link.connected) return;
    for (const [source, addresses] of this.due) {
      const locos = [...addresses].flatMap((a) => this.locos.get(a) ?? []);
      addresses.clear();
      if (locos.length) this.d.link.publish(topic(source, "drive"), { type: "drive", locos }, { qos: 1 });
    }
  }

  /** Verlauf: Ausfall ist, wenn 3 s kein gültiger Report kam, gleich aus welchem Grund. */
  private watch(): void {
    const now = performance.now(), names = new Set<string>();
    for (const { name, lastReportAt: at } of this.vision.sources(now)) {
      if (!this.known(name)) continue;
      names.add(name);
      const up = at !== undefined && now - at < VISION_LIMITS.timeoutMs, w = this.watched.get(name);
      if (!w) {
        if (up) this.watched.set(name, { up, upAt: now, shown: true, loggedAt: -Infinity, downAt: now });
        continue;
      }
      if (up && !w.up) w.upAt = now;
      w.up = up;
      if (up === w.shown || now - w.loggedAt < LOG_MS) continue;
      w.shown = up;
      w.loggedAt = now;
      if (!up) w.downAt = at!;
      this.log(up ? `Kamera-Software „${name}“ meldet wieder, Ausfall ${duration(w.upAt - w.downAt)}` : `Kamera-Software „${name}“ meldet nichts mehr, ihre Zonen sind unbekannt`, up);
    }
    // Ein fremder Broker kann beliebig viele Namen liefern.
    for (const map of [this.watched, this.due]) for (const name of map.keys()) if (!names.has(name)) map.delete(name);
  }

  /** Meldet geänderte Zonen sofort, geänderte Quellen nur im Takt. Alter, Zeitstempel und Zahlen in Texten zählen nicht. */
  private report(withSources: boolean): void {
    let changed = false;
    const zoneKey = JSON.stringify(this.zoneStates());
    if (zoneKey !== this.zoneKey) { this.zoneKey = zoneKey; changed = true; }
    if (withSources) try {
      const plain = (text?: string) => text?.replace(/\d+/g, "0");
      const sourceKey = JSON.stringify(this.sources().map((s) => [s.name, s.online, s.software, plain(s.problem), s.cameras.map((c) => [c.id, c.ok, plain(c.reason)])]));
      if (sourceKey !== this.sourceKey) { this.sourceKey = sourceKey; changed = true; }
    } catch { /* der Takt meldet es */ }
    if (changed && !this.closed) this.d.changed();
  }

  /** false: Es ging etwas schief. Bis zum nächsten gelungenen Takt sind dann alle Zonen unbekannt. */
  private work(run: () => void): boolean {
    if (this.closed) return true;
    try { run(); return true; } catch (e) {
      this.failed = true;
      this.fault(e);
      return false;
    }
  }

  private fault(e: unknown, what = "Fehler in der Auswertung, die Zonen sind so lange unbekannt"): void {
    const text = e instanceof Error ? e.message : String(e), key = `${what} ${text}`.replace(/\d+/g, "0"), now = performance.now();
    for (const [k, at] of this.faults) if (now - at >= FAULT_MS) this.faults.delete(k);
    if (this.faults.has(key) || this.faults.size >= MAX_FAULTS) return;
    this.faults.set(key, now);
    console.error("Kamera:", e);
    this.log(`${what} (${text})`, false);
  }

  private log(text: string, ok: boolean): void { try { this.d.log?.(text, ok); } catch { /* der Verlauf ist hier zweitrangig */ } }
}
