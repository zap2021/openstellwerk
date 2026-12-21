/*
 * WebSocket zu einem Browser, der jederzeit verschwinden kann, ohne die Verbindung zu schließen (Tablet verlässt das WLAN). Ohne
 * Grenze sammelte der Server alle Meldungen im Speicher, bis er abstürzt.
 */

/** Der Teil eines ws-Sockets, den wir brauchen. */
export interface RawSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  ping(): void;
  terminate(): void;
  on(event: "pong" | "message" | "close", f: (data?: unknown) => void): unknown;
}

export interface LiveOptions {
  /** ab so vielen ungesendeten Byte werden Meldungen ausgelassen */
  softLimit?: number;
  beatMs?: number;
  /** so lange ohne Lebenszeichen, dann gilt der Browser als weg */
  deadMs?: number;
}

export class LiveSocket {
  private timer: NodeJS.Timeout;
  private lastSeen = Date.now();
  private stale = false;

  /** @param state liefert den aktuellen Zustand als Nachricht; @param beat den Herzschlag */
  constructor(private socket: RawSocket, private state: () => unknown, private beat: () => unknown, private o: LiveOptions = {}) {
    const alive = () => { this.lastSeen = Date.now(); };
    socket.on("pong", alive);
    socket.on("message", alive);
    socket.on("close", () => clearInterval(this.timer));
    this.timer = setInterval(() => this.tick(), o.beatMs ?? 1500);
    this.timer.unref?.();
    this.send(this.beat());
    this.sendState();
  }

  private get full() { return this.socket.bufferedAmount > (this.o.softLimit ?? 512 * 1024); }

  /** Protokollzeile o. Ä.: fällt weg, wenn der Browser nicht nachkommt. */
  send(o: unknown) {
    if (this.socket.readyState !== 1 || this.full) return;
    this.socket.send(JSON.stringify(o, (_, v) => (v?.type === "Buffer" ? undefined : v)));
  }

  /** Zustand: beim Ausfall wird nur der neueste nachgereicht, sobald wieder Platz ist. */
  sendState(message: unknown = this.state()) {
    if (this.full) { this.stale = true; return; }
    this.stale = false;
    this.send(message);
  }

  private tick() {
    if (this.socket.readyState !== 1) return;
    if (Date.now() - this.lastSeen > (this.o.deadMs ?? 15_000)) { clearInterval(this.timer); this.socket.terminate(); return; }
    this.socket.ping();
    this.send(this.beat());
    if (this.stale) this.sendState();
  }
}
