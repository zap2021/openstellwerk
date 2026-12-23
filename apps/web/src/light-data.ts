import { useEffect, useRef, useState } from "react";
import { kindName, placeName, type Light, type Scenery, type SceneryObject } from "@openstellwerk/scenery";
import { api, type LightingView, type LightView, type StationState } from "./api";

/** Hält einen Stand aktuell, den der Server über eine Nummer meldet: lädt nie doppelt und holt nach, wenn die Nummer beim Laden weitergezählt hat. */
export class Newest<T> {
  private wanted?: number;
  private have?: number;
  private loading = false;

  constructor(private load: () => Promise<T>, private got: (v: T) => void) {}

  want(rev: number | undefined): void {
    if (rev === undefined) return;
    this.wanted = rev;
    if (!this.loading) void this.catchUp();
  }

  private async catchUp() {
    this.loading = true;
    while (this.wanted !== this.have) {
      const rev = this.wanted;
      try { this.got(await this.load()); this.have = rev; } catch {
        if (this.wanted === rev) break; // dieselbe Nummer erst wieder, wenn jemand nachfragt
      }
    }
    this.loading = false;
  }
}

/**
 * Befehle an einen Raum: höchstens einer unterwegs, sonst könnte im langsamen Netz ein älterer Wert den neuesten überholen.
 * Was währenddessen dazukommt, wartet zusammengefasst; zwischen zwei Sendungen liegen mindestens `gapMs`.
 */
export class LatestPatch<T extends object> {
  private waiting?: { patch: T; send: (patch: T) => Promise<unknown> };
  private busy = false;
  private last = -Infinity;

  constructor(private gapMs = 100, private now: () => number = () => performance.now()) {}

  push(patch: T, send: (patch: T) => Promise<unknown>): void {
    this.waiting = { patch: { ...this.waiting?.patch, ...patch }, send };
    if (!this.busy) void this.deliver();
  }

  private async deliver() {
    this.busy = true;
    while (this.waiting) {
      const wait = this.last + this.gapMs - this.now();
      if (wait > 0) { await new Promise((r) => setTimeout(r, wait)); continue; }
      const { patch, send } = this.waiting;
      this.waiting = undefined;
      this.last = this.now();
      try { await send(patch); } catch { /* meldet der Aufrufer; der nächste Wert geht trotzdem raus */ }
    }
    this.busy = false;
  }
}

const RETRY_MS = 3000;
/** Eine Anfrage, die im Funkloch hängt, darf das Nachladen nicht minutenlang aufhalten. */
const LOAD_TIMEOUT_MS = 8000;

/** Bricht die Anfrage wirklich ab: Liegengebliebene würden die wenigen Verbindungen zum Server belegen, die auch der Nothalt braucht. */
export function loadInTime<T>(url: string, leave?: AbortSignal, timeoutMs = LOAD_TIMEOUT_MS): Promise<T> {
  const ctl = new AbortController(), stop = () => ctl.abort();
  const timer = setTimeout(stop, timeoutMs);
  leave?.addEventListener("abort", stop);
  if (leave?.aborted) stop();
  return api<T>("GET", url, undefined, ctl.signal)
    .catch((e: Error) => { throw ctl.signal.aborted ? new Error("Der Server antwortet nicht.") : e; })
    .finally(() => { clearTimeout(timer); leave?.removeEventListener("abort", stop); });
}

/** Lädt `url`, sobald sich `rev` ändert; nach einem Fehler von selbst wieder. */
export function useNewest<T>(url: string, rev: number | undefined): { value?: T; error?: string } {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const newest = useRef<Newest<T>>();
  const page = useRef<AbortController>();
  useEffect(() => {
    const ctl = page.current = new AbortController();
    return () => ctl.abort(); // Seite verlassen
  }, []);
  newest.current ??= new Newest<T>(
    () => loadInTime<T>(url, page.current?.signal).catch((e: Error) => { setError(e.message); throw e; }),
    (v) => { setError(undefined); setValue(v); },
  );
  useEffect(() => { newest.current!.want(rev); }, [rev, attempt]);
  useEffect(() => {
    if (!error) return;
    const h = setInterval(() => setAttempt((n) => n + 1), RETRY_MS);
    return () => clearInterval(h);
  }, [error]);
  return { value, error };
}

export function useLighting(state?: StationState): { scenery?: Scenery; lighting?: LightingView; error?: string } {
  const scenery = useNewest<Scenery>("/api/scenery", state?.sceneryRev);
  const lighting = useNewest<LightingView>("/api/lighting", state?.lightRev);
  return { scenery: scenery.value, lighting: lighting.value, error: scenery.error ?? lighting.error };
}

/** Ein Haus oder eine Laternengruppe mit seinen Lichtern; `on` zählt den Sollzustand, `lit` nur, was das Gerät bestätigt. */
export interface Place { object: SceneryObject; lights: { light: Light; view: LightView }[]; on: number; lit: number; problem?: string }

export { kindName, placeName };

/** Warum ein Licht nicht sicher leuchtet; undefined, wenn alles stimmt. */
export function statusText(v: LightView): string | undefined {
  switch (v.status) {
    case "ok": case "pending": return undefined;
    case "none": return "nicht angeschlossen";
    case "offline": return v.message ?? "nicht erreichbar";
    case "conflict": return "Adresse belegt";
    default: return v.message ?? "gestört";
  }
}

/** Leuchtet sicher: gewünscht und vom Gerät bestätigt. */
export const isLit = (v: LightView) => v.on && v.status === "ok";
export const lightLabel = (v: LightView) => (isLit(v) ? "an" : v.on ? "soll an" : v.status === "pending" ? "soll aus" : "aus");
export const countText = (p: Place) => `${p.lit} von ${p.lights.length} an${p.on > p.lit ? `, ${p.on - p.lit} soll an` : ""}`;

/** Nur Objekte mit Lichtern, nach Name. Plan und Lichter laden getrennt: ein Licht ohne Zustand kommt erst mit dem nächsten Stand. */
export function places(s: Scenery, l: LightingView): Place[] {
  const byObject = new Map<string, Place["lights"]>();
  for (const light of s.lights) {
    const view = l.lights[light.id];
    if (!view) continue;
    const list = byObject.get(light.objectId);
    if (list) list.push({ light, view }); else byObject.set(light.objectId, [{ light, view }]);
  }
  return s.objects.flatMap((object) => {
    const lights = byObject.get(object.id);
    if (!lights) return [];
    const bad = lights.find(({ view }) => view.status !== "ok" && view.status !== "none" && view.status !== "pending");
    return [{ object, lights, on: lights.filter(({ view }) => view.on).length, lit: lights.filter(({ view }) => isLit(view)).length, problem: bad && statusText(bad.view) }];
  }).sort((a, b) => placeName(a.object).localeCompare(placeName(b.object), "de", { numeric: true }));
}
