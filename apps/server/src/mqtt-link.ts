import { randomBytes } from "node:crypto";
import type { MqttClient } from "mqtt";
import { isOffline, ROOT } from "./mqtt-access.js";
import type { ExternalView, MqttBroker } from "./mqtt-broker.js";

/*
 * Der Server als MQTT-Client: am eigenen Broker oder an einem fremden (OPENSTELLWERK_MQTT_URL).
 * Hier darf nichts werfen und nichts warten lassen: Fällt MQTT aus, fährt die Anlage weiter.
 * Das Paket `mqtt` wird erst geladen, wenn es eine Verbindung aufzubauen gibt.
 */

type Own = Pick<MqttBroker, "endpoint" | "onUp" | "restartHung">;
interface Foreign { url: string; username?: string; password?: string }
interface Address { protocol: "mqtt" | "mqtts"; host: string; port: number }
interface Login { username?: string; password?: string }

const TOPICS = { [`${ROOT}vision/+/status`]: { qos: 1 as const }, [`${ROOT}vision/+/report`]: { qos: 0 as const } };
/** Der eigene Broker begrenzt schon die Geräte, ein fremder nicht. */
const MAX_PAYLOAD = 64 * 1024;
const MAX_PER_SECOND = 50;
/** Mit Abstand unter den 256 kB, ab denen der eigene Broker trennt; eine solche Nachricht käme nach jeder Anmeldung wieder. */
const MAX_OWN_PAYLOAD = 200 * 1024;
const RETRY_MS = [1000, 2000, 4000, 5000];
/** Erst wenn sie so lange hält, gilt eine Verbindung als gelungen: Mancher Broker nimmt an und trennt gleich wieder. */
const STABLE_MS = 5000;
/** Ein hängender Broker fällt nach dem Anderthalbfachen auf. */
const KEEPALIVE_S = 10;
const CONNECT_MS = 10_000;
/** Kürzere Ausfälle eines fremden Brokers stehen nicht im Verlauf. */
const DOWN_MS = 30_000;
const CLOSE_MS = 500;

const safely = (run: () => void) => { try { run(); } catch (e) { console.error("MQTT:", e); } };

/** `shown` enthält nie Zugangsdaten. Pfad und Anhang werden abgelehnt: Dort landen Teile eines Passworts mit Sonderzeichen. */
function parseUrl({ url, username, password }: Foreign): { shown: string; address?: Address; problem?: string } {
  let u: URL | undefined;
  try { u = new URL(url); } catch { /* unten */ }
  if (!u || !/^mqtts?:$/.test(u.protocol) || !u.hostname || !/^\/?$/.test(u.pathname) || u.search || u.hash) {
    return { shown: "", problem: "OPENSTELLWERK_MQTT_URL ist keine gültige Adresse. Sie sieht so aus: mqtt://192.168.1.5:1883 oder mqtts://192.168.1.5:8883" };
  }
  const shown = `${u.protocol}//${u.host}`;
  if (u.username || u.password) return { shown, problem: "Name und Passwort gehören nicht in OPENSTELLWERK_MQTT_URL, sondern in OPENSTELLWERK_MQTT_USER und OPENSTELLWERK_MQTT_PASSWORD" };
  if (password && !username) return { shown, problem: "Zum Passwort fehlt der Name (OPENSTELLWERK_MQTT_USER)" };
  const protocol = u.protocol === "mqtts:" ? "mqtts" : "mqtt";
  return { shown, address: { protocol, host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port) || (protocol === "mqtts" ? 8883 : 1883) } };
}

const silent = (e: Error) => /^(connack|keepalive) timeout$/i.test(e.message);
function explain(e: Error & { code?: unknown }): string {
  if (silent(e)) return "Der Broker antwortet nicht";
  const code = String(e.code ?? "");
  if (/^(4|5|134|135)$/.test(code)) return "Der Broker lehnt Name oder Passwort ab";
  if (/^(ECONN|EHOST|ENET|ENOTFOUND|EAI_|ETIMEDOUT)/.test(code)) return "Der Broker ist nicht erreichbar";
  if (/CERT|SELF_SIGNED|UNABLE_TO/.test(code)) return `Das Zertifikat des Brokers wird nicht anerkannt (${code})`;
  return `Keine Verbindung zum Broker${code ? ` (${code})` : ""}`;
}

