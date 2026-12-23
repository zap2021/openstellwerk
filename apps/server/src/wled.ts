import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { Output } from "@openstellwerk/scenery";

/*
 * Licht über WLED auf einem ESP. Je Gerät läuft höchstens eine Schleife: Info und Zustand lesen, bei Bedarf einrichten,
 * dann die Farben senden. Änderungen währenddessen setzen nur das Merkmal „noch einmal“, so kommt immer der letzte Stand
 * an, ohne dass sich Anfragen stauen. Das Gerät bleibt an, „aus“ heißt Schwarz: Ausschalten beendet in WLED die Einzelsteuerung.
 */

/** `pending`: Das Gerät ist erreichbar, hat diesen Schaltzustand aber noch nicht bestätigt. */
export type LightStatus = "none" | "ok" | "pending" | "offline" | "conflict" | "error";
/** `rgb` enthält die Helligkeit schon, aus = 0,0,0. */
export interface LightTarget { lightId: string; output: Output; on: boolean; rgb: [number, number, number] }
export interface LightDriver {
  /** Immer alle Ziele des Treibers; gesendet werden nur Unterschiede. Kehrt sofort zurück. */
  apply(targets: LightTarget[]): void;
  status(t: LightTarget): { status: LightStatus; message?: string };
  close(): void;
}
export interface Device { id: string; name: string; kind: "wled"; host: string }
export interface DeviceView { id: string; name: string; online: boolean; message?: string; ledCount?: number; version?: string }

interface Info { name: string; version: string; ledCount: number; mac: string }
interface WledState { on?: boolean; bri?: number; seg?: { id?: number; start?: number; stop?: number; on?: boolean; bri?: number; frz?: boolean }[] }

const MAX_REPLY = 64 * 1024;
const MAX_COLORS = 256;
const RETRY_MS = 1000;
const IDENTIFY_MS = 3000;
const BLACK = "000000";
const WHITE = "FFFFFF";
const NOT_WLED = "Dort antwortet kein WLED";
const UNREACHABLE = "nicht erreichbar";

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const hex = (rgb: number[]) => rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase();

/** Es hat etwas geantwortet, aber nicht wie erwartet. */
class BadReply extends Error {}

/** Heimnetz, dieser Rechner (Simulator), Tailscale: Nur dort fragt der Server an, sonst ließe er sich als Bote ins Internet benutzen. */
const LOCAL = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10], ["127.0.0.0", 8]] as const) LOCAL.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["fc00::", 7], ["fe80::", 10], ["::1", 128]] as const) LOCAL.addSubnet(net, bits, "ipv6");
const OUTSIDE = "Diese Adresse liegt nicht im Heimnetz";
export const isLocal = (ip: string) => { const v = isIP(ip); return v !== 0 && LOCAL.check(ip, v === 6 ? "ipv6" : "ipv4"); };

/** Löst den Namen selbst auf und fragt genau die geprüfte Adresse an: Ein zweites Auflösen könnte anders ausgehen. */
async function localAddress(host: string): Promise<string> {
  const [, name, port] = /^(.*?)(:\d+)?$/.exec(host)!;
  const found = isIP(name!) ? [name!] : (await lookup(name!, { all: true })).sort((a, b) => a.family - b.family).map((a) => a.address);
  const ip = found.find(isLocal);
  if (!ip) throw new BadReply(OUTSIDE);
  return `${isIP(ip) === 6 ? `[${ip}]` : ip}${port ?? ""}`;
}

/** Name oder IPv4, optional `:Port`. Kein Pfad, keine Zugangsdaten: der Wert landet ungeprüft in der Adresse. */
export function parseHost(v: unknown): string {
  const bad = () => httpError(400, "Adresse ungültig: Name oder IP-Adresse des ESP, z. B. 192.168.1.50");
  const m = typeof v === "string" ? /^([a-z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(v.trim().toLowerCase()) : null;
  if (!m) throw bad();
  const labels = m[1]!.split(".");
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) throw bad();
  // Endet der Name auf eine Zahl, liest fetch ihn als IPv4, auch verkürzt oder hexadezimal: nur die übliche Form zulassen.
  if (/^(\d+|0x[0-9a-f]*)$/.test(labels.at(-1)!) && !(labels.length === 4 && labels.every((l) => /^(0|[1-9]\d{0,2})$/.test(l) && Number(l) <= 255))) throw bad();
  if (m[2] === undefined) return m[1]!;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) throw bad();
  if (port === 80) return m[1]!; // die Vorgabe: mit und ohne ist es dasselbe Gerät
  return `${m[1]}:${port}`;
}

