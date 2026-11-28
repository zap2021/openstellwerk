/**
 * Z21 maintenance channel (UDP 34472), READ-ONLY subset.
 * Reconstructed from Z21_Maintenance.exe and confirmed on a z21 start (FW 1.43) from the LAN, see docs/maintenance-protocol-notes.md.
 * The only write command is the IP block (0x192); its frame is an UNVERIFIED reconstruction (see docs/maintenance-protocol-notes.md)
 * and nothing in the server sends it unless the operator switches it on explicitly.
 *
 * Measured on hardware: the station listens on UDP 34472 and answers only when OUR source port is 34472 as well. Requests
 * go out in clear text (an encrypted frame is refused with result 0x1010). The expected length in the request must match
 * the block exactly, otherwise the station answers 0x1010 with an empty frame.
 */

export const MAINTENANCE_PORT = 34472;

/** Write command for the IP block (read + 0x10). Frame: header with the data length at +12, then ip, mask, gateway in network order. UNVERIFIED on hardware. */
export const MaintenanceWriteIp = 0x192;

/** Exact data length per read command; a different expected length is refused by the station (result 0x1010). */
export const MaintenanceLength = { mac: 6, ip: 12, controlBlock: 32 } as const;

/** Result code of a refused request (wrong expected length, or a frame the station does not take). */
export const MAINTENANCE_REFUSED = 0x1010;

/** Read commands (write = +0x10, reset = +0x20 exist in the original tool and are intentionally not implemented). */
export const MaintenanceRead = { mac: 0x181, ip: 0x182, description: 0x183, controlBlock: 0x184 } as const;

const rol = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;
const initState = (key: number) => ((((key ^ 0x731b) & 0xffff) | (((key ^ 0xc57a) & 0xffff) << 16)) >>> 0);

/** Chained word cipher over the payload (bytes 8..), whole 32-bit words only, key = the frame's sequence word. */
export function encryptWords(buf: Uint8Array, key: number): Uint8Array {
  const out = Uint8Array.from(buf);
  const v = new DataView(out.buffer);
  let s = initState(key);
  for (let i = 0; i + 4 <= out.length; i += 4) {
    const c = (rol((v.getUint32(i, true) ^ s) >>> 0, 19) ^ s) >>> 0;
    v.setUint32(i, c, true);
    s = c;
  }
  return out;
}

export function decryptWords(buf: Uint8Array, key: number): Uint8Array {
  const out = Uint8Array.from(buf);
  const v = new DataView(out.buffer);
  let s = initState(key);
  for (let i = 0; i + 4 <= out.length; i += 4) {
    const c = v.getUint32(i, true);
    v.setUint32(i, (rol((c ^ s) >>> 0, 13) ^ s) >>> 0, true);
    s = c;
  }
  return out;
}

/** Request header in clear text: len(2)=0x10 cmd(2) result(2)=0 seq(2) param(4)=0 expectedLen(4). */
export function buildReadRequest(cmd: number, expectedLength: number, seq: number): Buffer {
  const f = Buffer.alloc(16);
  f.writeUInt16LE(0x10, 0);
  f.writeUInt16LE(cmd, 2);
  f.writeUInt16LE(seq & 0xffff, 6);
  f.writeUInt32LE(expectedLength, 12);
  return f;
}

export interface IpSettings { ip: string; mask: string; gateway: string }

