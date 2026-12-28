import { randomBytes } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { Worker } from "node:worker_threads";
import type { FastifyInstance } from "fastify";
import { JsonFile } from "./json-file.js";
import { ACCESS, hashOf, MAX_PER_SECOND, type AccessKind, type Account, type Denied, type FromWorker, type Mark, type Seen, type ToWorker, type WorkerSetup } from "./mqtt-access.js";

/*
 * Eigener MQTT-Broker für Module an der Anlage. Aus, bis ihn jemand einschaltet. Er läuft in einem Worker (mqtt-worker.ts);
 * hier liegen nur Einstellung, Zugänge und das Starten, damit kein Gerät und kein Fehler dort die Zugsteuerung aufhält.
 * Aedes darf dieser Prozess deshalb nie laden.
 */

type Mode = "off" | "local" | "lan";
interface MqttConfig { mode: Mode; port: number; devices: Account[] }
export interface MqttDeviceView {
  name: string; kind: AccessKind; online: boolean; address?: string;
  /** Seit wann verbunden. */
  since?: number;
  /** Letzte angenommene und letzte verworfene Meldung, seit der Server läuft. */
  last?: Mark; refused?: Mark;
}
/** Fremder Broker laut OPENSTELLWERK_MQTT_URL; die Adresse ohne Zugangsdaten, leer, wenn sie unbrauchbar ist. */
export interface ExternalView { url: string; connected: boolean; problem?: string }
export interface MqttView {
  /** aus, nur dieser Rechner, Heimnetz */
  mode: Mode; port: number; running: boolean; problem?: string;
  /** Adressen, die man am Gerät als Broker einträgt; leer, solange der Broker nicht im Heimnetz lauscht. */
  addresses: string[];
  denied?: Denied;
  /** Gesetzt: Der eigene Broker bleibt aus. */
  external?: ExternalView;
  devices: MqttDeviceView[];
}

const DEFAULT_PORT = 1883;
const HOST = { local: "127.0.0.1", lan: "0.0.0.0" };
const NAME = /^[a-z0-9_-]{1,32}$/;
const HASH = /^sha256\$[0-9a-f]{64}$/;
const MAX_DEVICES = 50;
/** Der Server selbst; als Name eines Geräts unzulässig. */
const SERVER = "$server";
const RESTART_MS = [1000, 2000, 4000, 5000];
/** Länger darf ein Start nicht dauern; ein Raspberry Pi braucht einige Sekunden. */
const START_MS = 30_000;
/** So lange muss der Broker laufen, bis eine Absturzserie als überstanden gilt. */
const STABLE_MS = 5 * 60_000;
const REFUSED_LOG_MS = 3_600_000;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const newPassword = () => randomBytes(18).toString("base64url");

function parsePort(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 1024 || (v as number) > 65535) throw httpError(400, "Port: ganze Zahl von 1024 bis 65535 erwartet");
  return v as number;
}
function parseMode(v: unknown): Mode {
  if (v !== "off" && v !== "local" && v !== "lan") throw httpError(400, "MQTT: aus, nur dieser Rechner oder Heimnetz erwartet");
  return v;
}
function parseName(v: unknown): string {
  if (typeof v !== "string" || !NAME.test(v)) throw httpError(400, "Name: 1 bis 32 Zeichen aus a–z, 0–9, _ und - erwartet");
  return v;
}
function parseKind(v: unknown): AccessKind {
  if (typeof v !== "string" || !Object.hasOwn(ACCESS, v)) throw httpError(400, "Art des Zugangs unbekannt");
  return v as AccessKind;
}
/** Prüft den Inhalt von mqtt.json; wirft beim ersten Fehler. */
function parseConfig(raw: unknown): MqttConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(o.devices)) throw new Error("Liste der Zugänge erwartet");
  if (o.devices.length > MAX_DEVICES) throw new Error(`höchstens ${MAX_DEVICES} Zugänge erlaubt`);
  const devices: Account[] = [];
  for (const v of o.devices) {
    const d = (v ?? {}) as Partial<Account>;
    const name = parseName(d.name);
    if (devices.some((x) => x.name === name)) throw new Error(`Zugang „${name}“ kommt doppelt vor`);
    if (typeof d.hash !== "string" || !HASH.test(d.hash)) throw new Error(`Zugang „${name}“: Passwort-Hash ungültig`);
    devices.push({ name, kind: parseKind(d.kind), hash: d.hash });
  }
  return { mode: parseMode(o.mode), port: parsePort(o.port), devices };
}

