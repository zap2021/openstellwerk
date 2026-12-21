import dgram from "node:dgram";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { EventEmitter } from "node:events";
import { Broadcast, cmd, decodeFrames, parseFrame, Z21_PORT, type Message } from "@openstellwerk/protocol";

export interface WireEvent {
  dir: "tx" | "rx";
  hex: string;
  message?: Message;
  ts: number;
}

/** UDP session to one Z21. The Z21 drops clients after ~60 s of silence, so we ping every 20 s. */
export class Z21Client extends EventEmitter<{ message: [Message]; wire: [WireEvent]; close: []; resync: [] }> {
  private socket?: dgram.Socket;
  private keepalive?: NodeJS.Timeout;
  host?: string;
  /** IPv4 address of `host` (the same unless a name was given) */
  private address?: string;
  port = Z21_PORT;
  /** currently active broadcast subscription */
  flags = 0;
  /** Keepalive interval; the Z21 answers GET_SYSTEM_STATE, so every ping also proves the way back is alive. */
  keepaliveMs = 20_000;
  /**
   * No datagram for this long (two missed answers) = the way back is dead although our socket is fine.
   * Then the connection counts as lost: detector states of the interlocking would be stale otherwise.
   */
  silenceLimitMs = 50_000;
  private lastRx = 0;

  get connected() {
    return !!this.socket && !!this.host;
  }
  /** Identity of the current link; changes with every connect. */
  get session(): unknown { return this.socket; }

  async connect(host: string, port = Z21_PORT, flags = Broadcast.Basic | Broadcast.SystemState | Broadcast.AllLocos) {
    this.disconnect();
    // Answers are matched by sender address, so a name must be resolved first.
    let address = host;
    if (!isIP(host)) {
      try { ({ address } = await lookup(host, { family: 4 })); } catch { throw Object.assign(new Error(`„${host}“ ist im Netz nicht zu finden`), { statusCode: 504 }); }
      this.disconnect();
    }
    this.host = host;
    this.address = address;
    this.port = port;
    const s = (this.socket = dgram.createSocket("udp4"));
    s.on("message", (buf, rinfo) => {
      if (this.socket !== s || rinfo.address !== this.address) return; // a socket being closed may still deliver
      this.lastRx = Date.now();
      for (const f of decodeFrames(buf)) {
        let message: Message;
        try { message = parseFrame(f); } catch (e) { console.error("Unlesbares Telegramm:", buf.toString("hex"), (e as Error).message); continue; }
        // A restarted station answers our pings but has forgotten what we subscribed to: detectors would stay silent.
        if (message.type === "broadcastFlags" && message.flags >>> 0 !== this.flags >>> 0) { this.setFlags(this.flags); this.emit("resync"); }
        this.emit("wire", { dir: "rx", hex: buf.toString("hex"), message, ts: Date.now() });
        this.emit("message", message);
      }
    });
    s.on("error", () => { if (this.socket === s) this.disconnect(); });
    await new Promise<void>((resolve) => s.bind(0, resolve));
    // Probe first: fail fast if nothing answers.
    try {
      await this.request(cmd.getSerialNumber(), (m) => m.type === "serial", 2000);
    } catch (e) {
      if (this.socket === s) this.disconnect();
      throw e;
    }
    // Another connect started meanwhile, and its station answered: that is not our success.
    if (this.socket !== s) throw Object.assign(new Error("Abgebrochen: es wurde inzwischen neu verbunden"), { statusCode: 409 });
    this.setFlags(flags);
    this.send(cmd.getHwInfo());
    this.send(cmd.getStatus());
    this.send(cmd.getSystemState());
    this.lastRx = Date.now();
    this.keepalive = setInterval(() => {
      if (Date.now() - this.lastRx > this.silenceLimitMs) { this.disconnect(); return; }
      try { this.send(cmd.getSystemState()); this.send(cmd.getBroadcastFlags()); } catch { /* socket gone, disconnect() handles it */ }
    }, this.keepaliveMs);
  }

  setFlags(flags: number) {
    this.flags = flags;
    this.send(cmd.setBroadcastFlags(flags));
  }

  disconnect() {
    const s = this.socket;
    if (!s) return;
    clearInterval(this.keepalive);
    // close() discards datagrams that are not on the wire yet: close only after the last one (or shortly after, if that never reports back)
    let closed = false;
    const close = () => { if (closed) return; closed = true; clearTimeout(late); try { s.close(); } catch { /* already closed */ } };
    const late = setTimeout(close, 500);
    const bye = cmd.logoff();
    this.emit("wire", { dir: "tx", hex: bye.toString("hex"), ts: Date.now() });
    try { s.send(bye, this.port, this.address, close); } catch { close(); }
    this.socket = undefined;
    this.host = undefined;
    this.emit("close");
  }

  send(buf: Buffer) {
    if (!this.socket || !this.host) throw new Error("Keine Verbindung zur Zentrale");
    this.emit("wire", { dir: "tx", hex: buf.toString("hex"), ts: Date.now() });
    this.socket.send(buf, this.port, this.address);
  }

  request<T extends Message>(buf: Buffer, match: (m: Message) => m is T, timeoutMs?: number): Promise<T>;
  request(buf: Buffer, match: (m: Message) => boolean, timeoutMs?: number): Promise<Message>;
  request(buf: Buffer, match: (m: Message) => boolean, timeoutMs = 3000): Promise<Message> {
    return new Promise((resolve, reject) => {
      const done = (fn: () => void) => { clearTimeout(t); this.off("message", onMsg); fn(); };
      const onMsg = (m: Message) => { if (match(m)) done(() => resolve(m)); };
      const t = setTimeout(() => done(() => reject(Object.assign(new Error("Die Zentrale hat nicht rechtzeitig geantwortet"), { statusCode: 504 }))), timeoutMs);
      this.on("message", onMsg);
      try { this.send(buf); } catch (e) { done(() => reject(e)); }
    });
  }
}

/** Broadcast GET_SERIAL_NUMBER and collect answering Z21s. */
export function discover(timeoutMs = 1500): Promise<{ host: string; serial: number }[]> {
  return new Promise((resolve) => {
    const s = dgram.createSocket("udp4");
    const found = new Map<string, number>();
    s.on("message", (buf, rinfo) => {
      for (const f of decodeFrames(buf)) {
        const m = parseFrame(f);
        if (m.type === "serial") found.set(rinfo.address, m.serial);
      }
    });
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try { s.close(); } catch { /* already closed */ }
      resolve([...found].map(([host, serial]) => ({ host, serial })));
    };
    // Broadcast can fail (e.g. over a VPN/utun interface): never crash the server, just report what we found.
    s.on("error", finish);
    s.bind(0, () => {
      try {
        s.setBroadcast(true);
        s.send(cmd.getSerialNumber(), Z21_PORT, "255.255.255.255", (err) => { if (err) finish(); });
      } catch { finish(); return; }
      setTimeout(finish, timeoutMs);
    });
  });
}
