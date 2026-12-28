import { randomBytes } from "node:crypto";
import { JsonFile } from "./json-file.js";
import http from "node:http";
import https from "node:https";
import type { FastifyInstance } from "fastify";

/** mjpeg = endless multipart stream, snapshot = one JPEG per request (page polls), iframe = embed a web page directly */
export type CameraKind = "mjpeg" | "snapshot" | "iframe";

export interface Camera {
  id: string;
  name: string;
  kind: CameraKind;
  url: string;
  username?: string;
  password?: string;
  /** snapshot refresh interval in ms */
  refreshMs?: number;
  /** accept self-signed HTTPS certificates (most cameras ship one) */
  insecureTls?: boolean;
}

/** What the browser gets: never the password. */
export type PublicCamera = Omit<Camera, "password"> & { hasPassword: boolean };

const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

function checkUrl(raw: unknown, kind: CameraKind) {
  let u: URL;
  try { u = new URL(String(raw)); } catch { throw bad("Ungültige URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw bad(u.protocol === "rtsp:" ? "RTSP kann der Browser nicht anzeigen – bitte einen MJPEG- oder Snapshot-Link verwenden (z. B. über go2rtc oder ffmpeg)" : "Nur http:// und https:// sind erlaubt");
  }
  if (kind !== "iframe" && (u.username || u.password)) throw bad("Zugangsdaten bitte in den Feldern Benutzer/Passwort eintragen, nicht in der URL");
  return String(raw).trim(); // keep {user}/{password} placeholders as typed
}

/** Small JSON-file store for configured cameras. Without a file it lives in memory (tests). */
export class CameraStore {
  private map = new Map<string, Camera>();
  private store: JsonFile<Camera[]>;

  constructor(file?: string) {
    this.store = new JsonFile(file, { mode: 0o600, delayMs: 200 }); // holds camera passwords
    const raw = this.store.read();
    if (raw !== undefined && !Array.isArray(raw)) this.store.markDamaged();
    for (const c of Array.isArray(raw) ? raw : []) if (c?.id && c.url) this.map.set(c.id, c);
  }

  list(): Camera[] { return [...this.map.values()]; }
  get(id: string) { return this.map.get(id); }
  publicList(): PublicCamera[] { return this.list().map(toPublic); }

  /** Create (no id) or update. `password` undefined keeps the stored one, "" removes it. */
  save(input: Partial<Camera> & { id?: string }): Camera {
    const cur = input.id ? this.map.get(input.id) : undefined;
    if (input.id && !cur) throw Object.assign(new Error("Kamera nicht gefunden"), { statusCode: 404 });
    const next = prepare(input, cur);
    this.map.set(next.id, next);
    this.persist();
    return next;
  }

  /**
   * Replace all cameras (restore from a backup). Everything is checked first, so a bad entry changes nothing.
   * A camera without password in the backup keeps the password stored under the same id, if there is one.
   */
  replaceAll(list: unknown): Camera[] {
    this.map = this.build(list);
    this.persist();
    return this.list();
  }

  /** Dry run of replaceAll: throws on the first bad entry, stores nothing. Returns what replaceAll would store (ids included). */
  check(list: unknown): Camera[] { return [...this.build(list).values()]; }

  private build(list: unknown): Map<string, Camera> {
    if (!Array.isArray(list)) throw bad("Kameras: Liste erwartet");
    if (list.length > 50) throw bad("Kameras: zu viele Einträge");
    const next = new Map<string, Camera>();
    for (const [i, raw] of list.entries()) {
      const o = (raw ?? {}) as Partial<Camera>;
      const id = typeof o.id === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(o.id) ? o.id : undefined;
      try {
        const cam = prepare({ ...o, id: undefined, password: o.password ?? undefined }); // the backup decides every field ...
        const keepId = id && !next.has(id);
        cam.id = keepId ? id : cam.id;
        if (o.password === undefined && keepId) cam.password = this.map.get(id)?.password; // ... except a missing password
        next.set(cam.id, cam);
      } catch (e) { throw bad(`Kamera ${i + 1}: ${(e as Error).message}`); }
    }
    return next;
  }

  remove(id: string) {
    const ok = this.map.delete(id);
    if (ok) this.persist();
    return ok;
  }

  private persist() { this.store.write(() => this.list()); }
}

/** Validate and normalise a camera; `cur` supplies values the input leaves out. */
function prepare(input: Partial<Camera>, cur?: Camera): Camera {
  const kind = (input.kind ?? cur?.kind ?? "mjpeg") as CameraKind;
  if (!["mjpeg", "snapshot", "iframe"].includes(kind)) throw bad("Unbekannter Typ");
  const name = String(input.name ?? cur?.name ?? "").trim().slice(0, 40);
  if (!name) throw bad("Bitte einen Namen angeben");
  const url = checkUrl(input.url ?? cur?.url, kind);
  const refresh = input.refreshMs ?? cur?.refreshMs;
  return {
    id: cur?.id ?? randomBytes(4).toString("hex"),
    name, kind, url,
    username: (input.username ?? cur?.username)?.trim().slice(0, 80) || undefined,
    password: input.password === undefined ? cur?.password : input.password.slice(0, 120) || undefined,
    insecureTls: (input.insecureTls ?? cur?.insecureTls) ? true : undefined,
    refreshMs: kind === "snapshot" ? Math.min(60_000, Math.max(200, Math.round(Number(refresh) || 1000))) : undefined,
  };
}

export const toPublic = ({ password, ...rest }: Camera): PublicCamera => ({ ...rest, hasPassword: !!password });

/** For people who only look: the server fetches the picture, so address and user name are none of their business. An embedded page needs its address. */
export const toViewer = (c: Camera) => ({ id: c.id, name: c.name, kind: c.kind, url: c.kind === "iframe" ? c.url : "", refreshMs: c.refreshMs, hasPassword: false });

/**
 * Routes for configuring cameras and for the image proxy. Only cameras the user configured can be fetched,
 * and only image data is passed on, so the proxy cannot be used to read arbitrary pages through this server.
 */
export function registerCameraRoutes(app: FastifyInstance, store: CameraStore, opts: { connectTimeoutMs?: number; /** Namen der Zonen, die an dieser Kamera hängen */ zonesOf?: (cameraId: string) => string[] } = {}) {
  app.get("/api/cameras", async (req) => (req.user && req.user.role !== "admin" ? store.list().map(toViewer) : store.publicList()));
  app.post<{ Body: Partial<Camera> }>("/api/cameras", async (req) => toPublic(store.save({ ...req.body, id: undefined })));
  app.put<{ Params: { id: string }; Body: Partial<Camera> }>("/api/cameras/:id", async (req) => toPublic(store.save({ ...req.body, id: req.params.id })));
  app.delete<{ Params: { id: string } }>("/api/cameras/:id", async (req) => {
    const zones = opts.zonesOf?.(req.params.id) ?? [];
    if (zones.length) throw Object.assign(new Error(`An dieser Kamera hängen Zonen (${zones.map((z) => `„${z}“`).join(", ")}); zuerst die Zonen entfernen`), { statusCode: 409 });
    return { removed: store.remove(req.params.id) };
  });

  app.get<{ Params: { id: string } }>("/api/camera/:id/feed", async (req, reply) => {
    const cam = store.get(req.params.id);
    if (!cam) throw Object.assign(new Error("Kamera nicht gefunden"), { statusCode: 404 });
    if (cam.kind === "iframe") throw bad("Dieser Kameratyp wird direkt eingebettet");

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.connectTimeoutMs ?? 8000);
    reply.raw.on("close", () => ctl.abort()); // the response closing = the viewer left (req "close" fires early)

    // Placeholders let APIs that want credentials in the query string (e.g. Reolink) keep them out of the stored URL.
    const usesTokens = /\{(user|password)\}/.test(cam.url);
    const target = new URL(cam.url.replace(/\{user\}/g, encodeURIComponent(cam.username ?? "")).replace(/\{password\}/g, encodeURIComponent(cam.password ?? "")));
    const headers: Record<string, string> = {};
    if (cam.username && !usesTokens) headers.authorization = "Basic " + Buffer.from(`${cam.username}:${cam.password ?? ""}`).toString("base64");

    let res: http.IncomingMessage;
    try {
      res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const r = (target.protocol === "https:" ? https : http).request(target, { headers, signal: ctl.signal, rejectUnauthorized: !cam.insecureTls }, resolve);
        r.on("error", reject);
        r.end();
      });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      const why = err.name === "AbortError" ? "Zeitüberschreitung" : /SELF.SIGNED|CERT|UNABLE_TO_VERIFY/i.test(err.code ?? "") ? "Zertifikat nicht vertrauenswürdig – „selbstsigniertes Zertifikat zulassen“ aktivieren" : err.message;
      throw Object.assign(new Error(`Kamera nicht erreichbar (${why})`), { statusCode: 502 });
    } finally {
      clearTimeout(timer);
    }
    const status = res.statusCode ?? 0;
    if (status === 401 || status === 403) { res.destroy(); throw Object.assign(new Error("Kamera lehnt die Zugangsdaten ab (Benutzer/Passwort prüfen)"), { statusCode: 502 }); }
    const type = String(res.headers["content-type"] ?? "");
    if (status < 200 || status >= 300 || !/^(image\/(jpeg|png|gif|webp|bmp)|multipart\/x-mixed-replace)/i.test(type)) {
      res.destroy();
      throw Object.assign(new Error(status >= 200 && status < 300 ? `Die URL liefert kein Bild (${type || "unbekannter Typ"}) – bei Kameras mit Login: Zugangsdaten eintragen` : `Kamera antwortet mit HTTP ${status}`), { statusCode: 502 });
    }
    reply.header("content-type", type).header("cache-control", "no-store").header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox");
    return reply.send(res);
  });
}
