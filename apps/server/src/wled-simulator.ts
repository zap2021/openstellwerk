import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

/*
 * Simulierter ESP mit WLED für Tests und Entwicklung (`npm run dev:wled`). Bildet die Doku der JSON-Schnittstelle nach
 * (kno.wled.ge), auch ihre Fallen: `seg.i` friert das Segment ein, Ausschalten oder eine geänderte Segment-Eigenschaft
 * führt zum Effekt zurück, Einschalten und Einzel-LEDs in einer Anfrage zeigen nichts. Jeder Effekt ist hier einfarbig
 * `col[0]`, `transition` wird nur gemerkt. Annahme, am echten ESP zu messen: Helligkeiten wirken auch auf `seg.i`.
 */

type Rgb = [number, number, number];
interface Segment { id: number; start: number; stop: number; on: boolean; bri: number; fx: number; col: Rgb[]; frz: boolean; pixels: Rgb[] }

const MAX_COLORS = 256;
const MAX_BODY = 24 * 1024;
const ORANGE: Rgb = [255, 160, 0];

const hex = (c: Rgb) => c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const byte = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 255;
function rgb(v: unknown): Rgb | undefined {
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(byte)) return v.slice(0, 3) as Rgb;
  if (typeof v !== "string" || !/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return undefined;
  return [0, 2, 4].map((n) => parseInt(v.slice(n, n + 2), 16)) as Rgb;
}

export class WledSimulator {
  bri = 128;
  /** Alle Anfragen, auch lesende; `maxParallel` die meisten gleichzeitig offenen. */
  requests = 0;
  maxParallel = 0;
  /** true: nimmt an, antwortet nie. */
  hang = false;
  /** So lange braucht jede Antwort. */
  delayMs = 0;
  private lit = true;
  private transition = 7;
  private segments: Segment[] = [];
  private open = 0;
  private readonly count: number;
  private readonly name: string;
  private server?: http.Server;

  constructor(o: { leds?: number; name?: string } = {}) {
    this.count = o.leds ?? 30;
    this.name = o.name ?? "WLED";
    this.restart();
  }

  get on(): boolean { return this.lit; }
  set on(v: boolean) {
    this.lit = v;
    if (!v) for (const s of this.segments) s.frz = false;
  }

  /** "rrggbb" je LED, wie sie leuchtet. */
  get leds(): string[] {
    const out = Array<string>(this.count).fill("000000");
    if (!this.lit) return out;
    for (const s of this.segments) {
      const scale = s.on ? (this.bri / 255) * (s.bri / 255) : 0;
      for (let n = s.start; n < s.stop; n++) out[n] = hex((s.frz ? s.pixels[n - s.start]! : s.col[0]!).map((c) => c * scale) as Rgb);
    }
    return out;
  }

  /** Strom weg und wieder da. */
  restart(): void {
    this.lit = true;
    this.bri = 128;
    this.transition = 7;
    this.segments = [this.segment(0, 0, this.count, ORANGE)];
  }

