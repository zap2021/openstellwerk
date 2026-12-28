import { blockOccupied, CENTER, hasTrack, isSwitchable, tilePaths, type Block, type Layout, type LayoutLiveState, type Tile } from "@openstellwerk/protocol/layout";
import type { Train } from "@openstellwerk/timetable";

/** Kantenlänge eines Rasterfelds im Gleisbild (px bei 100 %) */
export const TILE = 44;
/** Richtungen 0..7 als Schritte im Raster (y nach unten) */
export const VEC: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

export interface TrainMark {
  trainId: string;
  /** Zugnummer, sonst Name, höchstens 12 Zeichen */
  name: string;
  /** voller Name wie in der Zugliste */
  title: string;
  blockId: string;
  /** Mitte des Schilds in Rasterfeldern, neben dem mittleren Gleisfeld des Blocks */
  x: number;
  y: number;
  uncertain: boolean;
  moving: boolean;
}

type Live = LayoutLiveState & { timetable?: { trains: Train[] }; locos: { address: number; speed: number; emergencyStop: boolean }[] };
type Box = { x0: number; y0: number; x1: number; y1: number; weight: number };

export const SIGN_H = 16;
/** Platz für „fährt“ links und „?“ rechts vom Namen; beim Platzieren immer eingerechnet, damit das Schild dann nicht springt. */
export const MOVING_W = 13;
const UNSURE_W = 7;
/** Breite in Barlow Condensed 14 px, im Browser gemessen; breite Buchstaben und fremde Schriften zählen mehr */
const textWidth = (s: string) => [...s].reduce((n, c) => n + (/[MWmw@%&]|[^\x20-\u024f…]/.test(c) ? 9.4 : 5.9), 0);
export const signWidth = (m: { name: string; moving: boolean; uncertain: boolean }) => 10 + textWidth(m.name) + (m.moving ? MOVING_W : 0) + (m.uncertain ? UNSURE_W : 0);

const shorten = (s: string) => (s.length > 12 ? `${s.slice(0, 11)}…` : s);
const around = (x: number, y: number, w: number, h: number, weight: number): Box => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2, weight });

/** Das Gleisfeld, das der Mitte aller Gleisfelder des Blocks am nächsten liegt; bei Gleichstand das erste. */
function middleTile(all: Tile[]): Tile | undefined {
  const tiles = all.filter(hasTrack);
  const mx = tiles.reduce((n, t) => n + t.x, 0) / tiles.length;
  const my = tiles.reduce((n, t) => n + t.y, 0) / tiles.length;
  const far = (t: Tile) => (t.x - mx) ** 2 + (t.y - my) ** 2;
  return tiles.reduce<Tile | undefined>((best, t) => (best && far(best) <= far(t) + 1e-9 ? best : t), undefined);
}

/** Was ein Schild nicht verdecken soll: Gleis, Signallampe und Beschriftung eines Felds, so wie TileView sie zeichnet. */
function obstacles(t: Tile): Box[] {
  const cx = (t.x + 0.5) * TILE;
  const cy = (t.y + 0.5) * TILE;
  const out: Box[] = [];
  const weight = isSwitchable(t) ? 10 : 3;
  for (const d of new Set(tilePaths(t).flat())) {
    if (d === CENTER) continue;
    for (let s = 0; s <= 4; s++) out.push(around(cx + (VEC[d]![0] * TILE * s) / 8, cy + (VEC[d]![1] * TILE * s) / 8, 5, 5, weight));
  }
  const [dx, dy] = VEC[t.rot % 8]!;
  const len = Math.hypot(dx, dy);
  const lampX = cx + (dy / len) * 13;
  const lampY = cy - (dx / len) * 13;
  if (t.kind === "signal") out.push(around(lampX, lampY, 14, 14, 20));
  if (t.label) {
    const w = t.label.length * (t.kind === "text" ? 8.5 : 6.3);
    out.push(t.kind === "signal" ? around(lampX + 9 + w / 2, lampY - 1, w, 12, 20) : t.kind === "text" ? around(cx, cy - 1, w, 17, 20) : around(cx, cy + 15, w, 12, 20));
  }
  return out;
}