function parseInfo(v: unknown): Info {
  const o = (v ?? {}) as { name?: unknown; ver?: unknown; mac?: unknown; leds?: { count?: unknown } };
  const count = o.leds?.count;
  if (typeof o.ver !== "string" || !Number.isInteger(count) || (count as number) < 1) throw new BadReply(NOT_WLED);
  return { name: typeof o.name === "string" ? o.name : "WLED", version: o.ver, ledCount: count as number, mac: typeof o.mac === "string" ? o.mac : "" };
}

/** Anfrage mit Zeitgrenze (auch für das Lesen der Antwort), ohne Weiterleitungen, Antwort höchstens 64 kB. */
async function request(host: string, path: string, timeoutMs: number, stop: AbortSignal, body?: unknown): Promise<unknown> {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  const timer = setTimeout(abort, timeoutMs);
  timer.unref();
  stop.addEventListener("abort", abort);
  if (stop.aborted) abort();
  try {
    const cut = new Promise<never>((_, fail) => { if (ctl.signal.aborted) fail(ctl.signal.reason); else ctl.signal.addEventListener("abort", () => fail(ctl.signal.reason)); });
    cut.catch(() => {});
    const address = await Promise.race([localAddress(host), cut]); // die Namensauflösung kennt keine Zeitgrenze
    const res = await fetch(`http://${address}${path}`, {
      redirect: "manual", signal: ctl.signal,
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (res.status !== 200) { abort(); throw new BadReply(`Das Gerät antwortet mit HTTP ${res.status}`); }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      if ((size += c.length) > MAX_REPLY) { abort(); throw new BadReply("Antwort zu groß"); }
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new BadReply("Antwort unlesbar"); }
  } catch (e) {
    // Kein HTTP (z. B. SSH auf dem Port): auch das ist eine Antwort.
    if ((e as { cause?: { name?: unknown } }).cause?.name === "HTTPParserError") throw new BadReply(NOT_WLED);
    throw e;
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", abort);
  }
}

interface Link {
  device: Device;
  stop: AbortController;
  /** Ziele dieses Geräts und ihr Vergleichswert. */
  areas: { leds: [number, number][]; color: string }[];
  key: string;
  /** Zuletzt gesendete Farbe je LED; undefined: von uns gesetzt, aber unsicher, was dort leuchtet. */
  sent: Map<number, string | undefined>;
  /** Vom Gerät zuletzt bestätigte Farbe je LED. */
  confirmed: Map<number, string>;
  identify?: { led: number };
  running?: Promise<void>;
  again: boolean;
  full: boolean;
  /** Wann zuletzt alles verglichen wurde. */
  fullAt: number;
  timer?: NodeJS.Timeout;
  failures: number;
  online: boolean;
  down: boolean;
  message?: string;
  info?: Info;
}

export class WledDriver implements LightDriver {
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly stop = new AbortController();
  private links = new Map<string, Link>();
  /** Je Adresse die letzte Anfrage: der ESP verträgt nur eine auf einmal, auch wenn `probe` dazwischenkommt. */
  private lanes = new Map<string, Promise<unknown>>();
  private targets: LightTarget[] = [];
  private shown: string;

  constructor(private o: { devices: () => Device[]; changed: () => void; log?: (text: string, ok: boolean) => void; pollMs?: number; timeoutMs?: number }) {
    this.pollMs = o.pollMs ?? 10_000;
    this.timeoutMs = o.timeoutMs ?? 2000;
    this.sync();
    this.shown = this.summary();
  }

  apply(targets: LightTarget[]): void {
    if (this.stop.signal.aborted) return;
    this.targets = targets;
    const byDevice = this.areasByDevice();
    for (const link of this.links.values()) if (this.take(link, byDevice)) void this.run(link);
    this.notify();
  }

  status(t: LightTarget): { status: LightStatus; message?: string } {
    if (t.output.type !== "wled") return { status: "none" };
    const { deviceId, leds } = t.output;
    if (!this.o.devices().some((d) => d.id === deviceId)) return { status: "error", message: "Gerät fehlt" };
    const link = this.links.get(deviceId);
    if (!link?.online) return { status: "offline", ...(link?.message ? { message: link.message } : {}) };
    const count = link.info!.ledCount;
    if (leds.some(([, to]) => to >= count)) return { status: "error", message: `Das Gerät hat nur ${count} LEDs` };
    return { status: this.waits(link, leds) ? "pending" : "ok" };
  }

  /** Soll hier etwas leuchten, was noch dunkel ist, oder umgekehrt? Andere Helligkeit zählt nicht, sonst flackerte die Anzeige beim Dimmen. */
  private waits(link: Link, leds: [number, number][]): boolean {
    const want = colors(link.areas, link.identify, link.info!.ledCount);
    return leds.some(([from, to]) => {
      for (let n = from; n <= to; n++) if (((want.get(n) ?? BLACK) === BLACK) !== ((link.confirmed.get(n) ?? BLACK) === BLACK)) return true;
      return false;
    });
  }

  private summary(): string {
    return JSON.stringify([this.views(), this.targets.map((t) => this.status(t).status)]);
  }

  views(): DeviceView[] {
    return this.o.devices().map(({ id, name }) => {
      const link = this.links.get(id);
      return {
        id, name, online: !!link?.online,
        ...(link?.message ? { message: link.message } : {}),
        ...(link?.info ? { ledCount: link.info.ledCount, version: link.info.version } : {}),
      };
    });
  }

  /** Die Geräteliste hat sich geändert. */
  refresh(): void {
    if (this.stop.signal.aborted) return;
    this.sync();
    this.notify();
  }

  async probe(host: string): Promise<Info> {
    const h = parseHost(host);
    try { return parseInfo(await this.send(h, "info", this.stop.signal)); } catch (e) {
      throw httpError(400, e instanceof BadReply ? (e.message === OUTSIDE ? OUTSIDE : NOT_WLED) : `${h} ${UNREACHABLE}`);
    }
  }

  /** Zeigt die LED 3 s lang weiß; fertig, sobald sie leuchtet. */
  async identify(deviceId: string, led: number): Promise<void> {
    const link = this.links.get(deviceId);
    if (!link) throw httpError(404, "Gerät fehlt");
    if (!Number.isInteger(led) || led < 0) throw httpError(400, "LED-Nummer ungültig");
    const mark = link.identify = { led };
    const end = () => { if (link.identify === mark) { link.identify = undefined; if (!link.stop.signal.aborted) void this.run(link); } };
    await this.run(link);
    // Eine spätere Suche hat diese abgelöst: Geleuchtet hat nur deren LED.
    if (link.identify !== mark && !link.stop.signal.aborted) throw httpError(409, "Auf diesem Gerät wird gerade eine andere LED gesucht. Bitte noch einmal versuchen.");
    const count = link.info?.ledCount;
    if (link.failures || link.stop.signal.aborted || count === undefined) { end(); throw httpError(503, `ESP „${link.device.name}“ ${UNREACHABLE}`); }
    if (led >= count) { end(); throw httpError(400, `Das Gerät hat nur ${count} LEDs`); }
    setTimeout(end, IDENTIFY_MS).unref();
  }

  close(): void {
    this.stop.abort();
    for (const link of this.links.values()) this.drop(link);
  }

  private sync(): void {
    const devices = this.o.devices();
    const byDevice = this.areasByDevice();
    for (const [id, link] of this.links) {
      const d = devices.find((x) => x.id === id);
      if (d && d.host === link.device.host) link.device = d;
      else { this.drop(link); this.links.delete(id); }
    }
    for (const device of devices) {
      if (this.links.has(device.id)) continue;
      const link: Link = { device, stop: new AbortController(), areas: [], key: "", sent: new Map(), confirmed: new Map(), again: false, full: true, fullAt: 0, failures: 0, online: false, down: false };
      this.links.set(device.id, link);
      this.take(link, byDevice);
      this.poll(link);
    }
  }

  private drop(link: Link): void { clearTimeout(link.timer); link.stop.abort(); }

  private areasByDevice(): Map<string, Link["areas"]> {
    const out = new Map<string, Link["areas"]>();
    for (const { output: o, on, rgb } of this.targets) {
      if (o.type !== "wled") continue;
      const list = out.get(o.deviceId) ?? [];
      list.push({ leds: o.leds, color: on ? hex(rgb) : BLACK });
      out.set(o.deviceId, list);
    }
    return out;
  }

  /** true, wenn sich für dieses Gerät etwas geändert hat. */
  private take(link: Link, byDevice: Map<string, Link["areas"]>): boolean {
    const areas = byDevice.get(link.device.id) ?? [];
    const key = JSON.stringify(areas);
    if (key === link.key) return false;
    link.areas = areas;
    link.key = key;
    return true;
  }

  private poll(link: Link): void {
    link.full = true;
    void this.run(link).then(() => this.schedule(link));
  }

  /** Nach dem ersten Fehler bald noch einmal, damit ein Aussetzer weder den Schaltwunsch noch die Meldung lange aufhält. */
  private schedule(link: Link): void {
    clearTimeout(link.timer);
    if (link.stop.signal.aborted) return;
    link.timer = setTimeout(() => this.poll(link), link.failures === 1 ? Math.min(RETRY_MS, this.pollMs) : this.pollMs);
    link.timer.unref();
  }

  private run(link: Link): Promise<void> {
    if (link.running) { link.again = true; return link.running; }
    return link.running = this.loop(link);
  }

  private async loop(link: Link): Promise<void> {
    do {
      link.again = false;
      // Wer lange dimmt, hält die Schleife am Laufen: Der volle Vergleich ist trotzdem alle `pollMs` dran.
      const full = link.full || performance.now() - link.fullAt >= this.pollMs;
      link.full = false;
      if (full) link.fullAt = performance.now();
      try {
        await this.update(link, full);
        if (link.stop.signal.aborted) break;
        this.succeeded(link);
      } catch (e) {
        if (link.stop.signal.aborted) break;
        this.failed(link, e);
        break; // wieder versucht es das Prüfen, nicht die Schleife
      }
    } while (link.again);
    link.running = undefined;
  }

  private succeeded(link: Link): void {
    if (link.down) this.log(link, "wieder erreichbar", true);
    Object.assign(link, { failures: 0, online: true, down: false, message: undefined });
    this.notify();
  }

  private failed(link: Link, e: unknown): void {
    link.full = true;
    link.failures++;
    if (link.failures === 1) this.schedule(link);
    if (link.failures < 2) return;
    link.online = false;
    link.message = e instanceof BadReply ? e.message : UNREACHABLE;
    if (!link.down) { link.down = true; this.log(link, UNREACHABLE, false); }
    this.notify();
  }

  private async update(link: Link, full: boolean): Promise<void> {
    const info = link.info = parseInfo(await this.ask(link, "info"));
    const count = info.ledCount;
    if (!this.pending(link, count, true).length) return;
    const state = (await this.ask(link, "state") ?? {}) as WledState;
    if (!ready(state, count)) {
      const rest = (state.seg ?? []).flatMap((s) => (s.id ? [{ id: s.id, stop: 0 }] : []));
      link.confirmed.clear();
      await this.tell(link, { on: true, bri: 255, transition: 0, seg: [{ id: 0, start: 0, stop: count, on: true, bri: 255, fx: 0, col: [[0, 0, 0]], frz: false }, ...rest] });
      // Nicht vergessen, nur als unsicher merken: LEDs ohne Raum gehen so ausdrücklich auf Schwarz.
      for (const led of link.sent.keys()) link.sent.set(led, undefined);
      full = true;
    }
    // Erst jetzt vergleichen: was sich während des Lesens geändert hat, geht gleich mit.
    const { areas, identify } = link;
    const runs = this.pending(link, count, full);
    for (let n = 0; n < runs.length; n += MAX_COLORS) {
      const part = runs.slice(n, n + MAX_COLORS);
      for (const [from, end] of part) for (let led = from; led < end; led++) link.sent.set(led, undefined);
      await this.tell(link, { seg: { id: 0, i: part.flat() } });
      for (const [from, end, color] of part) for (let led = from; led < end; led++) { link.sent.set(led, color); link.confirmed.set(led, color); }
    }
    // LEDs ohne Raum sind jetzt schwarz und gehören uns nicht mehr.
    const owned = colors(areas, identify, count);
    for (const led of link.sent.keys()) if (!owned.has(led)) { link.sent.delete(led); link.confirmed.delete(led); }
  }

  /** Zu sendende Bereiche [von, bisAusschließlich, Farbe]; `full`: auch, was schon stimmen müsste. */
  private pending(link: Link, count: number, full: boolean): [number, number, string][] {
    const want = colors(link.areas, link.identify, count);
    for (const led of link.sent.keys()) if (led < count && !want.has(led)) want.set(led, BLACK);
    const runs: [number, number, string][] = [];
    for (const [led, color] of [...want].sort((a, b) => a[0] - b[0])) {
      if (!full && link.sent.get(led) === color) continue;
      const last = runs.at(-1);
      if (last && last[1] === led && last[2] === color) last[1]++;
      else runs.push([led, led + 1, color]);
    }
    return runs;
  }

  /** WLED antwortet mit {"success":true}; {"error":…} oder ein Nein kommt ebenfalls mit HTTP 200. */
  private async tell(link: Link, body: unknown): Promise<void> {
    const r = await this.ask(link, "state", body) as { success?: unknown; error?: unknown } | null;
    if (!r || typeof r !== "object" || r.success !== true || (r.error !== undefined && r.error !== 0)) throw new BadReply("Das Gerät hat den Befehl abgelehnt");
  }

  private ask(link: Link, what: "info" | "state", body?: unknown): Promise<unknown> { return this.send(link.device.host, what, link.stop.signal, body); }

  private send(host: string, what: "info" | "state", stop: AbortSignal, body?: unknown): Promise<unknown> {
    const go = () => request(host, `/json/${what}`, this.timeoutMs, stop, body);
    const mine = (this.lanes.get(host) ?? Promise.resolve()).then(go, go);
    this.lanes.set(host, mine);
    const leave = () => { if (this.lanes.get(host) === mine) this.lanes.delete(host); };
    mine.then(leave, leave);
    return mine;
  }

  private notify(): void {
    const now = this.summary();
    if (now === this.shown) return;
    this.shown = now;
    try { this.o.changed(); } catch (e) { console.error("Licht: Zuhörer fehlgeschlagen:", (e as Error).message); }
  }

  private log(link: Link, text: string, ok: boolean): void {
    try { this.o.log?.(`ESP „${link.device.name}“ ${text}`, ok); } catch (e) { console.error("Licht: Verlauf fehlgeschlagen:", (e as Error).message); }
  }
}

/** Farbe je LED, soweit es sie gibt. */
function colors(areas: Link["areas"], identify: Link["identify"], count: number): Map<number, string> {
  const out = new Map<number, string>();
  for (const { leds, color } of areas) for (const [from, to] of leds) for (let n = from; n <= Math.min(to, count - 1); n++) out.set(n, color);
  if (identify && identify.led < count) out.set(identify.led, WHITE);
  return out;
}

/** Ist das Gerät so eingerichtet, dass Einzel-LEDs unverfälscht leuchten? */
function ready(s: WledState, count: number): boolean {
  const segs = (s.seg ?? []).filter((x) => (x.stop ?? 0) > (x.start ?? 0));
  const [seg] = segs;
  return s.on === true && s.bri === 255 && segs.length === 1 && !seg!.id && seg!.start === 0 && seg!.stop === count
    && seg!.frz === true && seg!.on !== false && (seg!.bri ?? 255) === 255;
}
