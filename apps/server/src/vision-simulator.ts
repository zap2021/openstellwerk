import { randomBytes } from "node:crypto";
import path from "node:path";
import { emitKeypressEvents } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import mqtt, { type MqttClient } from "mqtt";

/*
 * Kamera-Software im Kleinen für Tests und Entwicklung (`npm run dev:vision`): hält sich an die Nachrichten der echten,
 * nur steht hier fest, was sie „sieht“. Der Zustand gehört zum Erstellen des Reports, auch `revision` und `uptimeMs`:
 * Daran erkennt der Server, wie alt ein Report ist.
 */

type State = "occupied" | "free" | "unknown";
interface Config { revision: number; zones: { id: string; name: string; cameraId: string; mode: string; polygon: [number, number][] }[]; locos: { address: number; name?: string }[]; reportMs: number }
interface Options {
  url: string; username: string; password: string;
  /** Kameras, die es hier gibt; ohne Angabe alle, zu denen es Zonen gibt. */
  cameras?: string[];
  reconnectMs?: number;
}

export class VisionSimulator {
  config?: Config;
  /** Empfangen, in der Reihenfolge der Ankunft. */
  readonly drives: { address: number; speed: number; forward: boolean }[][] = [];
  readonly assigned: { address: number; zones: string[] }[] = [];
  readonly errors: { code: string; message: string; seq?: number }[] = [];
  /** true: bleibt verbunden, meldet aber nichts mehr. */
  hang = false;
  /** So lange liegt jeder fertige Report, bevor er hinausgeht. */
  lateMs = 0;
  /** Zum Mitlesen im Programm. */
  onEvent: (text: string) => void = () => {};
  private readonly session = randomBytes(4).toString("hex");
  private seq = 0;
  private readonly states = new Map<string, { state: State; loco?: number }>();
  private readonly base: string;
  private readonly client: MqttClient;
  private timer?: NodeJS.Timeout;

  constructor(private o: Options) {
    this.base = `openstellwerk/vision/${o.username}/`;
    this.client = mqtt.connect(o.url, {
      username: o.username, password: o.password, reconnectPeriod: o.reconnectMs ?? 2000, resubscribe: false, queueQoSZero: false,
      will: { topic: `${this.base}status`, payload: Buffer.from(JSON.stringify(this.status(false))), qos: 1, retain: true },
    });
    this.client.on("connect", () => {
      this.onEvent("verbunden");
      this.client.subscribe(`${this.base}#`, { qos: 1 }, () => {});
      this.sendStatus();
    });
    this.client.on("message", (topic, payload) => this.receive(topic.slice(this.base.length), payload.toString()));
    this.client.on("error", (e) => this.onEvent(`Fehler: ${e.message || (e as NodeJS.ErrnoException).code}`));
    this.client.on("close", () => this.onEvent("getrennt"));
  }

  /** Was in der Zone zu sehen ist; ohne Angabe ist sie frei. */
  set(zone: string, state: State, loco?: number): void { this.states.set(zone, { state, loco }); }
  get(zone: string): State { return this.states.get(zone)?.state ?? "free"; }

  /** Ordentlich abmelden. */
  async close(): Promise<void> {
    clearInterval(this.timer);
    if (this.client.connected) await this.client.publishAsync(`${this.base}status`, JSON.stringify(this.status(false)), { qos: 1, retain: true }).catch(() => {});
    await this.client.endAsync(true).catch(() => {});
  }
  /** Strom weg: Der Broker verschickt den letzten Willen. */
  kill(): void {
    clearInterval(this.timer);
    this.client.options.reconnectPeriod = 0;
    this.client.stream.destroy();
  }

  private get cameras(): string[] { return this.o.cameras ?? [...new Set(this.config?.zones.map((z) => z.cameraId))]; }
  private status(online: boolean) { return { type: "status", online, version: 1, software: "vision-simulator", session: this.session, cameras: this.cameras }; }
  private sendStatus(): void { this.client.publish(`${this.base}status`, JSON.stringify(this.status(true)), { qos: 1, retain: true }, () => {}); }

