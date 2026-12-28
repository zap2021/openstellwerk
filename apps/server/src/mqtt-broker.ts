import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";
import type { Aedes, Client } from "aedes";
import type { FastifyInstance } from "fastify";
import { JsonFile } from "./json-file.js";
import { isLocal } from "./wled.js";

/*
 * MQTT-Broker im Serverprozess, für Module an der Anlage. Aus, bis ihn jemand einschaltet; Aedes wird erst dann geladen.
 * Er teilt sich den Prozess mit der Zugsteuerung: Alles, was ein Gerät anhäufen könnte, hat deshalb eine Grenze, und kein
 * Fehler hier darf den Server aufhalten. Jedes Gerät hat einen eigenen Zugang und darf nur Themen unter seinem Namen benutzen.
 */

interface Device { name: string; /** `sha256$<hex>` */ hash: string }
export interface MqttConfig { enabled: boolean; port: number; devices: Device[] }
interface Mark { topic: string; at: number }
export interface MqttDeviceView {
  name: string; online: boolean; address?: string;
  /** Letzte angenommene Meldung und letztes verworfenes Thema, seit der Server läuft. */
  last?: Mark; refused?: Mark;
}
export interface MqttView {
  enabled: boolean; port: number; running: boolean; problem?: string;
  /** Adressen, die man am Gerät als Broker einträgt; leer, wenn der Server nur auf dem eigenen Rechner lauscht. */
  addresses: string[];
  denied?: { name: string; address: string; at: number };
  devices: MqttDeviceView[];
}

const DEFAULT_PORT = 1883;
const NAME = /^[a-z0-9_-]{1,32}$/;
const HASH = /^sha256\$[0-9a-f]{64}$/;
const MAX_DEVICES = 50;
const MAX_CONNECTIONS = 50;
const MAX_PACKET = 16 * 1024;
const MAX_SUBSCRIPTIONS = 50;
const MAX_RETAINED = 100;
/** Hierhin gehen verworfene Meldungen: Abonnieren kann das niemand. Ablehnen hieße für Aedes die Verbindung trennen. */
const NOWHERE = "$refused";

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
/** Reicht für Zufallspasswörter; scrypt hielte bei jeder Anmeldung die Zugsteuerung an. */
const hashOf = (password: string | Buffer) => `sha256$${createHash("sha256").update(password).digest("hex")}`;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const owns = (name: string, topic: string) => topic === name || topic.startsWith(`${name}/`);
const remote = (socket: net.Socket) => (socket.remoteAddress ?? "").replace(/^::ffff:/, "");

function parsePort(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) < 1024 || (v as number) > 65535) throw httpError(400, "Port: ganze Zahl von 1024 bis 65535 erwartet");
  return v as number;
}
function parseEnabled(v: unknown): boolean {
  if (typeof v !== "boolean") throw httpError(400, "MQTT: ein oder aus erwartet");
  return v;
}
function parseName(v: unknown): string {
  if (typeof v !== "string" || !NAME.test(v)) throw httpError(400, "Name: 1 bis 32 Zeichen aus a–z, 0–9, _ und - erwartet");
  return v;
}

export class MqttBroker {
  private config: MqttConfig = { enabled: false, port: DEFAULT_PORT, devices: [] };
  private store: JsonFile<MqttConfig>;
  private aedes?: Aedes;
  private server?: net.Server;
  private sockets = new Set<net.Socket>();
  private online = new Map<string, Map<Client, string>>();
  private names = new WeakMap<Client, string>();
  private wills = new WeakMap<Client, string>();
  private seen = new Map<string, { last?: Mark; refused?: Mark }>();
  private retained = new Map<string, Set<string>>();
  private denied?: MqttView["denied"];
  private problem?: string;
  private closed = false;
  /** Ein- und Ausschalten laufen nacheinander. */
  private work: Promise<void>;
  /** Erledigt, sobald der gespeicherte Zustand hergestellt ist; scheitert nie. */
  readonly ready: Promise<void>;

  constructor(private o: { host: string; addresses: () => string[]; file?: string; log?: (text: string, ok: boolean) => void }) {
    this.store = new JsonFile(o.file, { mode: 0o600 });
    const raw = this.store.read();
    if (raw !== undefined) {
      try { this.config = MqttBroker.parse(raw); } catch (e) { console.error("mqtt.json ignoriert:", (e as Error).message); this.store.markDamaged(); }
    }
    this.ready = this.work = this.start();
  }

