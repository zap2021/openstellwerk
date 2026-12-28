import { timingSafeEqual } from "node:crypto";
import net from "node:net";
import { parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";
import { Aedes, type Client } from "aedes";
import { hashOf, isOffline, MAX_PER_SECOND, mayRead, mayRetain, maySubscribe, mayWrite, plainAddress, ROOT, topicsOf, type Account, type Denied, type FromWorker, type Mark, type ToWorker, type WorkerSetup } from "./mqtt-access.js";
import { isLocal } from "./wled.js";

/*
 * Der MQTT-Broker selbst, in einem eigenen Worker: Weder Last noch Absturz hier berühren die Zugsteuerung.
 * Die Speichergrenze des Workers zählt Puffer nicht mit. Alles, was ein Gerät anhäufen könnte, hat deshalb eine eigene Grenze.
 */

const MAX_DEVICE_CONNECTIONS = 50;
/** Darüber hinaus frei gehalten, damit der Server selbst immer hereinkommt. */
const SPARE_CONNECTIONS = 10;
const MAX_PACKET = 256 * 1024;
/** Nutzdaten, ohne Thema; so zählt auch mqtt-link.ts. */
const MAX_DEVICE_PAYLOAD = 64 * 1024;
const MAX_SUBSCRIPTIONS = 50;
const REPORT_MS = 500;
/** Hierhin gehen verworfene Meldungen: Abonnieren kann das niemand. Ablehnen hieße für Aedes die Verbindung trennen. */
const NOWHERE = "$refused";

/** Der interne Zugang des Servers hat keine Art. */
type Login = Pick<Account, "name"> & Partial<Account>;

const port = parentPort!;
const setup = workerData as WorkerSetup;
const post = (m: FromWorker) => port.postMessage(m);
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const remote = (socket: net.Socket) => plainAddress(socket.remoteAddress);

let accounts = new Map(setup.accounts.map((a) => [a.name, a]));
const logins = new WeakMap<Client, Login>();
const online = new Map<string, Map<Client, { address: string; since: number }>>();
const seen = new Map<string, { last?: Mark; refused?: Mark }>();
/** Was ein Zugang gerade noch senden darf, je Thema. */
const budgets = new Map<string, Map<string, { left: number; at: number }>>();
/** Zugänge, deren letzter weitergegebener Status eine Abmeldung war. */
const signedOff = new Set<string>();
const sockets = new Set<net.Socket>();
let denied: Denied | undefined;
let received = 0;
let timer: NodeJS.Timeout | undefined;

/** Meldet den Stand dem Hauptprozess, gebündelt. */
function changed(): void {
  timer ??= setTimeout(() => {
    timer = undefined;
    const names = new Set([...online.keys(), ...seen.keys()]);
    post({ type: "seen", received, denied, devices: [...names].map((name) => ({ name, ...[...(online.get(name)?.values() ?? [])].at(-1), ...seen.get(name) })) });
  }, REPORT_MS);
}
function mark(name: string, what: "last" | "refused", topic: string, why?: "tooBig" | "tooFast"): void {
  seen.set(name, { ...seen.get(name), [what]: { topic: topic.slice(0, 200), at: Date.now(), ...(why ? { [why]: true } : {}) } });
  changed();
}

/** Füllt sich laufend auf, bis höchstens zur Menge einer Sekunde. */
function withinBudget(name: string, topic: string): boolean {
  const now = performance.now(), budget = budgets.get(name) ?? new Map<string, { left: number; at: number }>();
  const { left, at } = budget.get(topic) ?? { left: MAX_PER_SECOND, at: now };
  const have = Math.min(MAX_PER_SECOND, left + ((now - at) / 1000) * MAX_PER_SECOND);
  const ok = have >= 1;
  budgets.set(name, budget.set(topic, { left: ok ? have - 1 : have, at: now }));
  return ok;
}

function receive(m: ToWorker): void {
  received++;
  if (m.type === "kick") kick(m.name);
  else {
    const before = accounts;
    accounts = new Map(m.list.map((a) => [a.name, a]));
    for (const a of before.values()) if (!accounts.has(a.name)) drop(a);
  }
  changed();
}
function kick(name: string): void { for (const client of online.get(name)?.keys() ?? []) client.conn.destroy(); }
/** Der Zugang ist gelöscht: Ein späterer gleichen Namens soll nichts von ihm vorfinden. */
function drop({ name, kind }: Account): void {
  for (const client of online.get(name)?.keys() ?? []) logins.delete(client); // auch sein letzter Wille gilt nicht mehr
  kick(name);
  online.delete(name);
  seen.delete(name);
  budgets.delete(name);
  signedOff.delete(name);
  for (const topic of topicsOf(kind, name)) forget(topic);
}
const forget = (topic: string) => aedes.publish({ cmd: "publish", topic, payload: "", qos: 0, retain: true, dup: false }, () => {});

const aedes = await Aedes.createBroker({
  connectTimeout: 10_000, drainTimeout: 10_000, maximumPacketSize: MAX_PACKET, maxSubscriptions: MAX_SUBSCRIPTIONS, maxInflightInbound: 10, maxTopicLevels: 20,
  maxClientsIdLength: 200, // gilt nach unserem Vorsatz, nur bei MQTT 3.1
  preConnect: (_client, packet, done) => {
    // Name und Passwort prüft erst `authenticate`; bis dahin ist noch nichts angelegt.
    if (packet.clientId) packet.clientId = `${packet.username ?? ""}/${packet.clientId}`; // sonst verdrängte ein Gerät ein anderes mit gleicher Kennung
    // Nichts nachliefern: Ein Befehl von vorhin ist schlimmer als keiner. Und nichts häuft sich an.
    packet.clean = true;
    if (packet.properties) packet.properties.sessionExpiryInterval = 0;
    done(null, true);
  },
  authenticate: (client, username = "", password, done) => {
    // Eine Änderung der Zugänge kann noch im Briefkasten liegen; sie gilt schon für diese Anmeldung.
    for (let m; (m = receiveMessageOnPort(port)); ) receive(m.message as ToWorker);
    const socket = client.conn as net.Socket, address = remote(socket);
    const server = username === setup.server.name;
    const account = server ? setup.server : accounts.get(username);
    const known = !!account && !!password && same(hashOf(password), account.hash) && (!server || address === "127.0.0.1");
    if (!known) { denied = { name: username.slice(0, 40), address, at: Date.now() }; changed(); }
    const connections = [...online.values()].reduce((n, list) => n + list.size, 0);
    if (!known || socket.destroyed || (!server && connections >= MAX_DEVICE_CONNECTIONS)) { done(null, false); return; }
    logins.set(client, account);
    if (!server) {
      // Schon hier und nicht erst bei „clientReady“: Sonst entginge ein Gerät dem Trennen, das sich gerade anmeldet.
      const list = online.get(username) ?? new Map<Client, { address: string; since: number }>();
      online.set(username, list.set(client, { address, since: Date.now() }));
      socket.once("close", () => { list.delete(client); changed(); });
      changed();
    }
    done(null, true);
  },
  // Gilt auch für den letzten Willen. Ohne Anmeldung (gelöschter Zugang) ist nichts mehr erlaubt.
  authorizePublish: (client, packet, done) => {
    const login = client ? logins.get(client) : undefined;
    let ok = !!login && packet.topic.startsWith(ROOT);
    if (login?.kind) {
      const { name } = login, tooBig = packet.payload.length > MAX_DEVICE_PAYLOAD;
      const allowed = !tooBig && mayWrite(login.kind, name, packet.topic);
      // Eine Abmeldung geht immer durch, ihre Wiederholung nur im Rahmen der Grenze.
      const off = allowed && isOffline(packet.topic, packet.payload);
      ok = allowed && ((off && !signedOff.has(name)) || withinBudget(name, packet.topic));
      if (off) signedOff.add(name);
      else if (ok && packet.topic.endsWith("/status")) signedOff.delete(name);
      mark(name, ok ? "last" : "refused", packet.topic, tooBig ? "tooBig" : allowed ? (ok ? undefined : "tooFast") : undefined);
      if (!mayRetain(packet.topic)) packet.retain = false;
    }
    if (!ok) Object.assign(packet, { topic: NOWHERE, payload: Buffer.alloc(0), retain: false });
    done(null);
  },
  authorizeSubscribe: (client, sub, done) => {
    const login = logins.get(client);
    const ok = login?.kind ? maySubscribe(login.kind, login.name, sub.topic) : !!login && sub.topic.startsWith(ROOT);
    if (!ok && login?.kind) mark(login.name, "refused", sub.topic);
    done(null, ok ? sub : null);
  },
  authorizeForward: (client, packet) => {
    const login = logins.get(client);
    return login && (!login.kind || mayRead(login.kind, login.name, packet.topic)) ? packet : null;
  },
});
aedes.on("clientError", (client, error) => {
  const login = logins.get(client);
  if (login?.kind && "maximumPacketSize" in error) mark(login.name, "refused", "", "tooBig");
});
// War die Meldung beim Löschen des Zugangs schon unterwegs, bliebe sie sonst liegen.
aedes.on("publish", (packet, client) => { if (client && packet.retain && !logins.has(client)) forget(packet.topic); });

function accept(socket: net.Socket): void {
  socket.on("error", () => {}); // ein abgerissenes WLAN ist kein Fehler des Servers
  const address = remote(socket);
  if (!isLocal(address) || (address !== "127.0.0.1" && sockets.size >= MAX_DEVICE_CONNECTIONS)) { socket.destroy(); return; }
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
  socket.setKeepAlive(true, 30_000); // Geräte ohne MQTT-Keepalive gälten sonst ewig als verbunden
  // Muss vor dem Leser von Aedes stehen: Wer sich nicht angemeldet hat, darf hier keinen Speicher füllen.
  const guard = () => {
    if (logins.has(client)) socket.off("readable", guard);
    else if (socket.bytesRead > MAX_DEVICE_PAYLOAD) socket.destroy();
  };
  socket.on("readable", guard);
  const client = aedes.handle(socket);
}

port.on("message", receive);
const server = net.createServer(accept);
server.maxConnections = MAX_DEVICE_CONNECTIONS + SPARE_CONNECTIONS;
server.on("error", (e: NodeJS.ErrnoException) => {
  if (server.listening) throw e; // beendet den Worker, der Hauptprozess startet ihn neu
  post({ type: "failed", code: e.code ?? e.message });
});
server.listen(setup.port, setup.host, () => post({ type: "listening" }));