  private receive(what: string, text: string): void {
    if (!text || what === "status" || what === "report") return;
    const m = JSON.parse(text);
    if (what === "config") {
      const before = this.cameras.join();
      this.config = m;
      if (this.cameras.join() !== before) this.sendStatus();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.report(), m.reportMs);
      this.report();
      this.onEvent(`config ${m.revision}: ${m.zones.length} Zonen, ${m.locos.length} Loks`);
      return;
    }
    if (what === "drive") this.drives.push(m.locos);
    else if (what === "assign") this.assigned.push(m);
    else if (what === "error") {
      this.errors.push(m);
      if (m.code === "bad_message") this.sendStatus(); // etwa nach einem verspäteten letzten Willen: neu anmelden
    }
    this.onEvent(`${what}: ${text}`);
  }

  private report(): void {
    if (!this.config || this.hang) return;
    const cameras = this.cameras;
    const text = JSON.stringify({
      type: "report", session: this.session, seq: ++this.seq, uptimeMs: Math.round(performance.now()), revision: this.config.revision,
      cameras: cameras.map((id) => ({ id, ok: true, ageMs: 100 })),
      zones: this.config.zones.filter((z) => cameras.includes(z.cameraId)).map(({ id }) => {
        const loco = this.states.get(id)?.loco;
        return { id, state: this.get(id), confidence: 0.97, basis: "seen", locos: loco === undefined ? [] : [{ address: loco, direction: "forward", confidence: 0.95 }] };
      }),
    });
    const send = () => { if (this.client.connected) this.client.publish(`${this.base}report`, text, { qos: 0 }, () => {}); };
    if (this.lateMs) setTimeout(send, this.lateMs).unref();
    else send();
  }
}

/** `gleis1=occupied:23` */
export function parseZoneState(text: string): { zone: string; state: State; loco?: number } {
  const [, zone, state, loco] = /^([\w-]+)=(occupied|free|unknown)(?::(\d+))?$/.exec(text) ?? [];
  if (!zone) throw new Error(`--zone ${text}: erwartet wird z. B. gleis1=occupied:23, gleis1=free oder gleis1=unknown`);
  return { zone, state: state as State, ...(loco && { loco: Number(loco) }) };
}

const HELP = `Aufruf: npm run dev:vision -- --user decke [--password …] [--url mqtt://127.0.0.1:1883]
  --zone gleis1=occupied:23   Zustand zu Beginn, mehrfach möglich (occupied, free, unknown; Lokadresse nach dem Doppelpunkt)
  --camera a1b2c3d4           nur diese Kamera, mehrfach möglich; sonst alle mit Zonen
  --hang                      verbunden bleiben, aber nichts melden
  --late 5000                 jeden Report so viele Millisekunden zu spät senden
Das Passwort besser über die Umgebungsvariable VISION_PASSWORD angeben, sonst steht es in der Prozessliste.
Tasten: 1 bis 9 schaltet die Zone weiter (frei, belegt, unbekannt), h schweigt, l verspätet, q beendet.`;

function main(): void {
  const list = { type: "string", multiple: true } as const;
  let o;
  try {
    o = parseArgs({ options: { user: { type: "string" }, password: { type: "string" }, url: { type: "string", default: "mqtt://127.0.0.1:1883" }, zone: list, camera: list, hang: { type: "boolean" }, late: { type: "string" }, help: { type: "boolean" } } }).values;
    if (o.late !== undefined && !/^\d+$/.test(o.late)) throw new Error("--late: Millisekunden erwartet");
    o.zone?.forEach(parseZoneState);
  } catch (e) { console.error(`${(e as Error).message}\n\n${HELP}`); process.exit(2); }
  const password = o.password ?? process.env.VISION_PASSWORD;
  if (o.help || !o.user || !password) { console.log(HELP); process.exit(o.help ? 0 : 2); }

  const sim = new VisionSimulator({ url: o.url, username: o.user, password, cameras: o.camera });
  sim.onEvent = (text) => console.log(`[vision] ${text}`);
  const late = Number(o.late ?? 0);
  sim.lateMs = late;
  sim.hang = !!o.hang;
  const locos = new Map<string, number>();
  for (const z of o.zone?.map(parseZoneState) ?? []) { sim.set(z.zone, z.state, z.loco); if (z.loco) locos.set(z.zone, z.loco); }
  const quit = () => { void sim.close().then(() => process.exit(0)); };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  if (!process.stdin.isTTY) return;
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.on("keypress", (key: string | undefined, k: { name?: string; ctrl?: boolean }) => {
    if (key === "q" || (k.ctrl && k.name === "c")) return quit();
    if (key === "h") { sim.hang = !sim.hang; console.log(`[vision] ${sim.hang ? "schweigt" : "meldet"}`); }
    if (key === "l") { sim.lateMs = sim.lateMs ? 0 : late || 5000; console.log(`[vision] Verspätung ${sim.lateMs} ms`); }
    const zone = /^[1-9]$/.test(key ?? "") ? sim.config?.zones[Number(key) - 1] : undefined;
    if (!zone) return;
    const next = ({ free: "occupied", occupied: "unknown", unknown: "free" } as const)[sim.get(zone.id)];
    sim.set(zone.id, next, next === "occupied" ? locos.get(zone.id) : undefined);
    console.log(`[vision] ${zone.name}: ${{ free: "frei", occupied: "belegt", unknown: "unbekannt" }[next]}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