/** Mögliche Plätze um das Feld (Abstand der Mitten), die besten zuerst: über, unter, rechts, links, danach weiter weg. */
function spots(w: number): [number, number][] {
  const side = w / 2 + 6;
  return [
    [0, -12.5], [0, 12.5], [side, 0], [-side, 0], [0, -31], [0, 31], [side, -12.5], [side, 12.5], [-side, -12.5], [-side, 12.5],
    [side, -18], [side, 18], [-side, -18], [-side, 18], [0, -49], [0, 49],
  ];
}

/** Der erste freie Platz am Feld; ist keiner frei, der, an dem am wenigsten verdeckt wird. */
function place(layout: Layout, tile: Tile, w: number, taken: Box[]): Box {
  const near = layout.tiles.filter((t) => Math.abs(t.x - tile.x) <= 6 && Math.abs(t.y - tile.y) <= 2).flatMap(obstacles).concat(taken);
  const inside = (v: number, half: number, size: number) => Math.max(half + 1, Math.min(size - half - 1, v));
  let best: Box | undefined;
  let least = Infinity;
  for (const [dx, dy] of spots(w)) {
    const box = around(inside((tile.x + 0.5) * TILE + dx, w / 2, layout.cols * TILE), inside((tile.y + 0.5) * TILE + dy, SIGN_H / 2, layout.rows * TILE), w, SIGN_H, 100);
    const covered = near.reduce((n, o) => (box.x0 < o.x1 && o.x0 < box.x1 && box.y0 < o.y1 && o.y0 < box.y1 ? n + o.weight : n), 0);
    if (covered < least) { best = box; least = covered; }
    if (covered === 0) break;
  }
  return best!;
}

/** Welcher Zug in welchem Block steht und wo sein Schild im Gleisbild hinkommt. */
export function trainMarks(layout: Layout, live: Live): TrainMark[] {
  const blocks = new Map((layout.blocks ?? []).map((b) => [b.id, b]));
  const byId = new Map(layout.tiles.map((t) => [t.id, t]));
  const taken: Box[] = [];
  const trains = live.timetable?.trains ?? [];
  // Wer länger im Block steht, wählt zuerst: Ein ankommender Zug schiebt den wartenden nicht weg.
  const waiting = [...trains].sort((a, b) => (a.location?.since ?? 0) - (b.location?.since ?? 0) || (a.id < b.id ? -1 : 1));
  const marks = new Map(waiting.flatMap((train): [string, TrainMark][] => {
    const block: Block | undefined = train.location && blocks.get(train.location.blockId);
    const tile = block && middleTile(block.tileIds.flatMap((id) => byId.get(id) ?? []));
    if (!block || !tile) return [];
    const name = shorten(train.number || train.name);
    const box = place(layout, tile, signWidth({ name, moving: true, uncertain: true }), taken);
    taken.push(box);
    const loco = live.locos.find((l) => l.address === train.address);
    return [[train.id, {
      trainId: train.id, name, title: train.name + (train.number ? ` (${train.number})` : ""), blockId: block.id,
      x: (box.x0 + box.x1) / 2 / TILE, y: (box.y0 + box.y1) / 2 / TILE,
      uncertain: !!train.location!.uncertain || blockOccupied(layout, block, live) === false,
      moving: !!loco && loco.speed > 0 && !loco.emergencyStop,
    }]];
  }));
  // Zurück in der Reihenfolge der Zugliste: Umgehängte Elemente brächen das Gleiten ab.
  return trains.flatMap((t) => marks.get(t.id) ?? []);
}

/** Dieselbe Auskunft als Satz, für Screenreader. */
export function trainsText(layout: Layout, marks: TrainMark[]): string {
  const blockName = new Map((layout.blocks ?? []).map((b) => [b.id, b.name]));
  return marks.length === 0 ? "" : `Züge: ${marks.map((m) => `${m.title} in ${blockName.get(m.blockId)}${m.moving ? ", fährt" : ""}${m.uncertain ? ", Standort unsicher" : ""}`).join("; ")}.`;
}
