import { useEffect, useRef, useState } from "react";
import type { Light, ObjectKind, Scenery, SceneryObject } from "@openstellwerk/scenery";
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

const RETRY_MS = 3000;
/** Eine Anfrage, die im Funkloch hängt, darf das Nachladen nicht minutenlang aufhalten. */
const LOAD_TIMEOUT_MS = 8000;

function loadInTime<T>(url: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("Der Server antwortet nicht.")), LOAD_TIMEOUT_MS); });
  return Promise.race([api<T>("GET", url), late]).finally(() => clearTimeout(timer));
}

/** Lädt `url`, sobald sich `rev` ändert; nach einem Fehler von selbst wieder. */
function useNewest<T>(url: string, rev: number | undefined): { value?: T; error?: string } {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const newest = useRef<Newest<T>>();
  newest.current ??= new Newest<T>(
    () => loadInTime<T>(url).catch((e: Error) => { setError(e.message); throw e; }),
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

/** Ein Haus oder eine Laternengruppe mit seinen Lichtern; `on` zählt den Sollzustand. */
export interface Place { object: SceneryObject; lights: { light: Light; view: LightView }[]; on: number; problem?: string }

const KINDS: Record<ObjectKind, string> = { house: "Haus", church: "Kirche", hall: "Halle", lampGroup: "Laternen", tree: "Baum", platform: "Bahnsteig", street: "Straße" };
export const kindName = (o: SceneryObject) => KINDS[o.kind];
export const placeName = (o: SceneryObject) => o.name ?? kindName(o);

/** Warum ein Licht nicht sicher leuchtet; undefined, wenn alles stimmt. */
export function statusText(v: LightView): string | undefined {
  switch (v.status) {
    case "ok": return undefined;
    case "none": return "nicht angeschlossen";
    case "offline": return "nicht erreichbar";
    case "conflict": return "Adresse belegt";
    default: return v.message ?? "gestört";
  }
}

/** „an“ steht nur da, wenn das Gerät es bestätigt. */
export const lightLabel = (v: LightView) => (!v.on ? "aus" : v.status === "ok" ? "an" : "soll an");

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
    const bad = lights.find(({ view }) => view.status !== "ok" && view.status !== "none");
    return [{ object, lights, on: lights.filter(({ view }) => view.on).length, problem: bad && statusText(bad.view) }];
  }).sort((a, b) => placeName(a.object).localeCompare(placeName(b.object), "de", { numeric: true }));
}