  listen(port = 0): Promise<number> {
    const server = this.server = http.createServer((req, res) => this.handle(req, res));
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    });
  }

  close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }

  private segment(id: number, start: number, stop: number, color: Rgb): Segment {
    return { id, start, stop, on: true, bri: 255, fx: 0, col: [color, [0, 0, 0], [0, 0, 0]], frz: false, pixels: [] };
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.requests++;
    this.maxParallel = Math.max(this.maxParallel, ++this.open);
    let done = false;
    const finish = () => { if (!done) { done = true; this.open--; } };
    res.on("close", finish);
    const reply = (status: number, body: unknown, waited = false) => {
      if (this.hang) return;
      if (this.delayMs && !waited) { setTimeout(() => reply(status, body, true), this.delayMs); return; }
      finish(); // vor dem Senden: der Client darf sofort weiterfragen
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    req.on("error", () => {});
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/json/info") return reply(200, this.info());
      if (req.method === "GET" && req.url === "/json/state") return reply(200, this.state());
      if (req.method !== "POST" || req.url !== "/json/state") return reply(404, { error: 4 });
      if (this.hang) return;
      const body = Buffer.concat(chunks);
      let input: unknown;
      try { input = JSON.parse(body.toString("utf8")); } catch { return reply(400, { error: 9 }); }
      if (body.length > MAX_BODY || !input || typeof input !== "object" || !this.update(input as Record<string, unknown>)) return reply(400, { error: 9 });
      reply(200, { success: true });
    });
  }

  private info() {
    return { ver: "0.15.0", vid: 2412100, leds: { count: this.count, rgbw: false, maxseg: 32 }, name: this.name, arch: "esp32", brand: "WLED", product: "FOSS", mac: "a0b1c2d3e4f5" };
  }

  private state() {
    return {
      on: this.lit, bri: this.bri, transition: this.transition, mainseg: 0,
      seg: this.segments.map(({ pixels: _, ...s }) => ({ ...s, len: s.stop - s.start })),
    };
  }

  /** false: Anfrage abgelehnt, nichts geändert. */
  private update(o: Record<string, unknown>): boolean {
    const list = (Array.isArray(o.seg) ? o.seg : o.seg === undefined ? [] : [o.seg]) as Record<string, unknown>[];
    if (list.some((s) => !s || typeof s !== "object")) return false;
    const colors = list.reduce((n, s) => n + (Array.isArray(s.i) ? s.i.filter((v) => typeof v !== "number").length : 0), 0);
    if (colors > MAX_COLORS) return false;
    const wasOff = !this.lit;
    if (typeof o.on === "boolean") this.on = o.on;
    if (byte(o.bri) && o.bri > 0) this.bri = o.bri;
    if (Number.isInteger(o.transition)) this.transition = o.transition as number;
    list.forEach((s, n) => this.updateSegment(s, Number.isInteger(s.id) ? s.id as number : n, wasOff));
    return true;
  }

  private updateSegment(o: Record<string, unknown>, id: number, wasOff: boolean): void {
    let s = this.segments.find((x) => x.id === id);
    if (o.stop === 0) {
      if (s && this.segments.length > 1) this.segments = this.segments.filter((x) => x !== s);
      return;
    }
    if (!s) {
      if (!Number.isInteger(o.stop)) return;
      s = this.segment(id, 0, 0, ORANGE);
      this.segments.push(s);
    }
    const shape = () => JSON.stringify([s.start, s.stop, s.on, s.bri, s.fx, s.col]);
    const before = shape();
    if (Number.isInteger(o.stop)) s.stop = Math.min(o.stop as number, this.count);
    if (Number.isInteger(o.start)) s.start = Math.max(0, Math.min(o.start as number, s.stop));
    if (typeof o.on === "boolean") s.on = o.on;
    if (byte(o.bri)) s.bri = o.bri;
    if (byte(o.fx)) s.fx = o.fx;
    if (Array.isArray(o.col)) o.col.slice(0, 3).forEach((c, n) => { const v = rgb(c); if (v) s.col[n] = v; });
    if (shape() !== before || o.frz === false) s.frz = false;
    if (o.frz === true) this.freeze(s);
    if (Array.isArray(o.i) && this.lit && !wasOff) this.paint(s, o.i);
  }

  private freeze(s: Segment): void {
    if (s.frz) return;
    s.frz = true;
    s.pixels = Array.from({ length: s.stop - s.start }, () => s.col[0]!);
  }

  /** `[Farbe, …]`, `[Nummer, Farbe]` oder `[von, bisAusschließlich, Farbe]`, Nummern ab Segmentanfang. */
  private paint(s: Segment, list: unknown[]): void {
    this.freeze(s);
    let from = 0, to: number | undefined, given = 0;
    for (const v of list) {
      if (typeof v === "number") { if (given++ === 0) { from = v; to = undefined; } else to = v; continue; }
      const c = rgb(v);
      const end = to ?? from + 1;
      if (c) for (let n = Math.max(0, from); n < Math.min(end, s.pixels.length); n++) s.pixels[n] = c;
      from = end; to = undefined; given = 0;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = await new WledSimulator({ leds: 60, name: "WLED-Simulator" }).listen(8090);
  console.log(`[wled] Simulator mit 60 LEDs auf 127.0.0.1:${port}`);
}
