import { useRef } from "react";
import { CENTER, hasTrack, isSwitchable, tilePaths, type Layout, type RouteStep, type Tile } from "@openstellwerk/protocol/layout";
import { wayKey, type Way } from "@openstellwerk/protocol/route-finder";
import type { LiveRoute } from "./api";
import { TILE as S, VEC } from "./train-marks";

/* Zeichnungen über und unter dem Gleisbild für den Fahrstraßen-Editor und „Von – Nach“. */

const isTurnout = (t: Tile) => isSwitchable(t) && t.kind !== "signal";

/** Der Zustand vom Server kommt mehrmals je Sekunde neu an: dasselbe Gleisbild behalten, damit nicht jedes Mal neu gesucht wird. */
export function useSameLayout<T extends Layout | undefined>(layout: T): T {
  const kept = useRef(layout);
  if (kept.current !== layout && JSON.stringify(kept.current) !== JSON.stringify(layout)) kept.current = layout;
  return kept.current;
}

/** Zum angetippten Rasterfeld das Gleis: genau dort oder direkt daneben (kleine Pläne, dicke Finger) */
export function trackNear(layout: Layout, x: number, y: number, hit?: Tile): Tile | undefined {
  if (hit && hasTrack(hit)) return hit;
  return layout.tiles.filter((t) => hasTrack(t) && Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 1)
    .sort((a, b) => (a.x - x) ** 2 + (a.y - y) ** 2 - (b.x - x) ** 2 - (b.y - y) ** 2)[0];
}

/** Breiter Schein unter den Gleisen: im Betrieb gestellte Wege. Darunter, damit Belegung und Weichenlage sichtbar bleiben. */
export function LiveGlow({ layout, routes }: { layout: Layout; routes: LiveRoute[] }) {
  return (
    <g className="live-glow" aria-hidden="true">
      {routes.flatMap((r) => r.passes.map(([id, path]) => { const t = layout.tiles.find((x) => x.id === id); return t && tilePaths(t)[path] ? <path key={`${r.id}${id}${path}`} className={r.secured ? "secured" : ""} d={line(t, path)} /> : null; }))}
    </g>
  );
}

const at = (t: Tile, d: number) => (d === CENTER ? [t.x * S + S / 2, t.y * S + S / 2] : [t.x * S + S / 2 + (VEC[d]![0] * S) / 2, t.y * S + S / 2 + (VEC[d]![1] * S) / 2]);
const line = (t: Tile, path: number) => { const [a, b] = tilePaths(t)[path]!; return `M${at(t, a).join(" ")} L${at(t, CENTER).join(" ")} L${at(t, b).join(" ")}`; };

/** Gleisfeld in der Mitte eines Blocks, möglichst keine Weiche */
function middle(tiles: Tile[]): Tile | undefined {
  const plain = tiles.filter((t) => hasTrack(t) && !isTurnout(t));
  return plain[Math.floor(plain.length / 2)] ?? tiles.find(hasTrack);
}

/** Start, Ziel und Weg über dem Gleisbild; S und Z stehen dran, damit es nicht allein an der Farbe hängt. */
export function WayOverlay({ layout, from, to, between, ways, steps, ends }: { layout: Layout; from?: string; to: string[]; between: string[]; ways: Way[]; steps: RouteStep[]; ends: string[] }) {
  const of = (id?: string) => { const ids = new Set(layout.blocks?.find((b) => b.id === id)?.tileIds); return layout.tiles.filter((t) => ids.has(t.id)); };
  const onWay = new Set(ways.flatMap((w) => w.passes.map((p) => p.tile.id)));
  const area = (id: string | undefined, cls: string) => of(id).filter((t) => !onWay.has(t.id) || !isTurnout(t)).flatMap((t) => tilePaths(t).map((_, i) => <path key={`${cls}${t.id}${i}`} className={cls} d={line(t, i)} />));
  const badge = (id: string | undefined, cls: string, text: string) => {
    const t = middle(of(id));
    return t && <g key={`${cls}-${id}`} className={`way-badge ${cls}`}><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={15} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 6}>{text}</text></g>;
  };
  const seen = new Set<string>();
  return (
    <g className="way-overlay" aria-hidden="true">
      {between.map((b) => area(b, "way-line"))}
      {area(from, "way-from")}
      {to.map((b) => area(b, "way-to"))}
      {ways.map((w) => w.passes.filter((p) => { const k = `${p.tile.id}/${p.path}`; return !seen.has(k) && !!seen.add(k); }).map((p) => <path key={`${wayKey(w)}${p.tile.id}${p.path}`} className="way-line" d={line(p.tile, p.path)} />))}
      {(layout.blocks ?? []).map((b) => { const t = middle(of(b.id)); return t && <text key={b.id} className="way-name" x={t.x * S + S / 2} y={t.y * S + S / 2 - 12}>{b.name}</text>; })}
      {badge(from, "way-from", "S")}
      {to.filter((b) => b !== from).map((b) => badge(b, "way-to", "Z"))}
      {steps.map((s, i) => { const t = layout.tiles.find((x) => x.id === s.tileId)!; return <g key={s.tileId} className="way-badge way-turnout"><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={13} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 5}>{i + 1}</text></g>; })}
      {ends.map((id) => { const t = layout.tiles.find((x) => x.id === id)!; return <g key={id} className="way-badge way-end"><circle cx={t.x * S + S / 2} cy={t.y * S + S / 2} r={15} /><text x={t.x * S + S / 2} y={t.y * S + S / 2 + 6}>!</text></g>; })}
    </g>
  );
}
