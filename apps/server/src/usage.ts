import type { FastifyInstance } from "fastify";
import { JsonFile } from "./json-file.js";

/*
 * Nutzung der Oberfläche: Tagessummen, welches Bedienelement wie oft benutzt wurde. Ab Werk aus, bleibt auf diesem Server.
 * Kein Benutzer, keine Adresse, keine Uhrzeit, keine Eingaben: angenommen werden nur kurze feste Kennungen aus Kleinbuchstaben.
 */

export const USAGE_DAYS = 90;
const DEVICES = new Set(["handy", "tablet", "pc"]);
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const MAX_ITEMS = 200, MAX_KEYS = 1000, MAX_N = 10_000;

/** benutzt, davon erst nach Rollen der Seite, davon vermutlich Fehlgriff */
export type UsageCount = [n: number, scrolled: number, slips: number];
/** Tag → „Gerät/Ansicht/Element“ → Summen */
export type UsageDays = Record<string, Record<string, UsageCount>>;
export interface UsageView { enabled: boolean; days: UsageDays }

const isId = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && ID.test(v);
const whole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const dayOf = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export class UsageStore {
  private enabled = false;
  private days: UsageDays = {};
  private store: JsonFile<UsageView>;
  /** Es wartet schon ein Schreibvorgang: nicht verschieben, sonst käme er bei ständigem Betrieb nie dran. */
  private waiting = false;

  constructor(file?: string, private now: () => number = Date.now) {
    this.store = new JsonFile(file, { delayMs: 5 * 60_000 });
    const raw = this.store.read();
    if (raw === undefined) return;
    if (!isRecord(raw) || !isRecord(raw.days)) { this.store.markDamaged(); return; }
    this.enabled = raw.enabled === true;
    for (const [day, sums] of Object.entries(raw.days as Record<string, unknown>)) {
      if (!DAY.test(day) || !isRecord(sums)) continue;
      this.days[day] = Object.fromEntries(Object.entries(sums).filter((e): e is [string, UsageCount] => {
        const [device, ...ids] = e[0].split("/");
        return DEVICES.has(device!) && ids.length === 2 && ids.every(isId) && Array.isArray(e[1]) && e[1].length === 3 && e[1].every(whole);
      }));
    }
  }

  get on() { return this.enabled; }

  setEnabled(on: boolean) { this.enabled = on; this.saveNow(); }
  clear() { this.days = {}; this.saveNow(); }

  add(device: unknown, items: unknown) {
    if (!this.enabled || typeof device !== "string" || !DEVICES.has(device) || !Array.isArray(items)) return;
    this.expire();
    const sums = (this.days[dayOf(this.now())] ??= {});
    let size = Object.keys(sums).length;
    for (const i of items.slice(0, MAX_ITEMS) as unknown[]) {
      if (!isRecord(i) || !isId(i.view) || !isId(i.key) || !whole(i.n) || i.n < 1 || i.n > MAX_N) continue;
      const id = `${device}/${i.view}/${i.key}`;
      if (!sums[id]) { if (size >= MAX_KEYS) continue; size++; }
      const part = (v: unknown) => (whole(v) ? Math.min(v, i.n as number) : 0);
      const [n, scrolled, slips] = sums[id] ?? [0, 0, 0];
      sums[id] = [n + i.n, scrolled + part(i.scrolled), slips + part(i.slips)];
    }
    this.save();
  }

  view(): UsageView { this.expire(); return structuredClone({ enabled: this.enabled, days: this.days }); }

  flush() { this.store.flush(); }

  private expire() {
    const d = new Date(this.now());
    const oldest = dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - USAGE_DAYS + 1).getTime());
    for (const day of Object.keys(this.days)) if (day < oldest) { delete this.days[day]; this.save(); }
  }

  private save() {
    if (this.waiting) return;
    this.waiting = true;
    this.store.write(() => { this.waiting = false; return { enabled: this.enabled, days: this.days }; });
  }

  /** Schalter und Löschen gelten sofort, auch wenn gleich der Strom ausfällt. */
  private saveNow() {
    this.waiting = false;
    this.save();
    try { this.store.flush(); } catch (e) {
      console.error("usage.json nicht gespeichert:", (e as Error).message);
      this.waiting = false;
      this.save(); // neuer Versuch später
    }
  }
}

export function registerUsageRoutes(app: FastifyInstance, usage: UsageStore, deps: { demo: () => boolean; changed: () => void }) {
  app.get("/api/usage", async () => usage.view());
  app.put<{ Body: { enabled?: unknown } }>("/api/usage", async (req) => {
    if (typeof req.body?.enabled !== "boolean") throw Object.assign(new Error("enabled: true oder false erwartet"), { statusCode: 400 });
    usage.setEnabled(req.body.enabled);
    deps.changed();
    return usage.view();
  });
  app.delete("/api/usage", async () => { usage.clear(); return usage.view(); });
  app.post<{ Body: { device?: unknown; items?: unknown } }>("/api/usage", async (req) => {
    if (!deps.demo()) usage.add(req.body?.device, req.body?.items);
    return { ok: true };
  });
}
