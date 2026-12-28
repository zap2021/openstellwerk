import { createHash } from "node:crypto";

/* Was Broker (Hauptprozess) und Worker gemeinsam brauchen: Arten von Zugängen, ihre Rechte und die Nachrichten zwischen beiden. */

export type AccessKind = "vision";
/** Themen unter `openstellwerk/<Art>/<Name>/`, aus Sicht des Geräts. Eine weitere Art ist eine weitere Zeile. */
export const ACCESS: Record<AccessKind, { write: string[]; read: string[] }> = {
  vision: { write: ["status", "report"], read: ["config", "drive", "assign", "error"] },
};
export const ROOT = "openstellwerk/";

const base = (kind: AccessKind, name: string) => `${ROOT}${kind}/${name}/`;
export const mayWrite = (kind: AccessKind, name: string, topic: string): boolean => ACCESS[kind].write.some((t) => topic === base(kind, name) + t);
export const mayRead = (kind: AccessKind, name: string, topic: string): boolean => ACCESS[kind].read.some((t) => topic === base(kind, name) + t);
/** `#` ist erlaubt, geliefert wird trotzdem nur, was `mayRead` zulässt. */
export const maySubscribe = (kind: AccessKind, name: string, filter: string): boolean => filter === `${base(kind, name)}#` || mayRead(kind, name, filter);
/** Nur der Status bleibt beim Broker liegen: Ein alter Report gälte sonst später als neu. */
export const mayRetain = (topic: string): boolean => topic.endsWith("/status");
export const topicsOf = (kind: AccessKind, name: string): string[] => [...ACCESS[kind].write, ...ACCESS[kind].read].map((t) => base(kind, name) + t);

/** Abmeldung, auch als letzter Wille. Sie muss durch jede Grenze je Sekunde: Sonst gälte weiter, was die Software zuletzt gemeldet hat. */
export function isOffline(topic: string, payload: string | Buffer): boolean {
  if (!topic.endsWith("/status")) return false;
  try { return JSON.parse(String(payload))?.online === false; } catch { return false; }
}

/** IPv4 in IPv6-Schreibweise (`::ffff:1.2.3.4`) als IPv4. */
export const plainAddress = (address: string | undefined) => (address ?? "").replace(/^::ffff:/, "");

/** Reicht für Zufallspasswörter; scrypt hielte bei jeder Anmeldung den Broker an. */
export const hashOf = (password: string | Buffer) => `sha256$${createHash("sha256").update(password).digest("hex")}`;

/** `hash`: `sha256$<hex>` */
export interface Account { name: string; kind: AccessKind; hash: string }
/** Je Zugang und Sekunde, für Reports und Status getrennt. */
export const MAX_PER_SECOND = 20;
/**
 * `tooBig`, `tooFast`: verworfen wegen der Größe oder der Menge, nicht wegen des Themas.
 * Ohne Thema, wenn schon Aedes die Meldung wegen ihrer Größe abbrach.
 */
export interface Mark { topic: string; at: number; tooBig?: true; tooFast?: true }
export interface Denied { name: string; address: string; at: number }

export interface WorkerSetup { host: string; port: number; server: { name: string; hash: string }; accounts: Account[] }
/** `accounts` ersetzt alle Zugänge und trennt gelöschte; `kick` trennt einen, der bleibt (neues Passwort). */
export type ToWorker = { type: "accounts"; list: Account[] } | { type: "kick"; name: string };
export interface Seen {
  type: "seen";
  /** So viele Nachrichten hatte der Worker verarbeitet. Fehlt ihm noch eine, ist dieser Stand überholt. */
  received: number;
  devices: { name: string; address?: string; since?: number; last?: Mark; refused?: Mark }[];
  denied?: Denied;
}
export type FromWorker = { type: "listening" } | { type: "failed"; code: string } | Seen;
