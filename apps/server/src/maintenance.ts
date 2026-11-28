import dgram from "node:dgram";
import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { setting } from "./env.js";
import {
  buildHandshakeRequest, buildReadRequest, buildWriteIpRequest, checkIpSettings, MAINTENANCE_PORT, MAINTENANCE_REFUSED, MaintenanceLength, MaintenanceRead, parseMaintenanceResponse, parseNetworkSettings,
  type IpSettings, type NetworkSettings,
} from "@openstellwerk/protocol";

/** A datagram that arrived while waiting but was not our answer (kept to explain a timeout). */
interface Ignored { from: string; reason: string }

/** The timeout says what it did receive and ignore: that is the first thing to look at when a real station stays silent. */
const timeoutError = (ignored: Ignored[]) => {
  const base = `Keine Antwort von der Zentrale auf dem Wartungsport (UDP ${MAINTENANCE_PORT})`;
  const detail = ignored.length
    ? ` – ${ignored.length} andere(s) Datagramm(e) ignoriert (${ignored.slice(0, 3).map((i) => `${i.from}: ${i.reason}`).join("; ")})`
    : " – es kam überhaupt nichts zurück";
  return Object.assign(new Error(base + detail), { statusCode: 504 });
};

/** One request/response exchange. The station only answers a request whose SOURCE port is the maintenance port, so that port is mandatory. */
async function exchange(host: string, port: number, request: Buffer, seq: number, timeoutMs: number): Promise<Buffer> {
  const open = (localPort: number) => new Promise<dgram.Socket>((resolve, reject) => {
    const s = dgram.createSocket("udp4");
    s.once("error", reject);
    s.bind(localPort, () => { s.removeListener("error", reject); resolve(s); });
  });
  const s = await open(MAINTENANCE_PORT).catch((e: NodeJS.ErrnoException) => {
    throw Object.assign(new Error(`Der lokale UDP-Port ${MAINTENANCE_PORT} ist belegt oder nicht nutzbar (${e.code ?? e.message}); die Zentrale antwortet nur an diesen Port.`), { statusCode: 503 });
  });
  return new Promise<Buffer>((resolve, reject) => {
    const ignored: Ignored[] = [];
    const skip = (rinfo: dgram.RemoteInfo, reason: string) => { if (ignored.length < 10) ignored.push({ from: `${rinfo.address}:${rinfo.port}`, reason }); };
    const done = (fn: () => void) => { clearTimeout(t); try { s.close(); } catch { /* closed */ } fn(); };
    const t = setTimeout(() => done(() => reject(timeoutError(ignored))), timeoutMs);
    s.on("error", (e) => done(() => reject(e)));
    s.on("message", (buf, rinfo) => {
      // Our own request coming back (target is this machine, or a loop on the network) carries the right address and
      // sequence number but is not an answer.
      if (buf.equals(request)) return skip(rinfo, "eigene Anfrage");
      if (rinfo.address !== host) return skip(rinfo, "fremde Adresse");
      if (buf.length < 8) return skip(rinfo, "zu kurz");
      if (buf.readUInt16LE(6) !== seq) return skip(rinfo, "falsche Folgenummer");
      done(() => resolve(buf));
    });
    s.send(request, port, host, (err) => { if (err) done(() => reject(err)); });
  });
}

/** Only one exchange at a time: they all need the same local source port. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(job: () => Promise<T>): Promise<T> => { const r = queue.then(job, job); queue = r.catch(() => undefined); return r; };

export interface NetworkInfo extends NetworkSettings {
  mac?: string;
  /** which byte order produced the connected host's own address; undefined = could not be checked */
  verifiedOrder?: "asIs" | "reversed";
}