export class MqttLink {
  connected = false;
  private client?: MqttClient;
  private own?: Own;
  private foreign?: { shown: string; address?: Address; login: Login };
  private problem?: string;
  /** Zählt die Anläufe: Nach dem Laden des Pakets gilt nur noch der letzte. */
  private turn = 0;
  private failures = 0;
  private closed = false;
  private retryTimer?: NodeJS.Timeout;
  private stableTimer?: NodeJS.Timeout;
  /** Seit wann keine Verbindung mehr gehalten hat. */
  private downSince?: number = performance.now();
  private downLogged = false;
  private tooBig = new Set<string>();
  /** `signedOff`: Themen, deren letzte Meldung in dieser Sekunde eine Abmeldung war; `dropped`: aus denen etwas verworfen wurde. */
  private counted = { since: 0, topics: new Map<string, number>(), signedOff: new Set<string>(), dropped: new Set<string>() };
  private messageListeners: ((topic: string, payload: Buffer, retained: boolean) => void)[] = [];
  private changeListeners: ((connected: boolean) => void)[] = [];
  private dropListeners: ((topic: string) => void)[] = [];

  /** Die Zeiten nur für Tests. */
  constructor(target: Own | Foreign, private o: { log?: (text: string, ok: boolean) => void; retryMs?: number[]; stableMs?: number; keepaliveS?: number; connectMs?: number; downMs?: number } = {}) {
    if ("url" in target) {
      const { shown, address, problem } = parseUrl(target);
      this.foreign = { shown, address, login: { username: target.username, password: target.password } };
      this.problem = problem;
      if (problem) { this.log(problem, false); return; }
    } else {
      this.own = target;
      // Ein neuer Start hat ein neues Passwort: Die alte Verbindung ist hinfällig, auch wenn sie es noch nicht weiß.
      target.onUp(() => { this.drop(); this.failures = 0; void this.open(); });
    }
    void this.open();
  }

  /** Für die Seite; nur bei fremdem Broker. */
  external(): ExternalView | undefined {
    return this.foreign && { url: this.foreign.shown, connected: this.connected, ...(this.problem ? { problem: this.problem } : {}) };
  }