  /** Prüft den Inhalt von mqtt.json oder den Teil `mqtt` einer Sicherung; wirft beim ersten Fehler. */
  static parse(raw: unknown): MqttConfig {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (!Array.isArray(o.devices)) throw httpError(400, "MQTT-Geräte: Liste erwartet");
    if (o.devices.length > MAX_DEVICES) throw httpError(400, `Höchstens ${MAX_DEVICES} MQTT-Geräte erlaubt`);
    const devices: Device[] = [];
    for (const v of o.devices) {
      const d = (v ?? {}) as Partial<Device>;
      const name = parseName(d.name);
      if (devices.some((x) => x.name === name)) throw httpError(400, `MQTT-Gerät „${name}“ kommt doppelt vor`);
      if (typeof d.hash !== "string" || !HASH.test(d.hash)) throw httpError(400, `MQTT-Gerät „${name}“: Passwort-Hash ungültig`);
      devices.push({ name, hash: d.hash });
    }
    return { enabled: parseEnabled(o.enabled), port: parsePort(o.port), devices };
  }

  view(): MqttView {
    return {
      enabled: this.config.enabled, port: this.config.port, running: !!this.server, addresses: this.o.addresses(),
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.denied ? { denied: this.denied } : {}),
      devices: this.config.devices.map(({ name }) => {
        const address = [...(this.online.get(name)?.values() ?? [])].at(-1);
        return { name, online: address !== undefined, ...(address ? { address } : {}), ...this.seen.get(name) };
      }),
    };
  }

  export(): MqttConfig { return this.config; }

  async configure(patch: { enabled?: unknown; port?: unknown }): Promise<void> {
    const enabled = patch.enabled === undefined ? this.config.enabled : parseEnabled(patch.enabled);
    const port = patch.port === undefined ? this.config.port : parsePort(patch.port);
    // Nach einem Fehlschlag ist auch ein unverändertes „ein“ ein neuer Versuch.
    const changed = enabled !== this.config.enabled || port !== this.config.port || (enabled && !this.server);
    this.save({ ...this.config, enabled, port });
    if (changed) await this.restart();
  }

  /** @returns das Passwort; danach kennt der Server nur noch den Hash. */
  add(v: unknown): { name: string; password: string } {
    const name = parseName(v);
    if (this.config.devices.some((d) => d.name === name)) throw httpError(400, `Ein Gerät „${name}“ gibt es schon`);
    if (this.config.devices.length >= MAX_DEVICES) throw httpError(400, `Höchstens ${MAX_DEVICES} MQTT-Geräte erlaubt`);
    const password = randomBytes(18).toString("base64url");
    this.save({ ...this.config, devices: [...this.config.devices, { name, hash: hashOf(password) }] });
    return { name, password };
  }

  renew(name: string): { name: string; password: string } {
    this.find(name);
    const password = randomBytes(18).toString("base64url");
    this.save({ ...this.config, devices: this.config.devices.map((d) => (d.name === name ? { name, hash: hashOf(password) } : d)) });
    this.kick(name);
    return { name, password };
  }

  remove(name: string): void {
    this.find(name);
    this.save({ ...this.config, devices: this.config.devices.filter((d) => d.name !== name) });
    this.kick(name);
    this.seen.delete(name);
    // Ein späteres Gerät gleichen Namens soll nicht den Stand dieses Geräts vorfinden.
    for (const topic of this.retained.get(name) ?? []) this.aedes?.publish({ cmd: "publish", topic, payload: "", qos: 0, retain: true, dup: false }, () => {});
    this.retained.delete(name);
  }

  async replaceAll(config: MqttConfig): Promise<void> {
    this.save(config);
    this.seen.clear();
    await this.restart();
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.restart();
  }

  private find(name: string): Device {
    const d = this.config.devices.find((x) => x.name === name);
    if (!d) throw httpError(404, "Gerät nicht gefunden");
    return d;
  }

  private save(config: MqttConfig): void {
    this.config = config;
    this.store.write(() => this.config);
  }

  private kick(name: string): void { for (const client of this.online.get(name)?.keys() ?? []) client.conn.destroy(); }

  private restart(): Promise<void> {
    return this.work = this.work.then(async () => { await this.stop(); await this.start(); });
  }

  private async stop(): Promise<void> {
    const { aedes, server } = this;
    this.aedes = this.server = this.problem = this.denied = undefined;
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); for (const s of this.sockets) s.destroy(); });
    if (aedes) await new Promise<void>((resolve) => { aedes.close(() => resolve()); });
    this.online.clear();
    this.retained.clear();
  }

  private async start(): Promise<void> {
    if (!this.config.enabled || this.closed) return;
    const { port } = this.config;
    try {
      const aedes = this.aedes = await this.create();
      const server = net.createServer((socket) => this.accept(aedes, socket));
      server.maxConnections = MAX_CONNECTIONS;
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, this.o.host, resolve); });
      server.on("error", (e) => console.error("MQTT-Broker:", e.message));
      this.server = server;
    } catch (e) {
      this.aedes?.close();
      this.aedes = undefined;
      this.problem = (e as NodeJS.ErrnoException).code === "EADDRINUSE"
        ? `Port ${port} ist schon belegt. Vielleicht läuft auf diesem Rechner schon ein anderer MQTT-Broker.`
        : `Der Broker startet nicht: ${(e as Error).message}`;
      console.error("MQTT-Broker:", (e as Error).message);
      try { this.o.log?.(`MQTT-Broker: ${this.problem}`, false); } catch { /* der Verlauf ist hier zweitrangig */ }
    }
  }

  private accept(aedes: Aedes, socket: net.Socket): void {
    socket.on("error", () => {}); // ein abgerissenes WLAN ist kein Fehler des Servers
    if (!isLocal(remote(socket))) { socket.destroy(); return; }
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.setKeepAlive(true, 30_000); // Geräte ohne MQTT-Keepalive gälten sonst ewig als verbunden
    aedes.handle(socket);
  }

  private async create(): Promise<Aedes> {
    const { Aedes } = await import("aedes");
    const aedes = await Aedes.createBroker({
      connectTimeout: 10_000, maximumPacketSize: MAX_PACKET, maxSubscriptions: MAX_SUBSCRIPTIONS, maxInflightInbound: 50, maxTopicLevels: 20,
      maxClientsIdLength: 200, // gilt nach unserem Vorsatz
      preConnect: (client, packet, done) => {
        // Name und Passwort prüft erst `authenticate`; bis dahin ist noch nichts angelegt.
        const name = packet.username ?? "";
        if (packet.clientId) packet.clientId = `${name}/${packet.clientId}`; // sonst verdrängte ein Gerät ein anderes mit gleicher Kennung
        // Nichts nachliefern: Ein Schaltbefehl von vorhin ist schlimmer als keiner. Und nichts häuft sich an.
        packet.clean = true;
        if (packet.properties) packet.properties.sessionExpiryInterval = 0;
        if (packet.will && !owns(name, packet.will.topic)) { this.wills.set(client, packet.will.topic); packet.will = undefined; }
        done(null, true);
      },
      authenticate: (client, username, password, done) => {
        const device = this.config.devices.find((d) => d.name === username);
        const ok = !!device && !!password && same(hashOf(password), device.hash);
        if (ok) {
          this.names.set(client, device.name);
          // Schon hier und nicht erst bei „clientReady“: Sonst entginge ein Gerät dem Trennen, das sich gerade anmeldet.
          const list = this.online.get(device.name) ?? new Map<Client, string>();
          this.online.set(device.name, list.set(client, remote(client.conn as net.Socket)));
          client.conn.once("close", () => list.delete(client));
          const will = this.wills.get(client);
          if (will !== undefined) this.mark(device.name, "refused", will);
        } else this.denied = { name: String(username ?? "").slice(0, 40), address: remote(client.conn as net.Socket), at: Date.now() };
        done(null, ok);
      },
      authorizePublish: (client, packet, done) => {
        const name = client && this.names.get(client);
        if (name && !this.accepts(name, packet.topic, packet.retain, packet.payload.length > 0)) {
          this.mark(name, "refused", packet.topic);
          Object.assign(packet, { topic: NOWHERE, payload: Buffer.alloc(0), retain: false });
        } else if (name) this.mark(name, "last", packet.topic);
        done(null);
      },
      authorizeSubscribe: (client, sub, done) => {
        const name = this.names.get(client);
        if (name && owns(name, sub.topic)) { done(null, sub); return; }
        if (name) this.mark(name, "refused", sub.topic);
        done(null, null);
      },
    });
    return aedes;
  }

  /** Gemerkte Themen zählen mit: Sie bleiben im Speicher, bis das Gerät sie löscht. */
  private accepts(name: string, topic: string, retain: boolean, content: boolean): boolean {
    if (!owns(name, topic)) return false;
    if (!retain) return true;
    const topics = this.retained.get(name) ?? new Set<string>();
    if (!content) { topics.delete(topic); return true; }
    if (!topics.has(topic) && topics.size >= MAX_RETAINED) return false;
    this.retained.set(name, topics.add(topic));
    return true;
  }

  private mark(name: string, what: "last" | "refused", topic: string): void {
    this.seen.set(name, { ...this.seen.get(name), [what]: { topic: topic.slice(0, 200), at: Date.now() } });
  }
}

export function registerMqttRoutes(app: FastifyInstance, broker: MqttBroker) {
  app.get("/api/mqtt", async () => broker.view());
  app.put<{ Body: { enabled?: unknown; port?: unknown } | undefined }>("/api/mqtt", async (req) => { await broker.configure(req.body ?? {}); return broker.view(); });
  // Die Antwort trägt das Passwort: nirgends zwischenspeichern.
  app.post<{ Body: { name?: unknown } | undefined }>("/api/mqtt/devices", async (req, reply) => { reply.header("cache-control", "no-store"); return broker.add(req.body?.name); });
  app.post<{ Params: { name: string } }>("/api/mqtt/devices/:name/password", async (req, reply) => { reply.header("cache-control", "no-store"); return broker.renew(req.params.name); });
  app.delete<{ Params: { name: string } }>("/api/mqtt/devices/:name", async (req) => { broker.remove(req.params.name); return { ok: true }; });
}