/** READ-ONLY: asks the command station for its IP settings (and MAC). Never writes anything. */
export async function readNetworkSettings(host: string, opts: { port?: number; timeoutMs?: number } = {}): Promise<NetworkInfo> {
  const port = opts.port ?? MAINTENANCE_PORT;
  const timeoutMs = opts.timeoutMs ?? 2500;
  const ask = (cmd: number, len: number) => serial(async () => {
    const seq = randomInt(0x10000);
    const res = parseMaintenanceResponse(await exchange(host, port, buildReadRequest(cmd, len, seq), seq, timeoutMs));
    if (res.result === MAINTENANCE_REFUSED) throw Object.assign(new Error("Die Zentrale hat die Anfrage abgelehnt (Fehlercode 0x1010), vermutlich passt die erwartete Länge nicht"), { statusCode: 422 });
    if (res.result !== 0) throw Object.assign(new Error(`Zentrale meldet Fehlercode 0x${res.result.toString(16)}`), { statusCode: 422 });
    return res.data;
  });
  const settings = parseNetworkSettings(await ask(MaintenanceRead.ip, MaintenanceLength.ip));
  let mac: string | undefined;
  try {
    const m = await ask(MaintenanceRead.mac, MaintenanceLength.mac);
    if (m.length >= 6) mac = [...m.subarray(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join(":");
  } catch { /* optional */ }
  const verifiedOrder = settings.asIs.ip === host ? "asIs" : settings.reversed.ip === host ? "reversed" : undefined;
  return { ...settings, mac, verifiedOrder };
}

/** Writing is off unless the operator switches it on (OPENSTELLWERK_ALLOW_IP_WRITE=1): the write frame is not verified on hardware yet. */
export const ipWriteEnabled = () => setting("ALLOW_IP_WRITE") === "1";

export interface WriteResult {
  /** the station acknowledged the write with result 0 */
  acknowledged: boolean;
  /** what it reports now, read from the new address; undefined = not reachable there (yet) */
  readBack?: NetworkInfo;
  message: string;
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * WRITES the IP block of the connected station. Refuses unless switched on, the values are plausible, and the current
 * settings could be read and match the address we are connected to (so we know the byte order). Nothing is sent otherwise.
 */
export async function writeNetworkSettings(
  host: string, wanted: IpSettings,
  opts: { port?: number; timeoutMs?: number; enabled?: boolean; readBack?: (ip: string) => Promise<NetworkInfo> } = {},
): Promise<WriteResult> {
  if (!(opts.enabled ?? ipWriteEnabled())) throw fail(403, "Das Schreiben der IP-Adresse ist nicht freigeschaltet (Umgebungsvariable OPENSTELLWERK_ALLOW_IP_WRITE=1). Der Schreibbefehl ist an echter Hardware noch nicht geprüft.");
  const problems = checkIpSettings(wanted);
  if (problems.length) throw fail(400, problems.join("; "));
  const port = opts.port ?? MAINTENANCE_PORT;
  const timeoutMs = opts.timeoutMs ?? 2500;
  const current = await readNetworkSettings(host, { port, timeoutMs });
  if (current.verifiedOrder !== "asIs") throw fail(409, "Die gelesene IP passt nicht zur Verbindungsadresse; geschrieben wird nur, wenn der Stand der Zentrale eindeutig gelesen werden konnte.");
  if (current.asIs.ip === wanted.ip && current.asIs.mask === wanted.mask && current.asIs.gateway === wanted.gateway) throw fail(409, "Die Werte entsprechen schon denen der Zentrale; es gibt nichts zu ändern.");
  const hsSeq = randomInt(0x10000), seq = randomInt(0x10000);
  let acknowledged = false;
  let handshaken = false;
  try {
    // Like the original tool: handshake 0x201 (mode 3) first, then the write, both in one go so that nothing else interleaves.
    // The write is only sent after the station has answered the handshake with result 0.
    const res = await serial(async () => {
      const hs = parseMaintenanceResponse(await exchange(host, port, buildHandshakeRequest(3, hsSeq), hsSeq, timeoutMs));
      if (hs.result !== 0) throw fail(422, `Die Zentrale hat den Handshake (0x201) abgelehnt (Fehlercode 0x${hs.result.toString(16)}). Es wurde nichts geschrieben.`);
      handshaken = true;
      return parseMaintenanceResponse(await exchange(host, port, buildWriteIpRequest(wanted, seq), seq, timeoutMs));
    });
    if (res.result !== 0) throw fail(422, `Die Zentrale hat das Schreiben abgelehnt (Fehlercode 0x${res.result.toString(16)}). Es wurde nichts geändert.`);
    acknowledged = true;
  } catch (e) {
    if (!handshaken && (e as { statusCode?: number }).statusCode === 504) throw fail(504, "Die Zentrale hat den Handshake (0x201) nicht beantwortet. Es wurde nichts geschrieben.");
    // After a successful change the station may switch addresses before it answers: a timeout is not proof of failure.
    if ((e as { statusCode?: number }).statusCode !== 504) throw e;
  }
  const read = opts.readBack ?? ((ip: string) => readNetworkSettings(ip, { port, timeoutMs }));
  const readBack = await read(wanted.ip).catch(() => undefined);
  const same = readBack && readBack.asIs.ip === wanted.ip && readBack.asIs.mask === wanted.mask && readBack.asIs.gateway === wanted.gateway;
  return {
    acknowledged, readBack,
    message: same ? "Geschrieben und unter der neuen Adresse zurückgelesen."
      : acknowledged ? "Die Zentrale hat bestätigt, ist unter der neuen Adresse aber nicht oder mit anderen Werten erreichbar. Zentrale kurz stromlos machen und neu prüfen."
      : "Keine Bestätigung und unter der neuen Adresse nicht erreichbar. Die Zentrale ist eventuell unverändert oder unter der neuen Adresse noch nicht bereit.",
  };
}

/** GET/POST /api/network. There is no maintenance channel without a real command station, so the demo says so plainly. */
export function registerMaintenanceRoutes(app: FastifyInstance, station: { demo: boolean; client: { host?: string } }) {
  const host = () => {
    if (station.demo) throw fail(409, "Im Demo-Modus gibt es keine Zentrale mit Wartungsport; die Netzwerkabfrage geht nur an echter Hardware.");
    if (!station.client.host) throw fail(409, "Keine Verbindung zur Zentrale");
    return station.client.host;
  };
  app.get("/api/network", async () => ({ ...(await readNetworkSettings(host())), writeEnabled: ipWriteEnabled() }));
  /** Admin only (the default for routes not listed in roles.ts). `confirm` must repeat the new IP so that nothing is written by accident. */
  app.post<{ Body: Partial<IpSettings> & { confirm?: string } }>("/api/network", async (req) => {
    const h = host();
    const b = req.body ?? {};
    const wanted = { ip: String(b.ip ?? "").trim(), mask: String(b.mask ?? "").trim(), gateway: String(b.gateway ?? "").trim() };
    if (String(b.confirm ?? "").trim() !== wanted.ip) throw fail(400, "Zur Bestätigung die neue IP-Adresse noch einmal eintippen");
    return writeNetworkSettings(h, wanted);
  });
}