  /** Ohne Verbindung geht die Nachricht verloren: Ein Befehl von vorhin ist schlimmer als keiner. */
  publish(topic: string, value: object, o: { retain?: boolean; qos?: 0 | 1 } = {}): void {
    if (!this.connected) return;
    safely(() => {
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) <= MAX_OWN_PAYLOAD) { this.client!.publish(topic, text, { retain: o.retain ?? false, qos: o.qos ?? 0 }, () => {}); return; }
      if (this.tooBig.has(topic)) return;
      this.tooBig.add(topic);
      this.log(`Nachricht an „${topic}“ verworfen, sie ist größer als 200 kB`, false);
    });
  }
  onMessage(cb: (topic: string, payload: Buffer, retained: boolean) => void): void { this.messageListeners.push(cb); }
  /** Unter diesem Thema wurde hier etwas verworfen, gemeldet einmal je Sekunde: Wer davon abhängt, weiß jetzt nichts mehr. */
  onDropped(cb: (topic: string) => void): void { this.dropListeners.push(cb); }
  /** Meldet nur Wechsel; den Stand davor nennt `connected`. */
  onChange(cb: (connected: boolean) => void): void { this.changeListeners.push(cb); }

  /** Dauert höchstens eine halbe Sekunde, auch wenn die Gegenstelle hängt. Zuhörer erfahren davon nichts mehr. */
  async close(): Promise<void> {
    this.closed = true;
    this.changeListeners = [];
    this.messageListeners = [];
    this.dropListeners = [];
    const { client } = this;
    const ended = client && new Promise<void>((resolve) => { client.once("close", () => resolve()); setTimeout(resolve, CLOSE_MS).unref(); });
    this.drop();
    await ended;
  }

  private async open(): Promise<void> {
    if (this.closed) return;
    const turn = ++this.turn, access = this.own?.endpoint();
    if (this.own && !access) return; // weiter bei `onUp`
    const address: Address = access ? { protocol: "mqtt", host: "127.0.0.1", port: access.port } : this.foreign!.address!;
    const { username, password } = access ?? this.foreign!.login;
    let client: MqttClient;
    try {
      const { default: mqtt } = await import("mqtt");
      if (turn !== this.turn) return;
      client = this.client = mqtt.connect({
        ...address, username, password, clientId: `openstellwerk_${randomBytes(4).toString("hex")}`, clean: true,
        reconnectPeriod: 0, // jeder Anlauf ist ein neuer Client, damit nichts Altes nachgeliefert wird
        queueQoSZero: false, keepalive: this.o.keepaliveS ?? KEEPALIVE_S, connectTimeout: this.o.connectMs ?? CONNECT_MS,
      });
    } catch (e) {
      console.error("MQTT:", e);
      if (turn === this.turn) this.failed("Die Verbindung lässt sich nicht aufbauen");
      return;
    }
    const current = () => client === this.client;
    client.on("connect", () => {
      if (!current()) return;
      this.problem = undefined;
      this.connected = true;
      this.stableTimer = setTimeout(() => {
        this.failures = 0;
        this.downSince = undefined;
        if (this.downLogged) this.log("Verbindung zum Broker steht wieder", true);
        this.downLogged = false;
      }, this.o.stableMs ?? STABLE_MS).unref();
      safely(() => client.subscribe(TOPICS, (e) => { if (e && current() && this.connected) this.problem = "Der Broker erlaubt diesem Zugang nicht, alle nötigen Themen zu lesen"; }));
      this.changed();
    });
    client.on("message", (topic, payload, packet) => { if (current()) this.receive(topic, payload, packet.retain); });
    client.on("error", (e) => {
      if (!current()) return;
      this.failed(explain(e));
      if (access && silent(e)) safely(() => this.own!.restartHung(access.password));
    });
    client.on("close", () => { if (current()) this.failed("Der Broker hat die Verbindung beendet"); });
  }

  private receive(topic: string, payload: Buffer, retained: boolean): void {
    const now = performance.now();
    if (now - this.counted.since >= 1000) this.counted = { since: now, topics: new Map(), signedOff: new Set(), dropped: new Set() };
    const { topics, signedOff, dropped } = this.counted, tooBig = payload.length > MAX_PAYLOAD;
    // Eine Abmeldung zählt nicht mit und kommt immer durch, ihre Wiederholung nur im Rahmen der Grenze.
    const off = !tooBig && isOffline(topic, payload);
    if (!off || signedOff.has(topic)) {
      const count = (topics.get(topic) ?? 0) + 1;
      topics.set(topic, count);
      if (tooBig || count > MAX_PER_SECOND) {
        if (!dropped.has(topic)) for (const cb of this.dropListeners) safely(() => cb(topic));
        dropped.add(topic);
        return;
      }
    }
    if (off) signedOff.add(topic); else signedOff.delete(topic);
    for (const cb of this.messageListeners) safely(() => cb(topic, payload, retained));
  }

  /** Verbindung verloren oder nicht zustande gekommen: später noch einmal. */
  private failed(problem: string): void {
    this.problem = problem;
    const wait = this.o.retryMs ?? RETRY_MS;
    this.drop();
    const now = performance.now();
    this.downSince ??= now;
    // Der eigene Broker meldet seine Ausfälle selbst.
    if (this.foreign && !this.downLogged && now - this.downSince >= (this.o.downMs ?? DOWN_MS)) { this.downLogged = true; this.log(problem, false); }
    this.retryTimer = setTimeout(() => { void this.open(); }, wait[Math.min(this.failures++, wait.length - 1)]).unref();
  }

  /** Vergisst die Verbindung, ohne eine neue zu planen. */
  private drop(): void {
    const { client, connected } = this;
    clearTimeout(this.retryTimer);
    clearTimeout(this.stableTimer);
    this.turn++;
    this.client = undefined;
    this.connected = false;
    if (client) safely(() => client.end(true));
    if (connected) this.changed();
  }

  private changed(): void { const { connected } = this; for (const cb of this.changeListeners) safely(() => cb(connected)); }

  private log(text: string, ok: boolean): void {
    if (!ok) console.error("MQTT:", text);
    safely(() => this.o.log?.(`MQTT: ${text}`, ok));
  }
}
