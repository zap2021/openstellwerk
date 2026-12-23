import { validateScenery, type Point, type Scenery } from "@openstellwerk/scenery";

/*
 * Was mit dem Entwurf geschieht, wenn der Server einen anderen Stand hat, das Speichern ablehnt oder die Anmeldung endet.
 * Der Entwurf liegt dafür im Speicher des Browser-Tabs: Bei 401 weicht die ganze Seite der Anmeldung.
 */

export interface Drawing { tool: "terrain" | "track"; levelId: string; points: Point[] }
export interface Draft { /** Stand, auf dem der Entwurf beruht */ rev: number; plan: Scenery; drawing?: Drawing }

const sameContent = (a: Scenery, b: Scenery) => JSON.stringify({ ...a, rev: 0 }) === JSON.stringify({ ...b, rev: 0 });

/**
 * `keep`: nichts zu tun; `adopt`: still übernehmen; `own`: Der neue Stand ist der eigene Entwurf, nur die Antwort auf das Speichern
 * ging verloren; `conflict`: der Bediener entscheidet. Gesetzte Punkte zählen als offen, auch wenn der Plan selbst unverändert ist.
 */
export function onNewer({ latest, baseRev, draft, dirty, drawing, saving }: { latest: Scenery; baseRev: number; draft: Scenery; dirty: boolean; drawing: boolean; saving: boolean }): "keep" | "adopt" | "own" | "conflict" {
  if (saving || latest.rev <= baseRev) return "keep";
  if (!dirty && !drawing) return "adopt";
  try { if (sameContent(latest, validateScenery(draft))) return "own"; } catch { /* unfertiger Entwurf */ }
  return "conflict";
}

/** Abgelehntes Speichern. 409 heißt auch „Adresse belegt“: Nur ein neuerer Stand ist ein Konflikt. */
export const refusal = (status: number | undefined, serverRev: number | undefined, baseRev: number): "conflict" | "error" =>
  (status === 409 && serverRev !== undefined && serverRev !== baseRev ? "conflict" : "error");

/** `user` ist leer, wenn es keine Konten gibt. */
export const packDraft = (user: string, rev: number, plan: Scenery, drawing?: Drawing) => JSON.stringify({ user, rev, plan, drawing });

/** Leere Namen, fehlende Adressen und doppelt vergebene Anschlüsse darf ein Entwurf haben, sonst muss er ein Plan sein. */
function isPlan(v: unknown): v is Scenery {
  const named = <T extends { name: string }>(x: T): T => ({ ...x, name: typeof x.name === "string" && !x.name.trim() ? "–" : x.name });
  try {
    const s = v as Scenery;
    validateScenery({ ...s, levels: s.levels.map(named), lights: s.lights.map((l, i) => {
      const { output, ...rest } = named(l);
      if (!output) return rest;
      if (output.type === "wled") return typeof output.deviceId === "string" ? { ...rest, output: { ...output, deviceId: `${i}` } } : l;
      return Number.isInteger(output.address) ? { ...rest, output: { ...output, address: i + 1 } } : l;
    }) });
    return true;
  } catch { return false; }
}

function isDrawing(v: unknown, plan: Scenery): v is Drawing {
  const d = v as Drawing | undefined;
  return !!d && (d.tool === "terrain" || d.tool === "track") && plan.levels.some((l) => l.id === d.levelId)
    && Array.isArray(d.points) && d.points.length > 0 && d.points.length <= 200 && d.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
}

/** Der aufgehobene Entwurf dieses Benutzers; Beschädigtes, Fremdes und schon Gespeichertes ergibt undefined. */
export function restoreDraft(kept: string | null, user: string, latest: Scenery): Draft | undefined {
  let v: Partial<Draft & { user: string }> | null;
  try { v = JSON.parse(kept ?? "null"); } catch { return undefined; }
  if (!v || v.user !== user || !Number.isInteger(v.rev) || !isPlan(v.plan)) return undefined;
  const drawing = isDrawing(v.drawing, v.plan) ? { drawing: v.drawing } : {};
  if (sameContent(v.plan, latest)) return "drawing" in drawing ? { rev: latest.rev, plan: latest, ...drawing } : undefined;
  return { rev: v.rev!, plan: v.plan, ...drawing };
}

/** Je Konto: Wer sich im selben Tab danach anmeldet, überschreibt den Entwurf des anderen nicht. */
const key = (user: string) => `openstellwerk.sceneryDraft${user && `.${user}`}`;
export const keptDraft = { // ohne Speicher (privates Fenster, voll) geht es nur ohne Netz weiter
  read(user: string): string | null { try { return sessionStorage.getItem(key(user)); } catch { return null; } },
  write(user: string, v: string): void { try { sessionStorage.setItem(key(user), v); } catch { /* siehe oben */ } },
  drop(user: string): void { try { sessionStorage.removeItem(key(user)); } catch { /* siehe oben */ } },
};