const octets = (v: string): number[] | undefined => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v.trim());
  if (!m) return undefined;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : undefined;
};
const num = (o: number[]) => ((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0;

/** The IP block as the station stores it: three DWORDs in network order. */
export function ipBlock(s: IpSettings): Buffer {
  const parts = [s.ip, s.mask, s.gateway].map((v) => octets(v));
  if (parts.some((p) => !p)) throw new RangeError("IP-Adresse, Maske und Gateway müssen als vier Zahlen mit Punkten angegeben werden");
  return Buffer.from(parts.flatMap((p) => p!));
}

/** Request to write the IP block: len=0x1c cmd=0x192 result=0 seq param=0 datalen=12 data. UNVERIFIED frame. */
export function buildWriteIpRequest(s: IpSettings, seq: number): Buffer {
  const f = Buffer.alloc(16 + 12);
  f.writeUInt16LE(16 + 12, 0);
  f.writeUInt16LE(MaintenanceWriteIp, 2);
  f.writeUInt16LE(seq & 0xffff, 6);
  f.writeUInt32LE(12, 12);
  ipBlock(s).copy(f, 16);
  return f;
}

/**
 * Sanity checks before anything is written: a wrong address, mask or gateway makes the station unreachable.
 * Returns a list of problems in plain German; empty = plausible. Does not know the real network, only the rules of IPv4.
 */
export function checkIpSettings(s: IpSettings): string[] {
  const out: string[] = [];
  const ip = octets(s.ip), mask = octets(s.mask), gw = octets(s.gateway);
  if (!ip) out.push("IP-Adresse: vier Zahlen von 0 bis 255 mit Punkten erwartet");
  if (!mask) out.push("Subnetz-Maske: vier Zahlen von 0 bis 255 mit Punkten erwartet");
  if (!gw) out.push("Gateway: vier Zahlen von 0 bis 255 mit Punkten erwartet");
  if (!ip || !mask || !gw) return out;
  const m = num(mask);
  const ones = m.toString(2).padStart(32, "0");
  if (!/^1+0*$/.test(ones) || m === 0 || m === 0xffffffff) out.push("Subnetz-Maske: keine gültige Maske (zusammenhängende Einsen, Länge 8 bis 30)");
  else {
    const len = ones.indexOf("0") === -1 ? 32 : ones.indexOf("0");
    if (len < 8 || len > 30) out.push("Subnetz-Maske: Länge 8 bis 30 erwartet");
  }
  const host = (a: number[], label: string) => {
    if (a[0] === 0) out.push(`${label}: Adressen mit 0 am Anfang sind nicht zulässig`);
    if (a[0] === 127) out.push(`${label}: 127.x.x.x ist die Adresse des eigenen Geräts`);
    if (a[0]! >= 224) out.push(`${label}: Adressen ab 224 sind für Multicast und Reserviertes`);
  };
  host(ip, "IP-Adresse"); host(gw, "Gateway");
  if (out.length) return out;
  const a = num(ip), g = num(gw);
  if (((a ^ g) & m) !== 0) out.push("Gateway: liegt nicht im selben Netz wie die IP-Adresse");
  if (a === g) out.push("Gateway: darf nicht gleich der IP-Adresse sein");
  if ((a & ~m) >>> 0 === 0) out.push("IP-Adresse: das ist die Netzadresse, nicht die eines Geräts");
  if ((a & ~m) >>> 0 === (~m >>> 0)) out.push("IP-Adresse: das ist die Broadcast-Adresse des Netzes");
  if ((g & ~m) >>> 0 === 0 || (g & ~m) >>> 0 === (~m >>> 0)) out.push("Gateway: Netz- oder Broadcast-Adresse ist nicht zulässig");
  return out;
}

export interface MaintenanceResponse {
  cmd: number;
  /** 0 = ok */
  result: number;
  seq: number;
  data: Buffer;
}

export function parseMaintenanceResponse(pkt: Buffer): MaintenanceResponse {
  if (pkt.length < 8) throw new RangeError("Antwort vom Wartungsport ist kürzer als ihr Kopf (8 Bytes)");
  const rawLen = pkt.readUInt16LE(0);
  const len = Math.min(rawLen & 0x7fff, pkt.length);
  const seq = pkt.readUInt16LE(6);
  const b = Buffer.from(pkt.subarray(0, len));
  if (rawLen & 0x8000 && len > 8) b.set(decryptWords(b.subarray(8, len), seq), 8);
  const dataLen = len >= 16 ? Math.min(b.readUInt32LE(12), len - 16) : 0;
  return { cmd: b.readUInt16LE(2), result: b.readUInt16LE(4), seq, data: Buffer.from(b.subarray(16, 16 + dataLen)) };
}

export interface NetworkSettings {
  /** the 12 data bytes as received */
  raw: string;
  /** bytes taken in wire order (a.b.c.d = byte0..3); this is what the station sends (measured) */
  asIs: { ip: string; mask: string; gateway: string };
  /** bytes reversed (little-endian DWORD printed high byte first) */
  reversed: { ip: string; mask: string; gateway: string };
}

const dotted = (b: Buffer, o: number, rev: boolean) => (rev ? [b[o + 3], b[o + 2], b[o + 1], b[o]] : [b[o], b[o + 1], b[o + 2], b[o + 3]]).join(".");

export function parseNetworkSettings(data: Buffer): NetworkSettings {
  if (data.length < 12) throw new RangeError("Die Netzwerkeinstellungen müssen 12 Bytes lang sein");
  const pick = (rev: boolean) => ({ ip: dotted(data, 0, rev), mask: dotted(data, 4, rev), gateway: dotted(data, 8, rev) });
  return { raw: data.subarray(0, 12).toString("hex"), asIs: pick(false), reversed: pick(true) };
}