export class MqttBroker {
  private config: MqttConfig = { mode: "off", port: DEFAULT_PORT, devices: [] };
  private store: JsonFile<MqttConfig>;
  private worker?: Worker;
  /** Nachrichten an den laufenden Worker; `Seen.received` hinkt hinterher, solange er nicht alle kennt. */
  private sent = 0;
  private password?: string;
  private online = new Map<string, { address: string; since?: number }>();
  private seen = new Map<string, { last?: Mark; refused?: Mark }>();
  private refusedLogged = new Map<string, number>();
  private denied?: Denied;
  private problem?: string;
  private crashes = 0;
  private restartTimer?: NodeJS.Timeout;
  private startTimer?: NodeJS.Timeout;
  private stableTimer?: NodeJS.Timeout;
  private listeners: (() => void)[] = [];
  private closed = false;
  /** Starten und Beenden laufen nacheinander. */
  private work: Promise<void>;
  /** Erledigt, sobald der gespeicherte Zustand hergestellt ist; scheitert nie. */
  readonly ready: Promise<void>;

  /** `external`: Ein fremder Broker ist eingestellt, dieser hier startet nie. `boot` und die Zeiten nur für Tests. */
  constructor(private o: { addresses: () => string[]; external?: () => ExternalView | undefined; file?: string; log?: (text: string, ok: boolean) => void; boot?: URL; startMs?: number; restartMs?: number[]; stableMs?: number }) {
    this.store = new JsonFile(o.file, { mode: 0o600 });
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.config = parseConfig(raw); } catch (e) { console.error("mqtt.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
    this.ready = this.work = this.start();
  }

  view(): MqttView {
    const { mode, port, devices } = this.config, external = this.o.external?.();
    return {
      mode, port, running: !!this.password, addresses: mode === "lan" && !this.o.external ? this.o.addresses() : [],
      ...(external ? { external } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.denied ? { denied: this.denied } : {}),
      devices: devices.map(({ name, kind }) => {
        const connection = this.online.get(name);
        return { name, kind, online: !!connection, ...connection, ...this.seen.get(name) };
      }),
    };
  }

  /** Zugang für den Server selbst, nur von diesem Rechner; gilt bis zum nächsten Start des Brokers. */
  endpoint(): { port: number; username: string; password: string } | undefined {
    return this.password ? { port: this.config.port, username: SERVER, password: this.password } : undefined;
  }

  /** Namen der Zugänge; leer, solange der Broker ausgeschaltet ist. */
  names(): string[] { return this.config.mode === "off" ? [] : this.config.devices.map((d) => d.name); }

  /** Meldet jeden Start des Brokers. Der hat dann alles vergessen, und `endpoint()` ist neu. */
  onUp(cb: () => void): void { this.listeners.push(cb); }

  /** Für den eigenen Client: Der Worker lebt, antwortet aber nicht. Weiter wie nach einem Absturz, mit denselben Pausen. `password` nennt den gemeinten Start. */
  restartHung(password: string): void {
    if (password !== this.password) return;
    if (!this.crashes) console.error("MQTT-Broker: antwortet nicht mehr");
    void this.worker?.terminate();
  }

  async configure(patch: { mode?: unknown; port?: unknown }): Promise<void> {
    this.checkOwn();
    const mode = patch.mode === undefined ? this.config.mode : parseMode(patch.mode);
    const port = patch.port === undefined ? this.config.port : parsePort(patch.port);
    // Nach einem Fehlschlag ist auch eine unveränderte Einstellung ein neuer Versuch.
    const changed = mode !== this.config.mode || port !== this.config.port || (mode !== "off" && !this.password);
    this.save({ ...this.config, mode, port });
    if (changed) await this.restart();
  }

  /** @returns das Passwort; danach kennt der Server nur noch den Hash. */
  add(n: unknown, k: unknown): { name: string; password: string } {
    this.checkOwn();
    const name = parseName(n), kind = parseKind(k);
    if (this.config.devices.some((d) => d.name === name)) throw httpError(400, `Einen Zugang „${name}“ gibt es schon`);
    if (this.config.devices.length >= MAX_DEVICES) throw httpError(400, `Höchstens ${MAX_DEVICES} Zugänge erlaubt`);
    const password = newPassword();
    this.saveDevices([...this.config.devices, { name, kind, hash: hashOf(password) }]);
    return { name, password };
  }

  renew(name: string): { name: string; password: string } {
    this.check(name);
    const password = newPassword();
    this.saveDevices(this.config.devices.map((d) => (d.name === name ? { ...d, hash: hashOf(password) } : d)));
    this.online.delete(name);
    this.send({ type: "kick", name });
    return { name, password };
  }

  remove(name: string): void {
    this.check(name);
    this.saveDevices(this.config.devices.filter((d) => d.name !== name));
    this.online.delete(name);
    this.seen.delete(name);
    this.refusedLogged.delete(name);
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.restart();
  }

  /** Nur für Tests: beendet den Worker, als wäre er abgestürzt. */
  crashForTest(): void { void this.worker?.terminate(); }

  private checkOwn(): void {
    if (this.o.external) throw httpError(409, "OpenStellwerk nutzt einen fremden MQTT-Broker (OPENSTELLWERK_MQTT_URL). Der eigene lässt sich erst ändern, wenn diese Einstellung entfernt und der Server neu gestartet ist.");
  }
  private check(name: string): void {
    this.checkOwn();
    if (!this.config.devices.some((d) => d.name === name)) throw httpError(404, "Zugang nicht gefunden");
  }
  private save(config: MqttConfig): void {
    this.config = config;
    this.store.write(() => this.config);
  }
  /** Erst wenn es gespeichert ist, gilt es: Sonst wäre nach einem Absturz ein widerrufenes Passwort wieder gültig. */
  private saveDevices(devices: Account[]): void {
    const before = this.config;
    this.save({ ...before, devices });
    try { this.store.flush(); } catch (e) {
      this.save(before);
      throw httpError(500, `Die Änderung wurde nicht gespeichert, es bleibt beim Alten (${(e as Error).message})`);
    }
    this.send({ type: "accounts", list: devices });
  }
  private send(m: ToWorker): void {
    if (!this.worker) return; // der nächste Start bringt die Zugänge mit
    this.sent++;
    this.worker.postMessage(m);
  }
  private log(text: string, ok: boolean): void {
    if (!ok) console.error(text);
    try { this.o.log?.(text, ok); } catch { /* der Verlauf ist hier zweitrangig */ }
  }

  private restart(): Promise<void> {
    const halted = this.halt(); // sofort: Ein Start, der noch läuft oder hängt, hielte sonst die Schlange auf
    return this.work = this.work.then(async () => { await halted; await this.halt(); await this.start(); });
  }

  /** Der Worker ist weg oder wird es gleich sein: nichts mehr anzeigen, was nur er wusste. */
  private down(): Worker | undefined {
    const { worker } = this;
    clearTimeout(this.restartTimer);
    clearTimeout(this.startTimer);
    clearTimeout(this.stableTimer);
    this.worker = this.password = this.denied = this.problem = undefined;
    this.online.clear();
    return worker;
  }
  private async halt(): Promise<void> { await this.down()?.terminate(); }

  /** Kehrt zurück, sobald der Broker lauscht oder feststeht, dass er es nicht tut. */
  private async start(): Promise<void> {
    const { mode, port, devices } = this.config;
    if (mode === "off" || this.closed || this.o.external) { this.crashes = 0; return; }
    const password = newPassword();
    const workerData: WorkerSetup = { host: HOST[mode], port, server: { name: SERVER, hash: hashOf(password) }, accounts: devices };
    // Ein --max-old-space-size aus NODE_OPTIONS (Dienst auf dem Pi) hebt sonst die Grenze des Workers auf. Der Hauptprozess hat seine beim Start übernommen und behält sie.
    setFlagsFromString("--max-old-space-size=0");
    let worker: Worker;
    try { worker = this.worker = new Worker(this.o.boot ?? new URL("./mqtt-worker-boot.mjs", import.meta.url), { workerData, resourceLimits: { maxOldGenerationSizeMb: 64 } }); } catch (e) {
      console.error("MQTT-Broker:", e); // das System gibt gerade keinen Thread her
      this.crashed();
      return;
    }
    this.sent = 0;
    this.startTimer = setTimeout(() => {
      if (!this.crashes) console.error("MQTT-Broker: antwortet beim Start nicht");
      void worker.terminate(); // weiter über „exit“ wie nach einem Absturz
    }, this.o.startMs ?? START_MS).unref();
    const failed = await new Promise<string | undefined>((resolve) => {
      worker.on("message", (m: FromWorker) => {
        if (worker !== this.worker) return;
        if (m.type === "seen") this.merge(m);
        else if (m.type === "failed") resolve(m.code);
        else { this.up(password); resolve(undefined); }
      });
      worker.on("error", (e) => { if (!this.crashes) console.error("MQTT-Broker:", e); }); // „exit“ folgt immer
      worker.on("exit", () => { if (worker === this.worker) this.crashed(); resolve(undefined); });
    });
    if (!failed || worker !== this.worker) return;
    await this.halt();
    this.problem = failed === "EADDRINUSE"
      ? `Port ${port} ist schon belegt. Vielleicht läuft auf diesem Rechner schon ein anderer MQTT-Broker.`
      : `Der Broker startet nicht (${failed}).`;
    this.log(`MQTT-Broker: ${this.problem}`, false);
  }

  private up(password: string): void {
    clearTimeout(this.startTimer);
    this.password = password;
    this.problem = undefined;
    this.stableTimer = setTimeout(() => {
      if (this.crashes) this.log("MQTT-Broker: läuft wieder", true);
      this.crashes = 0;
    }, this.o.stableMs ?? STABLE_MS).unref();
    for (const cb of this.listeners) try { cb(); } catch (e) { console.error("MQTT-Broker:", e); }
  }

  private crashed(): void {
    this.down();
    this.problem = "Der Broker ist abgestürzt und startet gleich neu.";
    if (!this.crashes) this.log("MQTT-Broker: abgestürzt, startet neu", false);
    const wait = this.o.restartMs ?? RESTART_MS;
    this.restartTimer = setTimeout(() => { this.work = this.work.then(() => (this.worker ? undefined : this.start())); }, wait[Math.min(this.crashes++, wait.length - 1)]).unref();
  }

  private merge(m: Seen): void {
    if (m.received !== this.sent) return; // überholt; nach jeder Nachricht folgt ein neuer Stand
    this.denied = m.denied;
    this.online.clear();
    for (const { name, address, since, last, refused } of m.devices) {
      const before = this.seen.get(name);
      this.seen.set(name, { ...before, ...(last ? { last } : {}), ...(refused ? { refused } : {}) });
      if (address) this.online.set(name, { address, since });
      if (refused && refused.at !== before?.refused?.at) this.logRefused(name, refused);
    }
  }

  private logRefused(name: string, { topic, tooBig, tooFast }: Mark): void {
    const now = performance.now(), before = this.refusedLogged.get(name);
    if (before !== undefined && now - before < REFUSED_LOG_MS) return;
    this.refusedLogged.set(name, now);
    const why = tooBig ? "Meldung verworfen, sie ist größer als 64 kB"
      : tooFast ? `Meldungen verworfen, es sind mehr als ${MAX_PER_SECOND} in der Sekunde` : `Thema „${topic}“ ist ihm nicht erlaubt`;
    this.log(`MQTT-Zugang „${name}“: ${why}`, false);
  }
}

export function registerMqttRoutes(app: FastifyInstance, broker: MqttBroker) {
  app.get("/api/mqtt", async () => broker.view());
  app.put<{ Body: { mode?: unknown; port?: unknown } | undefined }>("/api/mqtt", async (req) => { await broker.configure(req.body ?? {}); return broker.view(); });
  // Die Antwort trägt das Passwort: nirgends zwischenspeichern.
  app.post<{ Body: { name?: unknown; kind?: unknown } | undefined }>("/api/mqtt/devices", async (req, reply) => { reply.header("cache-control", "no-store"); return broker.add(req.body?.name, req.body?.kind ?? "vision"); });
  app.post<{ Params: { name: string } }>("/api/mqtt/devices/:name/password", async (req, reply) => { reply.header("cache-control", "no-store"); return broker.renew(req.params.name); });
  app.delete<{ Params: { name: string } }>("/api/mqtt/devices/:name", async (req) => { broker.remove(req.params.name); return { ok: true }; });
}
