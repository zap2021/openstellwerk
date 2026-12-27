import type { Trip } from "./types.js";
import { departures } from "./validate.js";

/*
 * Bildfahrplan: rechnet aus den Fahrten Linien (Zug unterwegs) und Aufenthalte (Zug steht im Block) und sucht darin mögliche
 * Konflikte. Alle Zeiten in Minuten ab 0 Uhr. Nur zur Anzeige: Die Sicherung entscheidet weiter allein, was fährt.
 */

export interface GraphRoute { id: string; from?: string; to?: string }
export interface Leg {
  tripId: string; trainId: string; from: string; to: string; start: number; end: number;
  /** keine Fahrzeit angegeben, `end` ist geschätzt */
  assumed: boolean;
}
export interface Stay { trainId: string; blockId: string; start: number; end: number }
/** block: zwei Züge gleichzeitig in einem Block; jump: Ein Zug startet, wo er laut Fahrplan nicht steht. */
export interface GraphConflict { kind: "block" | "jump"; blockId: string; trainIds: string[]; start: number; end: number; /** bei jump: der Block, in dem der Zug steht */ standsIn?: string }
export interface TrainGraph { legs: Leg[]; stays: Stay[]; conflicts: GraphConflict[]; /** Fahrten, die sich nicht zeichnen lassen */ skipped: string[] }

export const ASSUMED_RUNTIME = 2;
const DAY_END = 1440;

export function trainGraph(trips: Trip[], routes: GraphRoute[], blockIds: string[]): TrainGraph {
  const blocks = new Set(blockIds);
  const byRoute = new Map(routes.map((r) => [r.id, r]));
  const skipped: string[] = [];
  const byTrain = new Map<string, Leg[]>();
  for (const t of trips) {
    const r = byRoute.get(t.routeId);
    if (!r?.from || !r.to || !blocks.has(r.from) || !blocks.has(r.to)) { skipped.push(t.id); continue; }
    const list = byTrain.get(t.trainId) ?? [];
    byTrain.set(t.trainId, list);
    for (const start of departures(t)) list.push({ tripId: t.id, trainId: t.trainId, from: r.from, to: r.to, start, end: start + (t.runtime ?? ASSUMED_RUNTIME), assumed: t.runtime === undefined });
  }

  const legs: Leg[] = [], stays: Stay[] = [], conflicts: GraphConflict[] = [];
  for (const [trainId, list] of byTrain) {
    list.sort((a, b) => a.start - b.start);
    const stay = (blockId: string, start: number, end: number) => { if (end > start) stays.push({ trainId, blockId, start, end }); };
    list.forEach((leg, i) => {
      const next = list[i + 1];
      leg.end = Math.min(leg.end, next?.start ?? DAY_END, DAY_END);
      if (i === 0) stay(leg.from, 0, leg.start);
      stay(leg.to, leg.end, next?.start ?? DAY_END);
      if (next && next.from !== leg.to) conflicts.push({ kind: "jump", blockId: next.from, trainIds: [trainId], start: next.start, end: next.start, standsIn: leg.to });
      legs.push(leg);
    });
  }

  const byBlock = new Map<string, Stay[]>();
  for (const s of stays) { const l = byBlock.get(s.blockId); if (l) l.push(s); else byBlock.set(s.blockId, [s]); }
  for (const [blockId, list] of byBlock) {
    list.sort((a, b) => a.start - b.start);
    list.forEach((a, i) => {
      for (let j = i + 1; j < list.length && list[j]!.start < a.end; j++) {
        const b = list[j]!;
        if (a.trainId !== b.trainId) conflicts.push({ kind: "block", blockId, trainIds: [a.trainId, b.trainId].sort(), start: b.start, end: Math.min(a.end, b.end) });
      }
    });
  }
  conflicts.sort((a, b) => a.start - b.start);
  return { legs, stays, conflicts, skipped };
}

/** Vorschlag für die senkrechte Reihenfolge: wie die Züge die Blöcke durchlaufen, unbenutzte Blöcke zuletzt. */
export function blockOrder(trips: Trip[], routes: GraphRoute[], blockIds: string[]): string[] {
  const { legs } = trainGraph(trips, routes, blockIds);
  const order = new Set<string>();
  const trains = [...new Set([...legs].sort((a, b) => a.start - b.start).map((l) => l.trainId))];
  for (const id of trains) for (const l of legs) if (l.trainId === id) { order.add(l.from); order.add(l.to); }
  for (const b of blockIds) order.add(b);
  return [...order];
}
